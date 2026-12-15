import { browser, type Browser } from 'wxt/browser'
import { visible, type Folder } from './model.ts'

type Tab = Browser.tabs.Tab
export type Binding = { groupId: number; tabs: Record<string, number> }
export type Bindings = Record<string, Binding>
export const emptyKey = 'empty'
const ungrouped = browser.tabGroups.TAB_GROUP_ID_NONE
const placeholder = (id: string, key: string) =>
  browser.runtime.getURL('/pr.html') + '#' + id + '/' + key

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

// Session IDs expire when Chrome restarts. Require an extension page or a unique
// match of the saved group label and PR URLs. Never adopt a group by name alone.
export async function recover(folder: Folder, bindings: Bindings) {
  if (bindings[folder.id]) return
  if (!folder.groupTitle && !folder.singleKey && !failedGroup(folder)) return
  const tabs = await browser.tabs.query({ windowType: 'normal' })
  if (folder.singleKey || failedGroup(folder)) {
    // A failed first sync can leave multiple placeholders. Only reuse exact
    // local URLs in one window, never an ungrouped GitHub page.
    const keys = folder.singleKey ? [folder.singleKey] : visible(folder).map((p) => p.id)
    if (!keys.length) keys.push(emptyKey)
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
    if (windowId != null) {
      bindings[folder.id] = standalone
      return
    }
  }
  if (!folder.groupTitle) return
  const groups = await browser.tabGroups.query({})
  const candidates = groups.filter(
    (g) =>
      !g.shared &&
      g.title === folder.groupTitle &&
      !Object.values(bindings).some((b) => b.groupId === g.id),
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
  if (!matches.length) return
  const groupId = matches[0]!.id
  const binding: Binding = { groupId, tabs: {} }
  for (const t of tabs.filter((t) => t.groupId === groupId)) {
    const key = keyFor(t, folder)
    if (
      key &&
      !folder.hidden.includes(key) &&
      t.id != null &&
      (key === emptyKey || /^(?:web-)?\d+$/.test(key))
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
    // Vivaldi dissolves a stack when only one tab remains. Keep tracking
    // that exact tab, so a future sync can stack it with new results.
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
    delete bindings[folder.id]
    folder.config.enabled = false
    folder.error = '已停止向共享标签组添加 PR'
    return true
  }
  for (const [key, id] of Object.entries(binding.tabs)) {
    if (!tabs.some((t) => t.id === id && t.groupId === binding.groupId)) {
      changed = true
      delete binding.tabs[key]
      if (key !== emptyKey && !folder.hidden.includes(key)) folder.hidden.push(key)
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
      (!tab.active || key === emptyKey)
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
  const added: Record<string, number> = {}
  try {
    for (const key of keys) {
      const tab = await browser.tabs.create({
        active: false,
        windowId,
        url: placeholder(folder.id, key),
      })
      if (tab.id == null) throw new Error('无法创建标签页')
      added[key] = tab.id
    }
    const create = binding.groupId === ungrouped
    const ids = create
      ? [...Object.values(binding.tabs), ...Object.values(added)]
      : Object.values(added)
    binding.groupId = await browser.tabs.group({
      tabIds: [ids[0]!, ...ids.slice(1)],
      ...(create ? { createProperties: { windowId } } : { groupId: binding.groupId }),
    })
    Object.assign(binding.tabs, added)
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
  const rows = visible(folder)
  const keys = rows.length ? rows.map((p) => p.id) : [emptyKey]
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
  // Vivaldi returns a phantom group ID for one tab. Start with two whenever
  // possible, and keep adding before removing so existing groups survive.
  const missing = keys.filter((key) => binding.tabs[key] == null)
  if (!group && (missing.length || loose.length > 1)) {
    await addTabs(folder, binding, missing.splice(0, Math.max(0, 2 - loose.length)), target)
    bindings[folder.id] = binding
  }
  for (const key of missing) await addTabs(folder, binding, [key], target)
  await release(
    folder,
    binding,
    Object.keys(binding.tabs).filter((key) => !keys.includes(key)),
  )

  const ordered = keys.map((k) => binding.tabs[k]!)
  if (keys.length === 1) {
    const tab = (await browser.tabs.query({ windowId: target })).find((t) => t.id === ordered[0])
    if (tab?.groupId === ungrouped) {
      binding.groupId = ungrouped
      folder.singleKey = keys[0]
      delete folder.groupTitle
      return
    }
  }
  delete folder.singleKey
  const { groupId } = binding
  const title = folder.config.name + ' (' + rows.length + ')'
  folder.groupTitle = title
  await browser.tabGroups.update(groupId, { title, color: folder.config.color })
  // Move only managed tabs, within the existing group. Preserve its position.
  const members = await browser.tabs.query({ groupId })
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
