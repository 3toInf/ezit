// Opt-in smoke test. A new profile intentionally has no GitHub credentials.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { parsePage, readResults, parsePull } from '../lib/github.ts'
const context = await chromium.launchPersistentContext('', {
  channel: 'chrome',
  headless: true,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging'],
})
try {
  const cdp = await context.browser().newBrowserCDPSession()
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: resolve('.output/chrome-mv3') })
  const page = context.pages()[0]
  await page.goto('chrome-extension://' + id + '/popup.html')
  await page.getByRole('link', { name: '登录 GitHub' }).waitFor({ timeout: 50000 })
  assert.equal(await page.getByRole('alert').count(), 0, await page.locator('body').innerText())
  console.log('Chrome', context.browser().version(), 'detected logged out GitHub session')
  const worker = context.serviceWorkers()[0]
  const html = await worker.evaluate(async () => {
    const response = await fetch(
      'https://github.com/search?q=is%3Apr+is%3Aopen+repo%3Amicrosoft%2Fvscode+archived%3Afalse&type=pullrequests&p=1&s=updated&o=desc',
      { credentials: 'include', headers: { Accept: 'text/html' } },
    )
    if (!response.ok) throw new Error('Public GitHub search returned HTTP ' + response.status)
    return response.text()
  })
  const pageData = parsePage(html)
  assert.equal(pageData.login, undefined)
  const results = readResults(pageData.data)
  const rows = results.results.map(parsePull)
  assert.ok(rows.length > 0 && rows.every((r) => r.repo === 'microsoft/vscode'))
  console.log('Verified', rows.length, 'public PRs from the GitHub search page')
} finally {
  await context.close()
}
