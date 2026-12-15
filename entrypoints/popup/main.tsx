import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleAlert,
  Ellipsis,
  Eye,
  FolderGit2,
  GitPullRequest,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import {
  colors,
  defaults,
  intervals,
  relations,
  sorts,
  validate,
  visible,
  type Command,
  type Config,
  type Folder,
  type Relation,
  type View,
} from '../../lib/model.ts'
import { Picker, Templates } from './selection'
import './style.css'

async function send<T = View>(cmd: Command): Promise<T> {
  const response = await browser.runtime.sendMessage(cmd)
  if (!response || response.error)
    throw new Error(response?.error || '未能连接扩展，请重新打开弹窗')
  return response.data
}
const time = (value?: number) =>
  value
    ? new Date(value).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '尚未同步'
function Warning({ text }: { text: string }) {
  return (
    <div role="alert">
      <CircleAlert size={15} />
      {text}
    </div>
  )
}
function Login({ retry, busy }: { retry: () => void; busy: boolean }) {
  return (
    <div className="login">
      <div className="art" aria-hidden="true">
        <div className="sample">
          <strong>
            <ChevronDown size={14} /> Pull Requests <span>2</span>
          </strong>
          <div>
            <GitPullRequest /> Fix sign-in redirect
          </div>
          <div>
            <GitPullRequest /> Update dashboard
          </div>
        </div>
        <span className="float">
          <RefreshCw size={18} />
        </span>
      </div>
      <h1>在 Chrome 中登录 GitHub</h1>
      <p>ezit 会使用当前浏览器的 GitHub 账号。登录后，重新打开插件即可管理动态目录。</p>
      <a className="primary full" target="_blank" rel="noreferrer" href="https://github.com/login">
        登录 GitHub <ArrowUpRight />
      </a>
      <button className="full" disabled={busy} onClick={retry}>
        <RefreshCw className={busy ? 'spin' : ''} />
        重新检测
      </button>
    </div>
  )
}

type Action = (cmd: Command) => Promise<void>
function Card({
  folder,
  action,
  edit,
  busy,
  connected,
}: {
  folder: Folder
  action: Action
  edit: () => void
  busy: boolean
  connected: boolean
}) {
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const { config, id } = folder
  const run = (type: 'pause' | 'resume' | 'restore' | 'delete' | 'refresh') => {
    setMenu(false)
    setConfirm(false)
    void action({ type, id })
  }
  const filters = [...config.orgs, ...config.repos]
  return (
    <article>
      <div className="row">
        <span className="dot" style={{ background: colors[config.color][1] }} />
        <strong>{config.name}</strong>
        <span className="count">{visible(folder).length}</span>
        {!config.enabled && <span className="tag">已暂停</span>}
        <div className="grow" />
        <button className="icon" title="编辑目录" disabled={busy} onClick={edit}>
          <SlidersHorizontal />
        </button>
        <button
          className="icon"
          title="更多操作"
          aria-expanded={menu}
          disabled={busy}
          onClick={() => {
            setConfirm(false)
            setMenu(!menu)
          }}
        >
          <Ellipsis />
        </button>
      </div>
      <div className="summary">{config.include.map((k) => relations[k]).join(' · ')}</div>
      {filters.length > 0 && <div className="summary">{filters.join('、')}</div>}
      <div className="meta">
        <span>{config.minutes} 分钟</span> · {time(folder.lastSync)}
        {folder.hidden.length > 0 && ' · 已隐藏 ' + folder.hidden.length + ' 条'}
      </div>
      {folder.error && <Warning text={folder.error} />}
      {menu && (
        <div className="menu">
          <button disabled={!config.enabled || !connected || busy} onClick={() => run('refresh')}>
            <RefreshCw />
            同步
          </button>
          <button
            disabled={busy || (!config.enabled && !connected)}
            onClick={() => run(config.enabled ? 'pause' : 'resume')}
          >
            {config.enabled ? (
              <>
                <Pause />
                暂停
              </>
            ) : (
              <>
                <Play />
                恢复
              </>
            )}
          </button>
          <button
            disabled={busy || !connected || !folder.hidden.length || !config.enabled}
            onClick={() => run('restore')}
          >
            <Eye />
            恢复隐藏
          </button>
          <button
            disabled={busy}
            className="danger"
            onClick={() => {
              setConfirm(true)
              setMenu(false)
            }}
          >
            <Trash2 />
            删除
          </button>
        </div>
      )}
      {confirm && (
        <div className="confirm">
          <p>删除目录和未打开的占位页？已打开的网页会保留。</p>
          <button disabled={busy} onClick={() => setConfirm(false)}>
            取消
          </button>
          <button className="danger" disabled={busy} onClick={() => run('delete')}>
            确认删除
          </button>
        </div>
      )}
    </article>
  )
}

function Editor({
  account,
  known,
  template,
  names,
  folder,
  busy,
  save,
  back,
  connected,
}: {
  folder?: Folder
  account: string
  known: string[]
  template?: Config
  names: string[]
  busy: boolean
  save: Action
  back: () => void
  connected: boolean
}) {
  const [config, set] = useState<Config>(() => {
    if (folder) return folder.config
    const initial = { ...(template ?? defaults()) }
    const base = initial.name
    for (let i = 2; names.includes(initial.name); i++) initial.name = base + ' ' + i
    return initial
  })
  const [picker, pick] = useState<'orgs' | 'repos'>()
  const [preview, setPreview] = useState<number>()
  const [pending, setPending] = useState(false)
  const [error, fail] = useState('')
  const disabled = busy || pending

  function reset() {
    setPreview(undefined)
    fail('')
  }
  function change(part: Partial<Config>) {
    reset()
    set({ ...config, ...part })
  }
  async function check() {
    reset()
    setPending(true)
    try {
      const { count } = await send<{ count: number }>({ type: 'preview', config, account })
      setPreview(count)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    try {
      validate(config)
    } catch (e) {
      fail((e as Error).message)
      return
    }
    void save({ type: 'save', config, id: folder?.id })
  }
  if (picker)
    return (
      <Picker
        kind={picker}
        config={config}
        account={account}
        known={picker === 'orgs' ? known.map((r) => r.split('/')[0]!) : known}
        load={send<string[]>}
        back={() => pick(undefined)}
        done={(values) => {
          change({ [picker]: values })
          pick(undefined)
        }}
      />
    )
  return (
    <form onSubmit={submit}>
      <div className="editor-head">
        <button type="button" className="icon" title="返回" onClick={back} disabled={disabled}>
          <ArrowLeft />
        </button>
        <h2>{folder ? '编辑目录' : '新建目录'}</h2>
        <div className="grow" />
        <span>
          <GitPullRequest />
          GitHub PR
        </span>
      </div>
      <fieldset disabled={disabled} className="editor">
        <div className="line">
          <label htmlFor="name">目录名称</label>{' '}
          <label className="enabled">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => change({ enabled: e.target.checked })}
            />
            启用同步
          </label>
        </div>
        <input
          id="name"
          value={config.name}
          maxLength={48}
          required
          onChange={(e) => change({ name: e.target.value })}
        />
        <div className="colors" aria-label="标签组颜色">
          {(Object.keys(colors) as Config['color'][]).map((key) => (
            <button
              key={key}
              type="button"
              style={{ background: colors[key][1] }}
              title={colors[key][0]}
              aria-pressed={key === config.color}
              onClick={() => change({ color: key })}
            >
              {config.color === key && <Check />}
            </button>
          ))}
        </div>
        <hr />
        <div className="line">
          <strong>收录哪些 PR</strong>
          <small>满足任意一项 · 仅开放中</small>
        </div>
        <div className="options">
          {(Object.keys(relations) as Relation[]).map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={config.include.includes(key)}
                onChange={(e) =>
                  change({
                    include: e.target.checked
                      ? [...config.include, key]
                      : config.include.filter((k) => k !== key),
                  })
                }
              />
              {relations[key]}
            </label>
          ))}
        </div>
        <hr />
        <div className="line">
          <strong>筛选范围</strong>
          <small>可多选 · 留空表示全部</small>
        </div>
        {(['orgs', 'repos'] as const).map((kind) => {
          const label = kind === 'orgs' ? '组织' : '仓库'
          return (
            <div key={kind} className="filter">
              {label}
              <button type="button" aria-label={'选择' + label} onClick={() => pick(kind)}>
                <span>{config[kind].join('、') || '全部' + label}</span>
                <ChevronDown />
              </button>
            </div>
          )
        })}
        <div className="options">
          <label>
            <input
              type="checkbox"
              checked={config.drafts}
              onChange={(e) => change({ drafts: e.target.checked })}
            />
            包含草稿
          </label>
          <label>
            <input
              type="checkbox"
              checked={config.excludeArchived}
              onChange={(e) => change({ excludeArchived: e.target.checked })}
            />
            排除已归档仓库
          </label>
        </div>
        <hr />
        <div className="options">
          <label>
            排序
            <select
              value={config.sort}
              onChange={(e) => change({ sort: e.target.value as Config['sort'] })}
            >
              {Object.entries(sorts).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            刷新
            <select
              value={config.minutes}
              onChange={(e) => change({ minutes: Number(e.target.value) })}
            >
              {intervals.map((n) => (
                <option key={n} value={n}>
                  {n} 分钟
                </option>
              ))}
            </select>
          </label>
        </div>
      </fieldset>
      {error && <Warning text={error} />}
      <footer>
        <button type="button" disabled={disabled || !connected} onClick={check}>
          {pending ? <LoaderCircle className="spin" /> : <Eye />}
          {preview == null ? '预览数量' : '匹配 ' + preview + ' 条 PR'}
        </button>
        <button className="primary" disabled={disabled || (!connected && config.enabled)}>
          {busy ? <LoaderCircle className="spin" /> : <Check />}保存目录
        </button>
      </footer>
    </form>
  )
}

function App() {
  const [view, setView] = useState<View>()
  const [editor, setEditor] = useState<string>()
  const [template, setTemplate] = useState<Config>()
  const [error, fail] = useState('')
  const [busy, working] = useState(false)
  async function action(cmd: Command) {
    fail('')
    working(true)
    try {
      setView(await send({ ...cmd, account: view?.login }))
      if (cmd.type === 'save') setEditor(undefined)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      working(false)
    }
  }
  useEffect(() => {
    void action({ type: 'detect' })
    const update = () =>
      void send<View>({ type: 'read' })
        .then(setView)
        .catch(() => {})
    browser.storage.onChanged.addListener(update)
    return () => browser.storage.onChanged.removeListener(update)
  }, [])
  useEffect(() => {
    setEditor(undefined)
    setTemplate(undefined)
  }, [view?.login])
  function open(id?: string) {
    setTemplate(undefined)
    fail('')
    setEditor(id)
  }
  if (!view)
    return <main>{error ? <Warning text={error} /> : <LoaderCircle className="spin" />}</main>
  const { folders, connected, login } = view
  const enabled = folders.some((f) => f.config.enabled)
  if (editor === '' && !template && login)
    return <Templates back={() => open()} select={setTemplate} />
  if (editor !== undefined && login)
    return (
      <>
        {error && <Warning text={error} />}
        <Editor
          key={login}
          account={login}
          known={folders.flatMap((f) => f.items.map((p) => p.repo))}
          template={template}
          connected={connected}
          busy={busy}
          names={folders.map((f) => f.config.name)}
          folder={folders.find((f) => f.id === editor)}
          save={action}
          back={() => open(editor ? undefined : '')}
        />
      </>
    )
  return (
    <>
      <header>
        <img src="/mark.svg" width="27" height="27" alt="" />
        <b>ezit</b>
        <div className="grow" />
        {connected ? (
          <>
            <span className="online" />@{login}
          </>
        ) : (
          <span>GitHub Live Folders</span>
        )}
      </header>
      {error && <Warning text={error} />}
      {(view.retryAt ?? 0) > Date.now() && (
        <Warning text={'已暂缓请求，请在 ' + time(view.retryAt) + ' 后重试。'} />
      )}
      {view.sessionError && <Warning text={view.sessionError} />}
      {!connected && <Login retry={() => action({ type: 'detect' })} busy={busy} />}
      {(connected || folders.length > 0) && (
        <main>
          <div className="line">
            <h2>动态目录</h2>
            <button
              disabled={busy || !enabled || !connected}
              onClick={() => action({ type: 'refresh' })}
            >
              <RefreshCw className={busy ? 'spin' : ''} />
              全部同步
            </button>
          </div>
          {folders.length === 0 && (
            <div className="empty">
              <FolderGit2 size={36} />
              <h3>创建第一个动态目录</h3>
              <p>选择你关心的 PR，ezit 会在当前窗口的标签栏里自动维护一个标签组。</p>
            </div>
          )}
          {folders.map((folder) => (
            <Card
              key={folder.id}
              folder={folder}
              action={action}
              edit={() => open(folder.id)}
              busy={busy}
              connected={connected}
            />
          ))}
          {connected && (
            <button className="primary full" disabled={busy} onClick={() => open('')}>
              <Plus />
              新建目录
            </button>
          )}
        </main>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
