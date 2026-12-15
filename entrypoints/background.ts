import { browser } from 'wxt/browser'
import { authenticate, choices, github, GitHubError, type Source } from '../lib/github.ts'
import {
  commitItems,
  validate,
  type Command,
  type Folder,
  type State,
  type View,
} from '../lib/model.ts'
import { observe, recover, removeFolder, renderGroup, type Bindings } from '../lib/native.ts'

interface Session {
  account?: string
  sessionError?: string
  retryAt?: number
  bindings: Bindings
}
interface Context {
  state: State
  session: Session
  accounts: Record<string, Folder[]>
}
const alarm = 'ezit-sync'
const message = (e: unknown) => (e instanceof Error ? e.message : '同步失败，请稍后重试')
async function load(): Promise<Context> {
  const [local, session] = await Promise.all([
    browser.storage.local.get(['state', 'accounts']),
    browser.storage.session.get(['account', 'sessionError', 'retryAt', 'bindings']),
  ])
  return {
    state: (local.state ?? { folders: [] }) as State,
    accounts: (local.accounts ?? {}) as Context['accounts'],
    session: { bindings: {}, ...session } as Session,
  }
}
async function persist({ state, session, accounts }: Context) {
  await browser.storage.local.set({ state, accounts })
  await browser.storage.session.set({
    bindings: session.bindings,
    account: session.account ?? null,
    retryAt: session.retryAt ?? 0,
    sessionError: session.sessionError ?? null,
  })
}
function view({ state, session }: Context): View {
  const connected = !!session.account && session.account === state.login
  return {
    connected,
    login: connected ? state.login : undefined,
    folders: connected ? state.folders : [],
    sessionError: session.sessionError,
    retryAt: session.retryAt,
  }
}
function handleError(session: Session, error: unknown) {
  if (error instanceof GitHubError) {
    if (error.unauthorized) {
      delete session.account
      session.sessionError = error.message
    }
    if (error.retryAt) session.retryAt = error.retryAt
  }
}
function sourceFor({ state, session }: Context): Source {
  if (!session.account || state.login !== session.account)
    throw new Error('请在浏览器中登录 GitHub')
  if (session.retryAt && session.retryAt > Date.now())
    throw new Error('请求受限，请于 ' + new Date(session.retryAt).toLocaleTimeString() + ' 后重试')
  return github(session.account)
}

// Keep the active account in the v0.1 state slot so restored placeholders and
// hidden entries retain their original keys. Archive only on confirmed switches.
async function detect(ctx: Context) {
  const { state, accounts, session } = ctx
  await browser.storage.session.remove('token') // Discard the legacy v0.1 session credential.
  const previous = session.account
  try {
    if ((session.retryAt ?? 0) > Date.now()) return false
    const login = await authenticate()
    delete session.sessionError
    delete session.retryAt
    if (login && state.login && state.login.toLowerCase() !== login.toLowerCase()) {
      for (const folder of state.folders) {
        await recover(folder, session.bindings)
        await removeFolder(folder, session.bindings)
        delete folder.groupTitle
        delete folder.singleKey
      }
      accounts['@' + state.login.toLowerCase()] = state.folders
      const key = '@' + login.toLowerCase()
      state.folders = accounts[key] ?? []
      delete accounts[key]
    }
    if (login) state.login = login
    session.account = login
    return !!login && login !== previous
  } catch (error) {
    handleError(session, error)
    session.sessionError = message(error)
    return false
  }
}

async function sync(ctx: Context, folders: Folder[], windowId?: number) {
  const { session } = ctx
  const source = sourceFor(ctx)
  for (const folder of folders) {
    if (!session.account || (session.retryAt ?? 0) > Date.now()) break
    folder.lastAttempt = Date.now()
    try {
      const items = await source.search(folder.config)
      // Recheck user actions after the network roundtrip, before changing any tabs.
      await recover(folder, session.bindings)
      await observe(folder, session.bindings)
      if (folder.config.enabled) {
        commitItems(folder, items)
        await renderGroup(folder, session.bindings, windowId)
      }
    } catch (e) {
      handleError(session, e)
      folder.error = message(e)
    }
    await persist(ctx)
  }
}

async function command(cmd: Command) {
  const ctx = await load()
  const { state, session } = ctx
  if (cmd.type === 'read') return view(ctx)
  try {
    const changed = await detect(ctx)
    if (cmd.type === 'detect') {
      if (changed)
        await sync(
          ctx,
          state.folders.filter((f) => f.config.enabled),
        )
      return view(ctx)
    }
    if (session.sessionError) throw new Error(session.sessionError)
    if (!session.account || (cmd.account && cmd.account !== session.account)) {
      if (cmd.type === 'refresh') return view(ctx)
      throw new Error('GitHub 账号已更改，请重新打开目录')
    }
    switch (cmd.type) {
      case 'choices': {
        sourceFor(ctx)
        return await choices(session.account, cmd.kind, cmd.term, cmd.orgs)
      }
      case 'preview': {
        const items = await sourceFor(ctx).search(cmd.config)
        return { count: items.length }
      }
      case 'save': {
        validate(cmd.config)
        if (cmd.config.enabled) sourceFor(ctx)
        cmd.config.name = cmd.config.name.trim()
        if (state.folders.some((f) => f.id !== cmd.id && f.config.name === cmd.config.name))
          throw new Error('已有同名目录，请换一个名称')
        let folder = state.folders.find((f) => f.id === cmd.id)
        if (cmd.id && !folder) throw new Error('目录不存在')
        if (!folder) {
          folder = { id: crypto.randomUUID(), config: cmd.config, items: [], hidden: [] }
          state.folders.push(folder)
        } else {
          await recover(folder, session.bindings)
          folder.config = cmd.config
        }
        if (folder.config.enabled) {
          const win = await browser.windows.getLastFocused({ windowTypes: ['normal'] })
          await sync(ctx, [folder], win.id)
        }
        break
      }
      case 'refresh':
        await sync(
          ctx,
          state.folders.filter((f) => f.config.enabled && (!cmd.id || f.id === cmd.id)),
        )
        break
      default: {
        const folder = state.folders.find((f) => f.id === cmd.id)
        if (!folder) throw new Error('目录不存在')
        await recover(folder, session.bindings)
        await observe(folder, session.bindings)
        if (cmd.type === 'resume' || cmd.type === 'restore') sourceFor(ctx)
        if (cmd.type === 'delete') {
          await removeFolder(folder, session.bindings)
          state.folders = state.folders.filter((f) => f !== folder)
        } else if (cmd.type === 'pause') {
          folder.config.enabled = false
        } else if (cmd.type === 'resume' || cmd.type === 'restore') {
          if (cmd.type === 'restore') folder.hidden = []
          else folder.config.enabled = true
          if (folder.config.enabled) await sync(ctx, [folder])
        }
      }
    }
    return view(ctx)
  } catch (e) {
    handleError(session, e)
    throw e
  } finally {
    await persist(ctx)
  }
}

// Serialize events and commands. Events emitted by our own group changes then
// inspect the finished binding rather than a half-created or half-removed group.
let queue: Promise<unknown> = Promise.resolve()
function run<T>(work: () => Promise<T>) {
  const task = queue.then(work)
  queue = task.catch(() => {})
  return task
}
async function tick(force = false) {
  const ctx = await load()
  const { session, state } = ctx
  if ((session.retryAt ?? 0) > Date.now()) return
  const ready = state.folders.some(
    (f) => f.config.enabled && Date.now() - (f.lastAttempt ?? 0) >= f.config.minutes * 60000 - 1000,
  )
  if (!force && !ready && session.account) return
  if (!force && !state.login && !state.folders.length) return
  if (!(await browser.windows.getAll({ windowTypes: ['normal'] })).length) return
  const changed = await detect(ctx)
  await persist(ctx)
  if (!session.account || session.sessionError) return
  const due = state.folders.filter(
    (f) =>
      f.config.enabled &&
      (changed || force || Date.now() - (f.lastAttempt ?? 0) >= f.config.minutes * 60000 - 1000),
  )
  if (due.length) await sync(ctx, due)
}

async function checkGroups() {
  const ctx = await load()
  const { session, state } = ctx
  if (!session.account || session.account !== state.login) return
  for (const folder of state.folders) {
    if (!(await observe(folder, session.bindings))) continue
    try {
      if (folder.config.enabled && session.bindings[folder.id])
        await renderGroup(folder, session.bindings)
    } catch (e) {
      folder.error = message(e)
    }
    await persist(ctx)
  }
}
async function ensureAlarm() {
  if (!(await browser.alarms.get(alarm))) await browser.alarms.create(alarm, { periodInMinutes: 1 })
}
export default defineBackground(() => {
  browser.runtime.onMessage.addListener((cmd: Command, sender, reply) => {
    if (
      sender.id !== browser.runtime.id ||
      !sender.url?.startsWith(browser.runtime.getURL('/popup.html'))
    )
      return
    run(() => command(cmd)).then(
      (data) => reply({ data }),
      (err) => reply({ error: message(err) }),
    )
    return true
  })
  const report = (e: unknown) => console.warn('ezit:', message(e))
  const start = () =>
    void run(async () => {
      await ensureAlarm()
      await tick(true)
    }).catch(report)
  browser.runtime.onInstalled.addListener(start)
  browser.runtime.onStartup.addListener(start)
  browser.alarms.onAlarm.addListener((a) => {
    if (a.name === alarm) void run(() => tick()).catch(report)
  })
  // Group moves and mass closes emit multiple events, sometimes in different orders.
  let timer: ReturnType<typeof setTimeout>
  function changed() {
    clearTimeout(timer)
    timer = setTimeout(() => void run(checkGroups).catch(report), 250)
  }
  browser.tabs.onRemoved.addListener((_id, info) => {
    if (!info.isWindowClosing) changed()
  })
  let loginTimer: ReturnType<typeof setTimeout>
  browser.tabs.onUpdated.addListener((_id, info, tab) => {
    if (info.status === 'complete' && tab.url?.startsWith('https://github.com/')) {
      // Recheck on navigation, including the redirect after login or account switching.
      clearTimeout(loginTimer)
      loginTimer = setTimeout(
        () =>
          void run(async () => {
            const ctx = await load()
            const changed = await detect(ctx)
            await persist(ctx)
            if (changed)
              await sync(
                ctx,
                ctx.state.folders.filter((f) => f.config.enabled),
              )
          }).catch(report),
        600,
      )
    }
    if (info.groupId !== undefined) changed()
  })
  browser.tabGroups.onRemoved.addListener(changed)
})
