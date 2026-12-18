export const relations = {
  author: '我创建的',
  'user-review-requested': '直接请求我评审',
  'team-review-requested-user': '请求我的团队评审',
  assignee: '分配给我的',
  mentions: '提到我的',
  'reviewed-by': '我已评审',
  involves: '我参与的',
}
export const colors = {
  purple: ['紫色', '#8957d5'],
  blue: ['蓝色', '#3777ec'],
  cyan: ['青色', '#0998b9'],
  green: ['绿色', '#20936b'],
  yellow: ['黄色', '#e4ad25'],
  orange: ['橙色', '#ec752f'],
  red: ['红色', '#db4553'],
  pink: ['粉色', '#dc5a95'],
  grey: ['灰色', '#798499'],
}
export const sorts = { updated: '最近更新', created: '最近创建', repo: '仓库名称' }
export const intervals = [1, 3, 5, 10, 15, 30, 60]
export const overviewKey = 'folder'
export type Relation = keyof typeof relations
export interface Config {
  name: string
  source: 'github'
  color: keyof typeof colors
  include: Relation[]
  orgs: string[]
  repos: string[]
  drafts: boolean
  excludeArchived: boolean
  sort: keyof typeof sorts
  minutes: number
  enabled: boolean
}
export function defaults(): Config {
  return {
    name: 'Pull Requests',
    source: 'github',
    color: 'purple',
    include: ['author', 'user-review-requested'],
    orgs: [],
    repos: [],
    drafts: true,
    excludeArchived: true,
    sort: 'updated',
    minutes: 3,
    enabled: true,
  }
}

export interface PullRequest {
  id: string
  repo: string
  number: number
  title: string
  url: string
  updated: string
  created: string
  draft: boolean
}
export interface Folder {
  id: string
  config: Config
  items: PullRequest[]
  hidden: string[]
  lastSync?: number
  lastAttempt?: number
  error?: string
  groupTitle?: string
  singleKey?: string
}
export interface State {
  login?: string
  folders: Folder[]
}
export interface View extends State {
  connected: boolean
  sessionError?: string
  retryAt?: number
}
export type Command = { account?: string } & (
  | { type: 'read' }
  | { type: 'detect' }
  | { type: 'choices'; kind: 'orgs' | 'repos'; term: string; orgs: string[] }
  | { type: 'preview'; config: Config }
  | { type: 'save'; id?: string; config: Config }
  | { type: 'refresh'; id?: string }
  | { type: 'pause' | 'resume' | 'restore' | 'delete'; id: string }
)

export function validate(config: Config) {
  if (!config.name.trim() || config.name.length > 48) throw new Error('目录名称应为 1 到 48 个字符')
  if (!config.include.length || config.include.some((r) => !Object.hasOwn(relations, r)))
    throw new Error('至少选择一种关联条件')
  if (
    config.source !== 'github' ||
    !Object.hasOwn(colors, config.color) ||
    !Object.hasOwn(sorts, config.sort) ||
    !intervals.includes(config.minutes)
  )
    throw new Error('请检查目录设置')
  if (config.orgs.some((o) => !/^[\w-]+$/.test(o))) throw new Error('组织名格式有误，例如 octo-org')
  if (config.repos.some((r) => !/^[\w-]+\/[\w.-]+$/.test(r)))
    throw new Error('仓库请使用 owner/repo 格式')
}

export function visible(folder: Folder) {
  const hidden = new Set(folder.hidden)
  return folder.items.filter((item) => !hidden.has(item.id))
}
export function commitItems(folder: Folder, items: PullRequest[]) {
  // The old REST search used issue IDs. Web search uses a separate PR ID namespace.
  const prior = new Map(folder.items.map((p) => [p.url.toLowerCase(), p.id]))
  const reserved = new Set(prior.values())
  items = items.map((item) => {
    const key =
      prior.get(item.url.toLowerCase()) ?? (reserved.has(item.id) ? 'web-' + item.id : item.id)
    return { ...item, id: key }
  })
  const matching = new Set(items.map((p) => p.id))
  folder.hidden = folder.hidden.filter((key) => matching.has(key))
  folder.items = items
  folder.lastSync = Date.now()
  delete folder.error
}
