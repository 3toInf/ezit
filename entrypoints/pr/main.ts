import { browser } from 'wxt/browser'
import { overviewKey, visible, type State } from '../../lib/model.ts'

const [folderId, key] = location.hash.slice(1).split('/')
const heading = document.querySelector('h1')!
const note = document.querySelector('p')!

let tabId: number | undefined
async function update(state?: State) {
  const { account } = await browser.storage.session.get('account')
  if (!account || account !== state?.login) {
    document.title = heading.textContent = '等待 GitHub 登录'
    note.textContent = '请在当前浏览器中登录 GitHub，或点击 ezit 重新检测。'
    return
  }
  const folder = state.folders.find((f) => f.id === folderId)
  if (folder && key === overviewKey) {
    const rows = visible(folder)
    const lastSync = folder.lastSync
      ? new Date(folder.lastSync).toLocaleString('zh-CN')
      : '尚未同步'
    document.title = folder.config.name + ' · ezit'
    heading.textContent = folder.config.name
    note.textContent = `可见 ${rows.length} 条 PR · 已隐藏 ${folder.hidden.length} 条 · 上次同步 ${lastSync}`
    return
  }
  const item = folder?.items.find((p) => p.id === key)
  if (item) {
    document.title =
      (item.draft ? '[草稿] ' : '') + item.title + ' · ' + item.repo + ' #' + item.number
    heading.textContent = item.title
    note.textContent = item.repo + ' #' + item.number
    if (
      (await browser.tabs.getCurrent())?.active &&
      /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(item.url)
    ) {
      location.replace(item.url)
    }
  } else {
    const empty = folder && key === 'empty'
    document.title = heading.textContent = empty
      ? folder.hidden.length
        ? '没有可见的 PR'
        : '暂无匹配的 PR'
      : '此条目已失效'
    note.textContent = empty
      ? folder.config.name +
        (folder.hidden.length
          ? ' · 在 ezit 中选择「恢复隐藏」以重新显示 PR'
          : ' · 点击 ezit 工具栏图标管理目录')
      : '请从 ezit 目录重新打开。'
  }
}
browser.storage.local.onChanged.addListener((changes) => {
  if (changes.state) void update(changes.state.newValue as State)
})
async function read() {
  const { state } = await browser.storage.local.get('state')
  await update(state as State)
}
browser.storage.session.onChanged.addListener((changes) => {
  if (changes.account) void read()
})
browser.tabs.onActivated.addListener((info) => {
  if (info.tabId === tabId) void read()
})
void browser.tabs.getCurrent().then((tab) => {
  tabId = tab?.id
  return read()
})
