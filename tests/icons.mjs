import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
const browser = await chromium.launch({ channel: 'chromium' })
try {
  const page = await browser.newPage()
  const svg = await readFile('public/mark.svg', 'utf8')
  await page.setContent('<style>body{margin:0}</style>' + svg)
  for (const size of [16, 32, 48, 128]) {
    await page.setViewportSize({ width: size, height: size })
    await page.screenshot({ path: 'public/icon/' + size + '.png', omitBackground: true })
  }
} finally {
  await browser.close()
}
