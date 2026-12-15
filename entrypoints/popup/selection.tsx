import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  GitPullRequest,
  UserRound,
  Users,
  SlidersHorizontal,
  FolderGit2,
  LoaderCircle,
  Search,
} from 'lucide-react'
import { colors, defaults, type Command, type Config } from '../../lib/model.ts'

const templates = [
  {
    name: 'Pull Requests',
    detail: '我创建的和直接请求我评审的 PR',
    color: 'purple',
    include: ['author', 'user-review-requested'],
    icon: FolderGit2,
  },
  {
    name: 'My Pull Requests',
    detail: '我创建的开放 PR',
    color: 'green',
    include: ['author'],
    icon: UserRound,
  },
  {
    name: 'Needs Review',
    detail: '直接请求我评审的 PR',
    color: 'orange',
    include: ['user-review-requested'],
    icon: GitPullRequest,
  },
  {
    name: 'Team Review',
    detail: '请求我的团队评审的 PR',
    color: 'blue',
    include: ['team-review-requested-user'],
    icon: Users,
  },
  {
    name: '自定义目录',
    detail: '自行选择关联条件和仓库范围',
    color: 'grey',
    include: [],
    icon: SlidersHorizontal,
  },
] as const

export function Templates({
  back,
  select,
}: {
  back: () => void
  select: (config: Config) => void
}) {
  return (
    <>
      <div className="editor-head">
        <button className="icon" title="返回" onClick={back}>
          <ArrowLeft />
        </button>
        <h2>新建目录</h2>
      </div>
      <main className="templates">
        <p>选择一个模板，保存前可以修改所有条件。</p>
        {templates.map(({ name, detail, color, include, icon: Icon }) => (
          <button
            key={name}
            onClick={() => select({ ...defaults(), name, color, include: [...include] })}
          >
            <span style={{ color: colors[color][1] }}>
              <Icon />
            </span>
            <div>
              <strong>{name}</strong>
              <small>{detail}</small>
            </div>
            <ChevronRight />
          </button>
        ))}
      </main>
    </>
  )
}

type Kind = 'orgs' | 'repos'
export function Picker({
  kind,
  config,
  account,
  known,
  load,
  back,
  done,
}: {
  kind: Kind
  config: Config
  account: string
  known: string[]
  load: (cmd: Command) => Promise<string[]>
  back: () => void
  done: (selected: string[]) => void
}) {
  const org = kind === 'orgs'
  const [selected, setSelected] = useState(config[kind])
  const [query, setQuery] = useState('')
  const [remote, setRemote] = useState<string[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const term = query.trim().toLowerCase()
  const valid = org ? /^[\w-]+$/.test(term) : /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(term)
  const choices = new Map<string, string>()
  for (const item of [...selected, ...config[kind], ...known, ...remote]) {
    const key = item.toLowerCase()
    if (
      !org &&
      config.orgs.length &&
      !config.orgs.some((o) => key.startsWith(o.toLowerCase() + '/')) &&
      !selected.includes(item)
    )
      continue
    if (key.includes(term) && !choices.has(key)) choices.set(key, item)
  }
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    const timer = setTimeout(
      async () => {
        try {
          const values = await load({ type: 'choices', kind, account, orgs: config.orgs, term })
          if (!cancelled) setRemote((prev) => Array.from(new Set([...prev, ...values])))
        } catch (e) {
          if (!cancelled) setError((e as Error).message)
        } finally {
          if (!cancelled) setLoading(false)
        }
      },
      term ? 450 : 0,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [term, kind, config.orgs, account, load])
  return (
    <>
      <div className="editor-head">
        <button className="icon" title="返回" onClick={back}>
          <ArrowLeft />
        </button>
        <h2>{org ? '选择组织' : '选择仓库'}</h2>
        <div className="grow" />
        <button onClick={() => setSelected([])}>清空选择</button>
      </div>
      <main className="picker">
        <div className="search">
          <Search size={16} />
          <input
            type="search"
            autoFocus
            value={query}
            placeholder={org ? '搜索或输入组织名称' : '搜索或输入 owner/repo'}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="line">
          <small>已选 {selected.length} 项 · 留空表示全部</small>
          {loading && <LoaderCircle className="spin" size={15} />}
        </div>
        {error && <div role="alert">{error}</div>}
        {valid && !choices.has(term) && (
          <button
            onClick={() => {
              setSelected([...selected, term])
              setQuery('')
            }}
          >
            添加「{term}」
          </button>
        )}
        <div className="choices">
          {[...choices.values()].map((item) => (
            <label key={item}>
              <input
                type="checkbox"
                checked={selected.includes(item)}
                onChange={(e) =>
                  setSelected(
                    e.target.checked ? [...selected, item] : selected.filter((s) => s !== item),
                  )
                }
              />
              {item}
            </label>
          ))}
          {!loading && !choices.size && (
            <p>没有找到建议。可以输入完整的{org ? '组织名称' : '仓库路径'}手动添加。</p>
          )}
        </div>
      </main>
      <footer>
        <small>搜索范围为 GitHub 可见结果</small>
        <button className="primary" onClick={() => done(selected)}>
          <Check />
          完成
        </button>
      </footer>
    </>
  )
}
