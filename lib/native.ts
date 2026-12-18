import { browser, type Browser } from 'wxt/browser'
import { overviewKey, visible, type Folder } from './model.ts'

type Tab = Browser.tabs.Tab
export type Binding = { groupId: number; tabs: Record<string, number> }
export type Bindings = Record<string, Binding>
export const emptyKey = 'empty'
const isFolderPage = (key: string) => key === emptyKey || key === overviewKey
const ungrouped = browser.tabGroups.TAB_GROUP_ID_NONE
const placeholder = (id: string, key: string) =>
  browser.runtime.getURL('/pr.html') + '#' + id + '/' + key

// Cache this browser capability only for the lifetime of the worker.
let needsPair: boolean | undefined
async function requiresPair(windowId: number, binding: Binding) {
  if (binding.tabs[overviewKey] != null || 'vivExtData' in (await browser.windows.get(windowId)))
    return true
  // If metadata is missing, check for Vivaldi's discrepancy between tabs.get
  // and real membership before shrinking an existing stack.
  const [id] = Object.values(binding.tabs)
  if (id == null || binding.groupId === ungrouped) return false
  return (
    (await browser.tabs.get(id)).groupId === ungrouped &&
    (await browser.tabs.query({ groupId: binding.groupId })).some((tab) => tab.id === id)
  )
}

function folderTabs(prIds: string[], pair = false) {
  if (!prIds.length) return pair ? [overviewKey, emptyKey] : [emptyKey]
  return pair && prIds.length === 1 ? [...prIds, overviewKey] : prIds
}

// Older builds saved the ID returned by Vivaldi even when it made no stack.
const failedGroup = (folder: Folder) => folder.error?.startsWith('No group with id:')

function keyFor(tab: Tab, folder: Folder) {
  const url = tab.pendingUrl || tab.url
  if (!url) return
  const prefix = placeholder(folder.id, '')
  if (url.startsWith(prefix)) return url.slice(prefix.length)
  return folder.items.find(
    (p) =>
      url === p.url ||
      url.startsWith(p.url + '/') ||
      url.startsWith(p.url + '#') ||
      url.startsWith(p.url + '?'),
  )?.id
}

function pauseShared(folder: Folder, bindings: Bindings) {
  delete bindings[folder.id]
  folder.config.enabled = false
  folder.error = '已停止向共享标签组添加 PR'
}

// Session IDs expire when Chrome restarts. Require an extension page or a unique
// match of the saved group label and PR URLs. Never adopt a group by name alone.
export async function recover(folder: Folder, bindings: Bindings) {
  if (bindings[folder.id]) return
  if (!folder.groupTitle && !folder.singleKey && !failedGroup(folder)) return
  const tabs = await browser.tabs.query({ windowType: 'normal' })
  const groups = folder.groupTitle ? await browser.tabGroups.query({}) : []
  const candidates = groups.filter(
    (g) =>
      g.title === folder.groupTitle && !Object.values(bindings).some((b) => b.groupId === g.id),
  )
  const marked = candidates.filter((g) =>
    tabs.some(
      (t) => t.groupId === g.id && (t.pendingUrl || t.url)?.startsWith(placeholder(folder.id, '')),
    ),
  )
  const matches = marked.length
    ? marked
    : candidates.filter(
        (g) =>
          g.color === folder.config.color &&
          tabs.some((t) => t.groupId === g.id && keyFor(t, folder)),
      )
  if (matches.length > 1) throw new Error('找到多个相似的标签组，请移除多余的副本后重试')
  if (!matches.length) {
    // A restart or a failed first sync can restore placeholders without a
    // stack. Only reuse exact local URLs in one window, never loose GitHub tabs.
    const keys = folder.singleKey
      ? [folder.singleKey]
      : [overviewKey, emptyKey, ...visible(folder).map((p) => p.id)]
    const urls = new Map(keys.map((key) => [placeholder(folder.id, key), key]))
    const standalone: Binding = { groupId: ungrouped, tabs: {} }
    let windowId: number | undefined
    for (const tab of tabs) {
      if (tab.groupId !== ungrouped || tab.id == null) continue
      const key = urls.get(tab.pendingUrl || tab.url || '')
      if (!key) continue
      windowId ??= tab.windowId
      if (tab.windowId === windowId) standalone.tabs[key] ??= tab.id
    }
    if (windowId != null) bindings[folder.id] = standalone
    return
  }
  const group = matches[0]!
  if (group.shared) return pauseShared(folder, bindings)
  const groupId = group.id
  const binding: Binding = { groupId, tabs: {} }
  for (const t of tabs.filter((t) => t.groupId === groupId)) {
    const key = keyFor(t, folder)
    if (
      key &&
      !folder.hidden.includes(key) &&
      t.id != null &&
      (isFolderPage(key) || /^(?:web-)?\d+$/.test(key))
    )
      binding.tabs[key] ??= t.id
  }
  bindings[folder.id] = binding
}

// Observe only known tab IDs. Moving a tab into the group never gives ezit ownership.
export async function observe(folder: Folder, bindings: Bindings) {
  const binding = bindings[folder.id]
  if (!binding) return false
  let changed = false
  const ids = Object.values(binding.tabs)
  const groups = binding.groupId === ungrouped ? [] : await browser.tabGroups.query({})
  const tabs = await browser.tabs.query({ windowType: 'normal' })
  let group = groups.find((g) => g.id === binding.groupId)
  if (!group && binding.groupId !== ungrouped) {
    // A group moved to another window gets a fresh ID but retains its tabs.
    group = groups.find(
      (g) =>
        g.title === folder.groupTitle &&
        ids.length &&
        ids.every((id) => tabs.some((t) => t.id === id && t.groupId === g.id)),
    )
    if (group) {
      binding.groupId = group.id
      changed = true
    }
  }
  if (!group) {
    // Vivaldi dissolves a stack when only one tab remains. Reuse that exact
    // tab when rebuilding the pair after a manual close.
    const remaining = tabs.filter(
      (t) => t.groupId === ungrouped && t.id != null && ids.includes(t.id),
    )
    const dissolved = remaining.length === 1 && (ids.length > 1 || failedGroup(folder))
    if (!remaining.length || (binding.groupId !== ungrouped && !dissolved)) {
      delete bindings[folder.id]
      folder.config.enabled = false
      delete folder.singleKey
      return true
    }
    changed = binding.groupId !== ungrouped
    binding.groupId = ungrouped
  }
  if (group?.shared) {
    pauseShared(folder, bindings)
    return true
  }
  for (const [key, id] of Object.entries(binding.tabs)) {
    if (!tabs.some((t) => t.id === id && t.groupId === binding.groupId)) {
      changed = true
      delete binding.tabs[key]
      if (!isFolderPage(key) && !folder.hidden.includes(key)) folder.hidden.push(key)
    }
  }
  return changed
}

// Vivaldi 8.3 exposes stack membership through tabs.query, while tabs.get
// can report -1 even for members. Check the batch before the stack dissolves.
async function release(folder: Folder, binding: Binding, keys: string[]) {
  if (!keys.length) return
  const tabs = await browser.tabs.query({ groupId: binding.groupId })
  const close: number[] = []
  const detach: number[] = []
  for (const key of keys) {
    const id = binding.tabs[key]!
    const tab = tabs.find((t) => t.id === id && t.groupId === binding.groupId)
    if (!tab) continue
    // Only ever close our exact local placeholder. GitHub pages may contain a pending review.
    if (
      tab.url === placeholder(folder.id, key) &&
      !tab.pendingUrl &&
      (!tab.active || isFolderPage(key))
    ) {
      close.push(id)
    } else if (binding.groupId !== ungrouped) {
      detach.push(id)
    }
  }
  if (close.length) await browser.tabs.remove(close)
  if (detach.length) await browser.tabs.ungroup([detach[0]!, ...detach.slice(1)])
  for (const key of keys) delete binding.tabs[key]
}

export async function removeFolder(folder: Folder, bindings: Bindings) {
  const binding = bindings[folder.id]
  if (!binding) return
  await release(folder, binding, Object.keys(binding.tabs))
  delete bindings[folder.id]
}

async function addTabs(folder: Folder, binding: Binding, keys: string[], windowId: number) {
  const create = binding.groupId === ungrouped
  const missing = keys.filter((key) => binding.tabs[key] == null)
  if (!create && !missing.length) return
  const added: Record<string, number> = {}
  try {
    for (const key of missing) {
      const tab = await browser.tabs.create({
        active: false,
        windowId,
        url: placeholder(folder.id, key),
      })
      if (tab.id == null) throw new Error('无法创建标签页')
      added[key] = tab.id
    }
    const next = { ...binding.tabs, ...added }
    const ids = Object.values(create ? next : added)
    const groupId = await browser.tabs.group({
      tabIds: [ids[0]!, ...ids.slice(1)],
      ...(create ? { createProperties: { windowId } } : { groupId: binding.groupId }),
    })
    // Never release an old tab based on the returned ID alone. A single
    // ungrouped tab is recoverable below by adding the local overview.
    const tabs = await browser.tabs.query({ windowId })
    const membership = new Map(tabs.map((t) => [t.id, t.groupId]))
    const single = create && ids.length === 1 && membership.get(ids[0]) === ungrouped
    if (
      !single &&
      (groupId === ungrouped ||
        (!create && groupId !== binding.groupId) ||
        keys.some((key) => membership.get(next[key]) !== groupId))
    )
      throw new Error('未能将标签加入目录，请检查标签堆叠设置后重试')
    binding.groupId = single ? ungrouped : groupId
    binding.tabs = next
  } catch (error) {
    for (const [key, id] of Object.entries(added)) {
      const tab = await browser.tabs.get(id).catch(() => undefined)
      if (tab && !tab.active && (tab.pendingUrl || tab.url) === placeholder(folder.id, key))
        await browser.tabs.remove(id).catch(() => {})
    }
    throw error
  }
}

export async function renderGroup(folder: Folder, bindings: Bindings, windowId?: number) {
  const prIds = visible(folder).map((p) => p.id)
  const binding: Binding = bindings[folder.id] ?? { groupId: ungrouped, tabs: {} }
  const group =
    binding.groupId !== ungrouped ? await browser.tabGroups.get(binding.groupId) : undefined
  if (group?.shared) throw new Error('无法向共享标签组添加 PR')
  const loose = group ? [] : Object.values(binding.tabs)
  const target =
    group?.windowId ??
    (loose.length ? (await browser.tabs.get(loose[0]!)).windowId : undefined) ??
    windowId ??
    (await browser.windows.getLastFocused({ windowTypes: ['normal'] })).id
  if (target == null || target < 0) throw new Error('请先打开一个普通浏览器窗口')
  // Plan both members before shrinking a stack. Removing its penultimate
  // tab even briefly loses the stack's position and collapsed state.
  if (prIds.length < 2) needsPair ??= await requiresPair(target, binding)
  let keys = folderTabs(prIds, needsPair)
  await addTabs(folder, binding, keys, target)
  bindings[folder.id] = binding
  await release(
    folder,
    binding,
    Object.keys(binding.tabs).filter((key) => !keys.includes(key)),
  )

  if (keys.length === 1) {
    const key = keys[0]!
    const tab = (await browser.tabs.query({ windowId: target })).find(
      (t) => t.id === binding.tabs[key],
    )
    if (tab?.groupId === ungrouped) {
      needsPair = true
      binding.groupId = ungrouped
      folder.singleKey = key
      delete folder.groupTitle
      keys = folderTabs(prIds, true)
      await addTabs(folder, binding, keys, target)
    }
  }
  delete folder.singleKey
  const { groupId } = binding
  const title = folder.config.name + ' (' + prIds.length + ')'
  folder.groupTitle = title
  await browser.tabGroups.update(groupId, { title, color: folder.config.color })
  const members = await browser.tabs.query({ groupId })
  // Restored Vivaldi stacks can display internal URLs as the titles of
  // sleeping tabs. Only wake this folder's two local pages, never GitHub.
  if (binding.tabs[overviewKey] != null) {
    for (const key of keys) {
      const id = binding.tabs[key]!
      const tab = members.find((t) => t.id === id)
      if (
        tab?.discarded &&
        !tab.active &&
        !tab.pendingUrl &&
        tab.url === placeholder(folder.id, key) &&
        tab.title === tab.url
      )
        await browser.tabs.reload(id)
    }
  }
  // Move only managed tabs, within the existing group. Preserve its position.
  const ordered = keys.map((k) => binding.tabs[k]!)
  const start = members[0]?.index
  if (start != null) {
    for (const [i, id] of ordered.entries()) {
      if (members[i]?.id === id) continue
      const index = members.findIndex((t) => t.id === id)
      if (index < 0) continue
      await browser.tabs.move(id, { index: start + i })
      members.splice(i, 0, ...members.splice(index, 1))
    }
  }
  if (group?.collapsed && !members.some((t) => t.active))
    await browser.tabGroups.update(groupId, { collapsed: true })
}
