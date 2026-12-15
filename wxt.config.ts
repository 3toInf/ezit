import { defineConfig } from 'wxt'

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'ezit · GitHub Live Folders',
    description: '在 Chrome 标签栏自动整理你创建、参与和待评审的 GitHub Pull Requests。',
    permissions: ['storage', 'alarms', 'tabGroups'],
    host_permissions: ['https://github.com/*'],
    minimum_chrome_version: '120',
    action: { default_title: '管理 ezit 动态目录' },
  },
})
