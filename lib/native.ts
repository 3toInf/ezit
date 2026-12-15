import { browser, type Browser } from 'wxt/browser'
import { visible, type Folder } from './model.ts'

type Tab = Browser.tabs.Tab
export type Binding = { groupId: number; tabs: Record<string, number> }
export type Bindings = Record<string, Binding>
export const emptyKey = 'empty'
const placeholder = (id: string, key: string) =>
  browser.runtime.getURL('/pr.html') + '#' + id + '/' + key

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
  if (bindings[folder.id] || !folder.groupTitle) return
  const groups = await browser.tabGroups.query({})
  const tabs = await browser.tabs.query({ windowType: 'normal' })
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
  const groups = await browser.tabGroups.query({})
  const tabs = await browser.tabs.query({ windowType: 'normal' })
  let group = groups.find((g) => g.id === binding.groupId)
  if (!group) {
    // A group moved to another window gets a fresh ID but retains its tabs.
    const ids = Object.values(binding.tabs)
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
  if (!group || group.shared) {
    delete bindings[folder.id]
    folder.config.enabled = false
    if (group?.shared) folder.error = '已停止向共享标签组添加 PR'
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

async function release(folder: Folder, binding: Binding, key: string) {
  const id = binding.tabs[key]!
  const tab = await browser.tabs.get(id).catch(() => undefined)
  if (tab && tab.groupId === binding.groupId) {
    // Only ever close our exact local placeholder. GitHub pages may contain a pending review.
    if (
      tab.url === placeholder(folder.id, key) &&
      !tab.pendingUrl &&
      (!tab.active || key === emptyKey)
    ) {
      await browser.tabs.remove(id)
    } else {
      await browser.tabs.ungroup(id)
    }
  }
  delete binding.tabs[key]
}

export async function removeFolder(folder: Folder, bindings: Bindings) {
  const binding = bindings[folder.id]
  if (!binding) return
  for (const key of Object.keys(binding.tabs)) await release(folder, binding, key)
  delete bindings[folder.id]
}

export async function renderGroup(folder: Folder, bindings: Bindings, windowId?: number) {
  const rows = visible(folder)
  const keys = rows.length ? rows.map((p) => p.id) : [emptyKey]
  let binding: Binding | undefined = bindings[folder.id]
  const group = binding && (await browser.tabGroups.get(binding.groupId))
  if (group?.shared) throw new Error('无法向共享标签组添加 PR')
  const target =
    group?.windowId ??
    windowId ??
    (await browser.windows.getLastFocused({ windowTypes: ['normal'] })).id
  if (target == null || target < 0) throw new Error('请先打开一个普通 Chrome 窗口')
  // Add before removing, so an empty result or full replacement preserves the group.
  for (const key of keys) {
    if (binding?.tabs[key] != null) continue
    const tab = await browser.tabs.create({
      active: false,
      windowId: target,
      url: placeholder(folder.id, key),
    })
    if (tab.id == null) throw new Error('无法创建标签页')
    try {
      if (!binding) {
        const groupId = await browser.tabs.group({ tabIds: tab.id })
        bindings[folder.id] = binding = { groupId, tabs: {} }
      } else {
        await browser.tabs.group({ tabIds: tab.id, groupId: binding.groupId })
      }
      binding.tabs[key] = tab.id
    } catch (e) {
      const current = await browser.tabs.get(tab.id).catch(() => undefined)
      if (current?.url === placeholder(folder.id, key) && !current.active && !current.pendingUrl)
        await browser.tabs.remove(tab.id)
      throw e
    }
  }
  if (!binding) return
  for (const key of Object.keys(binding.tabs)) {
    if (!keys.includes(key)) await release(folder, binding, key)
  }
  const { groupId } = binding
  const title = folder.config.name + ' (' + rows.length + ')'
  folder.groupTitle = title
  await browser.tabGroups.update(groupId, { title, color: folder.config.color })
  // Move only managed tabs, within the existing group. Preserve its position.
  const members = await browser.tabs.query({ groupId })
  const ordered = keys.map((k) => binding!.tabs[k]!)
  const start = members[0]?.index
  if (start != null && ordered.some((id, i) => id !== members[i]?.id)) {
    for (let i = 0; i < ordered.length; i++) {
      const tab = await browser.tabs.get(ordered[i]!)
      if (tab.groupId === groupId && tab.index !== start + i)
        await browser.tabs.move(ordered[i]!, { index: start + i })
    }
  }
  if (group?.collapsed && !members.some((t) => t.active))
    await browser.tabGroups.update(groupId, { collapsed: true })
}
