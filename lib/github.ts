import { Parser } from 'htmlparser2'
import { validate, type Config, type PullRequest } from './model.ts'

export interface Source {
  search(config: Config): Promise<PullRequest[]>
}
export class GitHubError extends Error {
  retryAt?: number
  unauthorized: boolean
  constructor(message: string, options: { retryAt?: number; unauthorized?: boolean } = {}) {
    super(message)
    this.retryAt = options.retryAt
    this.unauthorized = !!options.unauthorized
  }
}

const origin = 'https://github.com'
const ownerPattern = /^[\w-]+$/
const repoPattern = /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/
const incomplete = () => new GitHubError('无法确认 GitHub 搜索结果完整，已保留原目录')
const sessionChanged = () =>
  new GitHubError('GitHub 登录状态发生变化，正在重新检查', { unauthorized: true })

interface WebPage {
  login?: string
  data: string
  links: string[]
}

// A service worker has no DOM. Parse inert HTML, never execute page code or load subresources.
export function parsePage(html: string): WebPage {
  let login: string | undefined
  let capture = false
  let data = ''
  const links: string[] = []
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (tag === 'meta' && attrs.name === 'user-login') login = attrs.content
      if (tag === 'script')
        capture =
          attrs['data-target'] === 'react-app.embeddedData' && attrs.type === 'application/json'
      if (tag === 'a' && attrs.href?.startsWith('/')) {
        const href = attrs.href.split(/[?#]/)[0]!
        if (attrs['data-hovercard-type'] === 'organization' && /^\/[\w-]+$/.test(href))
          links.push('/orgs' + href)
        else links.push(href)
      }
    },
    ontext(value) {
      if (capture) data += value
    },
    onclosetag(tag) {
      if (tag === 'script') capture = false
    },
  })
  parser.end(html)
  if (login === undefined || (login !== '' && !ownerPattern.test(login)))
    throw new GitHubError('未能识别 GitHub 登录状态，请在 GitHub 官网确认后重试')
  return { login: login || undefined, data, links }
}

async function page(path: string, expected?: string) {
  let response: Response
  try {
    response = await fetch(origin + path, {
      headers: { Accept: 'text/html' },
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    })
  } catch {
    throw new GitHubError('无法连接 GitHub，请检查网络后重试')
  }
  if (response.url && new URL(response.url).origin !== origin) throw incomplete()
  if (
    response.status === 401 ||
    (response.redirected && new URL(response.url).pathname === '/login')
  ) {
    if (expected) throw sessionChanged()
    return { login: undefined, data: '', links: [] }
  }
  if (response.status === 429 || response.status === 403) {
    const seconds = Number(response.headers.get('retry-after'))
    throw new GitHubError(
      response.status === 429
        ? 'GitHub 已限流，稍后重试'
        : 'GitHub 暂时拒绝访问，请检查组织授权或稍后重试',
      { retryAt: Date.now() + 1000 * (seconds > 0 ? seconds : 60) },
    )
  }
  if (!response.ok) throw new GitHubError('GitHub 请求失败（' + response.status + '）')
  const parsed = parsePage(await response.text())
  if (expected && parsed.login?.toLowerCase() !== expected.toLowerCase()) throw sessionChanged()
  return parsed
}
export async function authenticate() {
  return (await page('/')).login
}

interface SearchRow {
  id: string
  repo?: { repository?: { name: string; owner_login: string } }
  number: number
  state: string
  hl_title: string
  created: string
  updated_at?: string
  reviewable_state?: string
  login?: string
}
interface Results {
  results: SearchRow[]
  result_count: number
  page: number
  page_count: number
  type: string
  errors: unknown[]
  protected_org_logins?: string[]
  logged_in: boolean
  warn_limited_results?: boolean
  incomplete_results?: boolean
}

export function readResults(data: string): Results {
  try {
    const { payload } = JSON.parse(data)
    const result: Results = payload.blackbirdSearchRoute ?? payload
    if (
      !Array.isArray(result.results) ||
      !Array.isArray(result.errors) ||
      result.errors.length ||
      !Number.isSafeInteger(result.result_count) ||
      result.result_count < 0 ||
      !Number.isSafeInteger(result.page_count) ||
      result.page_count < 0 ||
      !Number.isSafeInteger(result.page) ||
      result.page < 1 ||
      result.incomplete_results ||
      result.warn_limited_results
    )
      throw incomplete()
    return result
  } catch {
    throw incomplete()
  }
}
async function searchPage(login: string, type: string, q: string, p = 1) {
  const params = new URLSearchParams({ q, type, p: String(p) })
  if (type === 'pullrequests') {
    params.set('s', 'updated')
    params.set('o', 'desc')
  }
  const html = await page('/search?' + params, login)
  const result = readResults(html.data)
  if (!result.logged_in) throw sessionChanged()
  if (result.protected_org_logins?.length)
    throw new GitHubError('部分组织需要在 GitHub 重新授权 SSO，已保留原目录')
  if (result.type !== type || result.page !== p) throw incomplete()
  return result
}

function repoOf(row: SearchRow) {
  const repo = row?.repo?.repository
  if (
    !repo ||
    typeof repo.owner_login !== 'string' ||
    !ownerPattern.test(repo.owner_login) ||
    typeof repo.name !== 'string'
  )
    throw incomplete()
  const name = repo.owner_login + '/' + repo.name
  if (!repoPattern.test(name)) throw incomplete()
  return name
}
export function parsePull(row: SearchRow): PullRequest {
  const repo = repoOf(row)
  if (
    !/^\d+$/.test(row.id) ||
    !Number.isSafeInteger(row.number) ||
    row.number < 1 ||
    !['open', 'draft'].includes(row.state) ||
    typeof row.hl_title !== 'string' ||
    !Number.isFinite(Date.parse(row.created))
  )
    throw incomplete()
  let title = ''
  new Parser({
    ontext: (part) => {
      title += part
    },
  }).end(row.hl_title)
  if (!title.trim()) throw incomplete()
  return {
    id: String(row.id),
    repo,
    number: row.number,
    title: title.trim(),
    url: origin + '/' + repo + '/pull/' + row.number,
    created: new Date(row.created).toISOString(),
    updated: row.updated_at || '',
    draft: row.state === 'draft' || row.reviewable_state === 'draft',
  }
}
async function pages(login: string, q: string) {
  const items = new Map<string, PullRequest>()
  let count = 1
  let total: number | undefined
  for (let p = 1; p <= count; p++) {
    const result = await searchPage(login, 'pullrequests', q, p)
    if (result.result_count > 1000 || result.page_count > 100)
      throw new GitHubError('单项查询超过 1000 条，请缩小组织或仓库范围')
    if (total != null && (total !== result.result_count || count !== result.page_count))
      throw incomplete()
    count = result.page_count
    total = result.result_count
    if (total > 0 && (!count || !result.results.length)) throw incomplete()
    for (const row of result.results) {
      const item = parsePull(row)
      if (items.has(item.id)) throw incomplete()
      items.set(item.id, item)
    }
  }
  if (items.size !== total) throw incomplete()
  return [...items.values()]
}

// Web search sometimes omits the PR update time. Preserve GitHub's own order within
// each search and interleave equal ranks across roles when exact dates are absent.
export function github(login: string): Source {
  const cache = new Map<string, Promise<PullRequest[]>>()
  return {
    async search(config) {
      validate(config)
      const orgs = config.orgs.map((s) => s.toLowerCase())
      const repos = config.repos.map((s) => s.toLowerCase())
      const scope = (
        repos.length ? repos.map((r) => 'repo:' + r) : orgs.map((o) => 'org:' + o)
      ).sort()
      const unique = new Map<string, PullRequest>()
      const ranks = new Map<string, number>()
      for (const relation of config.include) {
        const q = [
          'is:pr',
          'is:open',
          relation + ':' + login,
          ...scope,
          !config.drafts && 'draft:false',
          config.excludeArchived && 'archived:false',
        ]
          .filter(Boolean)
          .join(' ')
        if (!cache.has(q)) cache.set(q, pages(login, q))
        for (const [rank, item] of (await cache.get(q)!).entries()) {
          const repo = item.repo.toLowerCase()
          if (orgs.length && !orgs.includes(repo.split('/')[0]!)) continue
          if (repos.length && !repos.includes(repo)) continue
          if (!config.drafts && item.draft) continue
          unique.set(item.id, item)
          if (!ranks.has(item.id)) ranks.set(item.id, rank)
        }
      }
      const items = [...unique.values()]
      const dated = items.every((p) => p.updated)
      return items.sort((a, b) => {
        if (config.sort === 'created') return b.created.localeCompare(a.created)
        if (config.sort === 'repo' && a.repo !== b.repo) return a.repo.localeCompare(b.repo)
        return dated
          ? Date.parse(b.updated) - Date.parse(a.updated)
          : ranks.get(a.id)! - ranks.get(b.id)!
      })
    },
  }
}

// Suggestions are deliberately bounded. Search narrows the list and manual values
// cover repositories that GitHub does not show on the settings page.
export async function choices(login: string, kind: 'orgs' | 'repos', term: string, orgs: string[]) {
  if (!/^[\w./-]*$/.test(term) || orgs.some((o) => !ownerPattern.test(o)))
    throw new Error('无效的搜索条件')
  const values = new Set<string>()
  if (!term) {
    const settings = await page(
      kind === 'orgs' ? '/settings/organizations' : '/settings/repositories',
      login,
    )
    for (const link of settings.links) {
      if (kind === 'orgs') {
        const match = /^\/(?:organizations|orgs)\/([\w-]+)(?:\/|$)/.exec(link)
        if (match) values.add(match[1]!)
      } else {
        const repo = link.slice(1)
        if (
          repoPattern.test(repo) &&
          !/^(settings|organizations|users|orgs|account|features|site|marketplace|login|sponsors|search|notifications|customer-stories)\//i.test(
            repo,
          )
        )
          values.add(repo)
      }
    }
    if (kind === 'orgs' || (values.size && !orgs.length)) return [...values]
  }
  if (kind === 'orgs') {
    const result = await searchPage(login, 'users', term + ' type:org in:login')
    for (const row of result.results)
      if (row.login && ownerPattern.test(row.login)) values.add(row.login)
  } else {
    const [owner, name] = term.split('/')
    const scope = term.includes('/')
      ? ['user:' + owner]
      : orgs.length
        ? orgs.map((o) => 'org:' + o)
        : term
          ? []
          : ['user:' + login]
    const keyword = term.includes('/') ? name : term
    const result = await searchPage(
      login,
      'repositories',
      [...scope, keyword, keyword && 'in:name'].filter(Boolean).join(' '),
    )
    for (const row of result.results) values.add(repoOf(row))
  }
  return [...values]
}
