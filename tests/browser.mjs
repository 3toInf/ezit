import { chromium } from 'playwright'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { defaults } from '../lib/model.ts'

const path = resolve('.output/chrome-mv3')
async function launch(profile, signedIn = false) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: process.env.EZIT_CHROME ? 'chrome' : 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: process.env.EZIT_CHROME
      ? ['--enable-unsafe-extension-debugging']
      : [
          '--disable-extensions-except=' + path,
          '--load-extension=' + path,
          '--enable-unsafe-extension-debugging',
        ],
    viewport: { width: 400, height: 600 },
  })
  try {
    if (process.env.EZIT_CHROME) {
      const cdp = await context.browser().newBrowserCDPSession()
      const { id } = await cdp.send('Extensions.loadUnpacked', { path })
      await context.pages()[0].goto('chrome-extension://' + id + '/popup.html')
    }
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 6000 }))
    const base = new URL(worker.url()).protocol + '//' + new URL(worker.url()).host
    console.log('Browser', context.browser().version(), base)
    await context.route('https://github.com/**', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<title>Mock PR</title><textarea></textarea>' }),
    )
    // Exercise the production HTML parser and account checks with a controlled web session.
    await worker.evaluate((signedIn) => {
      globalThis.queries = []
      globalThis.account = signedIn ? 'octocat' : ''
      globalThis.fetch = async (url, opts) => {
        const { origin, pathname, searchParams } = new URL(url)
        if (
          origin !== 'https://github.com' ||
          opts.credentials !== 'include' ||
          new Headers(opts.headers).has('authorization')
        )
          throw new Error('Unexpected request')
        const login = globalThis.mode === 'expired' ? '' : globalThis.account
        const html = (body = '') =>
          new Response('<meta name="user-login" content="' + login + '">' + body)
        if (pathname === '/') return html()
        if (pathname === '/settings/organizations' && globalThis.mode === 'limited')
          return new Response('', { status: 429, headers: { 'retry-after': '75' } })
        if (pathname === '/settings/organizations')
          return html('<a href="/orgs/octo/people">octo</a>')
        if (pathname === '/settings/repositories') return html('<a href="/octo/web">web</a>')
        if (pathname !== '/search') throw new Error('Unexpected endpoint')
        const type = searchParams.get('type')
        if (type === 'pullrequests') queries.push(searchParams.get('q'))
        if (globalThis.mode === 'offline') throw new Error('offline')
        const results = [...(globalThis.rows ?? [1, 2, 3])].reverse().map((n) => ({
          id: String(n),
          number: n,
          repo: { repository: { owner_login: 'octo', name: 'web' } },
          state: 'open',
          hl_title: (globalThis.prefix ?? 'Change ') + n,
          created: new Date(9000 - n * 1000).toISOString(),
        }))
        const route = {
          results,
          logged_in: true,
          type,
          errors: [],
          page: 1,
          page_count: results.length ? 1 : 0,
          result_count: results.length + (globalThis.mode === 'incomplete' ? 1 : 0),
        }
        return html(
          '<script type="application/json" data-target="react-app.embeddedData">' +
            JSON.stringify({ payload: { blackbirdSearchRoute: route } }) +
            '</script>',
        )
      }
    }, signedIn)
    const page = context.pages()[0]
    page.setDefaultTimeout(4000)
    page.on('pageerror', (e) => console.error('Page error', e))
    await page.goto(base + '/popup.html')
    const snapshot = () =>
      worker.evaluate(async () => {
        const { state } = await chrome.storage.local.get('state')
        const { bindings } = await chrome.storage.session.get('bindings')
        const tabs = (await chrome.tabs.query({})).map(
          ({ id, groupId, url, title, active, windowId }) => ({
            id,
            groupId,
            url,
            title,
            active,
            windowId,
          }),
        )
        return {
          folders: state?.folders ?? [],
          bindings,
          tabs,
          groups: await chrome.tabGroups.query({}),
        }
      })
    async function wait(predicate, desc) {
      for (let i = 0; i < 60; i++) {
        const state = await snapshot()
        if (predicate(state)) return state
        await sleep(80)
      }
      console.dir(await snapshot(), { depth: 4 })
      throw new Error(desc)
    }
    const send = async (cmd) => {
      const result = await page.evaluate((c) => chrome.runtime.sendMessage(c), cmd)
      if (result?.error) throw new Error(result.error)
      return result.data
    }
    return { context, page, worker, send, wait, snapshot, base }
  } catch (e) {
    await context.close()
    throw e
  }
}

async function launchWithVivaldiMocks(t, rows = [], metadata = true) {
  const profile = await mkdtemp(tmpdir() + '/ezit-stacks-')
  let app
  t.after(async () => {
    await app?.context.close()
    await rm(profile, { recursive: true, force: true })
  })
  app = await launch(profile, true)
  const { worker, send, snapshot } = app
  await send({ type: 'detect' })
  // Reproduce Vivaldi 8.3's group API behavior in Chromium.
  await worker.evaluate(
    ({ rows, metadata }) => {
      globalThis.rows = rows
      const { tabs, windows } = globalThis.browser?.runtime?.id ? browser : chrome
      if (metadata) {
        const getWindow = windows.get.bind(windows)
        windows.get = async (id) => ({ ...(await getWindow(id)), vivExtData: '{}' })
      }
      const group = tabs.group.bind(tabs)
      const get = tabs.get.bind(tabs)
      const remove = tabs.remove.bind(tabs)
      tabs.group = async (options) => {
        if (options.groupId == null && [options.tabIds].flat().length === 1) return 267657316
        return group(options)
      }
      tabs.get = async (id) => ({ ...(await get(id)), groupId: -1 })
      tabs.remove = async (ids) => {
        await remove(ids)
        for (const { id } of await chrome.tabGroups.query({})) {
          const members = await tabs.query({ groupId: id })
          if (members.length === 1) await tabs.ungroup(members[0].id)
        }
      }
    },
    { rows, metadata },
  )
  const sync = async (rows) => {
    await worker.evaluate((rows) => {
      globalThis.rows = rows
    }, rows)
    const { folders } = await send({ type: 'refresh' })
    assert.equal(folders[0].error, undefined)
    assert.equal(folders[0].config.enabled, true)
    return snapshot()
  }
  return { ...app, sync }
}

test('Vivaldi keeps the same stack across two, one and zero visible PRs', async (t) => {
  const app = await launchWithVivaldiMocks(t, [1, 2, 3])
  const { worker, send, wait, snapshot, sync } = app
  const {
    folders: [folder],
  } = await send({ type: 'save', config: defaults() })
  const { id } = folder
  assert.equal(folder.error, undefined)
  const initial = await wait(
    (s) => s.tabs.some((t) => t.title.includes('Change 3')),
    'initial stack',
  )
  assert.equal(initial.groups[0].title, 'Pull Requests (3)')
  const kept = initial.bindings[id].tabs[3]
  // Upgrade from a failed sync with loose placeholders and no session IDs.
  await worker.evaluate(async (ids) => {
    await chrome.tabs.ungroup(ids)
    const { state } = await chrome.storage.local.get('state')
    delete state.folders[0].groupTitle
    state.folders[0].error = 'No group with id: 267657316.'
    await chrome.storage.local.set({ state })
    await chrome.storage.session.clear()
  }, Object.values(initial.bindings[id].tabs))
  const recovered = await send({ type: 'detect' })
  assert.equal(recovered.folders[0].error, undefined)
  assert.deepEqual((await snapshot()).bindings[id].tabs, initial.bindings[id].tabs)
  const start = await sync([2, 3])
  const groupId = start.groups[0].id
  await worker.evaluate((id) => chrome.tabGroups.update(id, { collapsed: true }), groupId)
  const single = await sync([3])
  assert.equal(single.groups.length, 1)
  assert.equal(single.groups[0].id, groupId)
  assert.equal(single.groups[0].collapsed, true)
  assert.equal(single.groups[0].title, 'Pull Requests (1)')
  assert.equal(single.bindings[id].tabs[3], kept)
  const singleTabs = single.tabs.filter((t) => t.groupId === single.groups[0].id)
  assert.equal(singleTabs.length, 2)
  const overview = singleTabs.find((t) => t.id !== kept)
  assert.ok(overview.url?.startsWith(app.base + '/pr.html#' + id + '/'))
  await wait(
    (s) => s.tabs.some((t) => t.id === overview.id && t.title.includes('Pull Requests')),
    'missing folder name',
  )
  await worker.evaluate(() => chrome.storage.session.clear())
  await send({ type: 'detect' })
  const restarted = await snapshot()
  assert.equal(restarted.groups.length, 1)
  assert.equal(restarted.groups[0].title, 'Pull Requests (1)')
  assert.deepEqual(restarted.bindings[id], single.bindings[id])
  assert.equal(restarted.tabs.filter((t) => t.url?.includes('/pr.html')).length, 2)
  const empty = await sync([])
  assert.equal(empty.groups[0].id, groupId)
  assert.equal(empty.groups[0].title, 'Pull Requests (0)')
  assert.equal(empty.bindings[id].tabs.folder, overview.id)
  assert.deepEqual(
    empty.tabs.filter((t) => t.groupId === groupId).map((t) => t.id),
    [overview.id, empty.bindings[id].tabs.empty],
  )
  const back = await sync([3])
  assert.equal(back.groups[0].id, groupId)
  assert.equal(back.bindings[id].tabs.folder, overview.id)
  assert.ok(!back.tabs.some((t) => t.id === empty.bindings[id].tabs.empty))
  const pair = await sync([3, 4])
  assert.equal(pair.groups.length, 1)
  assert.equal(pair.groups[0].id, groupId)
  assert.equal(pair.groups[0].collapsed, true)
  assert.equal(pair.groups[0].color, start.groups[0].color)
  assert.equal(
    pair.tabs.findIndex((t) => t.groupId === groupId),
    start.tabs.findIndex((t) => t.groupId === groupId),
  )
  assert.ok(!pair.tabs.some((t) => t.id === overview.id))
  assert.deepEqual(
    pair.tabs.filter((t) => t.groupId === pair.groups[0].id).map((t) => t.id),
    [pair.bindings[id].tabs[4], back.bindings[id].tabs[3]],
  )
  await worker.evaluate(
    (id) => (globalThis.browser ?? chrome).tabs.remove(id),
    pair.bindings[id].tabs[4],
  )
  await wait(
    (s) => s.folders[0].hidden.includes('4') && s.groups[0]?.title === 'Pull Requests (1)',
    'missing stack after manual close',
  )
  await sync([])
  await send({ type: 'delete', id })
  assert.ok(!(await snapshot()).tabs.some((t) => t.url?.includes('/pr.html')))
})

test('Vivaldi restores empty stacks and replaces individual helpers until the whole stack closes', async (t) => {
  const app = await launchWithVivaldiMocks(t)
  const { worker, send, wait, snapshot, sync } = app
  const fresh = await send({ type: 'save', config: defaults() })
  assert.equal(fresh.folders[0].error, undefined)
  const { id } = fresh.folders[0]
  const empty = await wait((s) => s.tabs.some((t) => t.title === '暂无匹配的 PR'), 'empty page')
  assert.equal(empty.groups.length, 1)
  assert.equal(empty.groups[0].title, 'Pull Requests (0)')
  assert.equal(empty.tabs.filter((t) => t.groupId === empty.groups[0].id).length, 2)
  await worker.evaluate(() => chrome.storage.session.clear())
  await send({ type: 'detect' })
  const recovered = await snapshot()
  assert.deepEqual(recovered.bindings[id], empty.bindings[id])
  assert.equal(recovered.tabs.filter((t) => t.url?.includes('/pr.html')).length, 2)
  // Session restore may bring back local tabs before their old stack.
  await worker.evaluate(async (ids) => {
    await chrome.storage.session.clear()
    await chrome.tabs.ungroup(ids)
  }, Object.values(empty.bindings[id].tabs))
  await send({ type: 'detect' })
  const regrouped = await snapshot()
  assert.equal(regrouped.groups.length, 1)
  assert.deepEqual(regrouped.bindings[id].tabs, empty.bindings[id].tabs)
  assert.equal(regrouped.tabs.filter((t) => t.url?.includes('/pr.html')).length, 2)
  const close = (id) =>
    worker.evaluate((tab) => (globalThis.browser ?? chrome).tabs.remove(tab), id)
  await close(empty.bindings[id].tabs.empty)
  await wait(
    (s) =>
      s.groups.length === 1 &&
      s.bindings[id]?.tabs.empty &&
      s.bindings[id].tabs.empty !== empty.bindings[id].tabs.empty,
    'replace empty page',
  )
  const one = await sync([1])
  assert.equal(one.groups[0]?.title, 'Pull Requests (1)')
  assert.equal(one.tabs.filter((t) => t.groupId === one.groups[0].id).length, 2)
  const onlyPR = one.bindings[id].tabs[1]
  await close(one.bindings[id].tabs.folder)
  const repaired = await wait(
    (s) =>
      s.groups.length === 1 &&
      s.bindings[id]?.tabs.folder &&
      s.bindings[id].tabs.folder !== one.bindings[id].tabs.folder,
    'replace overview',
  )
  assert.equal(repaired.bindings[id].tabs[1], onlyPR)
  assert.deepEqual(repaired.folders[0].hidden, [])
  await close(onlyPR)
  const hidden = await wait(
    (s) =>
      s.groups[0]?.title === 'Pull Requests (0)' && s.tabs.some((t) => t.title === '没有可见的 PR'),
    'all PRs hidden',
  )
  assert.deepEqual(hidden.folders[0].hidden, ['1'])
  const overview = app.context.pages().find((p) => p.url().endsWith('#' + id + '/folder'))
  await overview.getByText(/可见 0 .*已隐藏 1 .*上次同步/).waitFor({ timeout: 3000 })
  await close(Object.values(hidden.bindings[id].tabs))
  await wait((s) => !s.folders[0].config.enabled, 'closing stack pauses the folder')
  await send({ type: 'refresh' })
  assert.equal((await snapshot()).groups.length, 0)
})

test('Vivaldi without window metadata keeps the original stack on its first shrink', async (t) => {
  const { send, snapshot, sync } = await launchWithVivaldiMocks(t, [1, 2], false)
  await send({ type: 'save', config: defaults() })
  const initial = await snapshot()
  const one = await sync([1])
  assert.equal(one.groups[0].id, initial.groups[0].id)
  assert.equal(one.groups[0].title, 'Pull Requests (1)')
})

test('Vivaldi without window metadata upgrades standalone placeholders and preserves drafts', async (t) => {
  const app = await launchWithVivaldiMocks(t, [], false)
  const { worker, send, wait, snapshot, sync } = app
  const {
    folders: [folder],
  } = await send({ type: 'save', config: defaults() })
  const freshId = folder.id
  const empty = await snapshot()
  assert.equal(empty.groups[0]?.title, 'Pull Requests (0)')
  const one = await sync([1])
  const onlyPR = one.bindings[freshId].tabs[1]
  // The previous release saved a single PR as an ungrouped placeholder.
  await worker.evaluate(async (overview) => {
    await (globalThis.browser ?? chrome).tabs.remove(overview)
    const { state } = await chrome.storage.local.get('state')
    delete state.folders[0].groupTitle
    state.folders[0].singleKey = '1'
    await chrome.storage.local.set({ state })
    await chrome.storage.session.clear()
  }, one.bindings[freshId].tabs.folder)
  await send({ type: 'detect' })
  const upgraded = await snapshot()
  assert.equal(upgraded.groups[0]?.title, 'Pull Requests (1)')
  assert.equal(upgraded.bindings[freshId].tabs[1], onlyPR)
  assert.equal(upgraded.tabs.filter((t) => t.url?.includes('/pr.html')).length, 2)
  await worker.evaluate((tab) => chrome.tabs.update(tab, { active: true }), onlyPR)
  await wait(
    (s) => s.tabs.some((t) => t.id === onlyPR && t.title === 'Mock PR'),
    'open the only PR',
  )
  const pr = app.context.pages().find((p) => p.url().endsWith('/pull/1'))
  await pr.locator('textarea').fill('pending review')
  await worker.evaluate(() => chrome.storage.session.clear())
  await send({ type: 'detect' })
  assert.equal((await snapshot()).bindings[freshId].tabs[1], onlyPR)
  assert.equal((await sync([1, 2])).groups[0].title, 'Pull Requests (2)')
  assert.equal(await pr.locator('textarea').inputValue(), 'pending review')
  const cleared = await sync([])
  assert.equal(cleared.groups[0].title, 'Pull Requests (0)')
  assert.equal(cleared.tabs.find((t) => t.id === onlyPR).groupId, -1)
  assert.equal(await pr.locator('textarea').inputValue(), 'pending review')
})

test('a failed stack addition leaves existing tabs intact for retry', async (t) => {
  const { worker, send, snapshot, sync } = await launchWithVivaldiMocks(t, [1, 2])
  const {
    folders: [folder],
  } = await send({ type: 'save', config: defaults() })
  const start = await snapshot()
  await worker.evaluate(() => {
    globalThis.rows = [1]
    const { tabs } = globalThis.browser ?? chrome
    const group = tabs.group
    tabs.group = async (options) => {
      tabs.group = group
      return options.groupId
    }
  })
  const failed = await send({ type: 'refresh' })
  assert.ok(failed.folders[0].error)
  const after = await snapshot()
  assert.deepEqual(
    after.tabs.map((t) => t.id),
    start.tabs.map((t) => t.id),
  )
  assert.deepEqual(after.bindings[folder.id], start.bindings[folder.id])
  const retried = await sync([1])
  assert.equal(retried.groups[0].id, start.groups[0].id)
  assert.equal(retried.groups[0].title, 'Pull Requests (1)')
})

test('Vivaldi leaves paused and shared stacks alone after session recovery', async (t) => {
  const { worker, send, snapshot } = await launchWithVivaldiMocks(t)
  const {
    folders: [{ id }],
  } = await send({ type: 'save', config: defaults() })
  const initial = await snapshot()
  await send({ type: 'pause', id })
  await worker.evaluate(async () => {
    globalThis.rows = [1, 2]
    await chrome.storage.session.clear()
  })
  await send({ type: 'detect' })
  assert.deepEqual((await snapshot()).groups, initial.groups)
  await worker.evaluate(() => {
    const { tabGroups } = globalThis.browser ?? chrome
    const query = tabGroups.query.bind(tabGroups)
    tabGroups.query = async (options) => (await query(options)).map((g) => ({ ...g, shared: true }))
  })
  await send({ type: 'resume', id })
  const shared = await snapshot()
  assert.equal(shared.folders[0].config.enabled, false)
  assert.equal(shared.groups.length, 1)
  assert.deepEqual(
    shared.tabs.map((t) => t.id),
    initial.tabs.map((t) => t.id),
  )
})

test(
  'native groups, popup, lazy PR pages, sync errors, manual changes and restart',
  { timeout: 90000 },
  async (t) => {
    const profile = await mkdtemp(tmpdir() + '/ezit-test-')
    let app
    t.after(async () => {
      await app?.context.close()
      await rm(profile, { recursive: true, force: true })
    })
    app = await launch(profile)
    const { page, worker, send, wait, snapshot, context } = app
    const click = (text) => page.getByRole('button', { name: text, exact: true }).click()
    const shot = async (name) => {
      if (process.env.EZIT_SCREENSHOTS)
        await page
          .locator('body')
          .screenshot({ path: process.env.EZIT_SCREENSHOTS + '/' + name + '.png' })
    }
    await page.getByRole('link', { name: '登录 GitHub' }).waitFor()
    await shot('connect')
    await worker.evaluate(() => {
      globalThis.account = 'octocat'
    })
    const loginPage = await context.newPage()
    await loginPage.goto('https://github.com/')
    await page.getByText('@octocat').waitFor()
    await loginPage.close()
    await page.bringToFront()
    await click('新建目录')
    await shot('templates')
    await page.getByRole('button', { name: /^Pull Requests/ }).click()
    await click('选择组织')
    await page.getByLabel('octo', { exact: true }).check()
    await click('完成')
    await click('选择仓库')
    await page.getByLabel('octo/web', { exact: true }).check()
    await shot('picker')
    await click('完成')
    await click('预览数量')
    await page.getByText('匹配 3 条 PR').waitFor()
    await shot('editor')
    assert.ok(
      await page.locator('.editor').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      'settings should fit the popup',
    )
    await click('保存目录')
    await page.getByText('Pull Requests', { exact: true }).waitFor()
    const state = await wait(
      (s) => s.tabs.filter((t) => t.title.includes('Change')).length === 3,
      'missing placeholders',
    )
    const folder = state.folders[0]
    const { id, config } = folder
    const binding = state.bindings[id]
    assert.equal(state.groups[0].title, 'Pull Requests (3)')
    assert.ok(state.tabs.every((t) => !t.url?.startsWith('https://github.com')))
    assert.deepEqual(
      state.tabs.filter((t) => t.groupId === binding.groupId).map((t) => t.id),
      [binding.tabs[3], binding.tabs[2], binding.tabs[1]],
    )
    assert.ok(
      !JSON.stringify(await worker.evaluate(() => chrome.storage.local.get(null))).includes('mock'),
    )
    assert.deepEqual(folder.config.orgs, ['octo'])
    assert.deepEqual(folder.config.repos, ['octo/web'])
    // Restore the old single-account state after session IDs are cleared.
    await worker.evaluate(async () => {
      await chrome.storage.session.clear()
      await chrome.storage.session.set({ token: 'obsolete' })
    })
    await send({ type: 'detect' })
    assert.equal((await snapshot()).groups.length, 1)
    assert.deepEqual((await snapshot()).bindings[id], binding)
    assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get('token')), {})

    // Exercise the real alarm event without waiting three minutes.
    const alarm = await worker.evaluate(async () => {
      const alarm = await chrome.alarms.get('ezit-sync')
      const { state } = await chrome.storage.local.get('state')
      state.folders[0].lastAttempt = 0
      await chrome.storage.local.set({ state })
      await chrome.alarms.create('ezit-sync', { when: Date.now() + 120, periodInMinutes: 1 })
      return alarm
    })
    assert.ok(alarm)
    await wait(
      (s) => s.folders[0].lastSync > folder.lastSync && s.folders[0].lastAttempt > 0,
      'alarm did not refresh',
    )
    await worker.evaluate((g) => chrome.tabGroups.update(g, { collapsed: true }), binding.groupId)
    await worker.evaluate(() => {
      globalThis.prefix = 'Edited '
      globalThis.rows = [2, 3, 4]
    })
    await send({ type: 'refresh' })
    const changed = await wait(
      (s) => s.tabs.filter((t) => t.title.includes('Edited')).length === 3,
      'title refresh',
    )
    assert.equal(changed.groups[0].collapsed, true)
    assert.equal(changed.groups[0].id, binding.groupId)
    assert.equal(
      changed.tabs.some((t) => t.id === binding.tabs[1]),
      false,
    )
    assert.equal(
      changed.tabs.filter((t) => t.groupId === binding.groupId)[0].id,
      changed.bindings[id].tabs[4],
    )
    for (const mode of ['offline', 'incomplete']) {
      await worker.evaluate((mode) => {
        globalThis.mode = mode
        globalThis.rows = []
      }, mode)
      const out = await send({ type: 'refresh' })
      assert.ok(out.folders[0].error)
      assert.deepEqual((await snapshot()).bindings, changed.bindings)
    }
    await worker.evaluate((tab) => {
      globalThis.mode = 'ok'
      globalThis.rows = [2, 3, 4]
      return chrome.tabs.update(tab, { active: true })
    }, binding.tabs[2])
    await wait((s) => s.tabs.some((t) => t.title === 'Mock PR'), 'activation')
    const pr = context.pages().find((p) => p.url().endsWith('/pull/2'))
    await pr.locator('textarea').fill('pending review')
    await worker.evaluate(() => {
      globalThis.rows = [3, 4]
    })
    await send({ type: 'refresh' })
    assert.equal((await snapshot()).tabs.find((t) => t.id === binding.tabs[2]).groupId, -1)
    assert.equal(await pr.locator('textarea').inputValue(), 'pending review')
    await page.bringToFront()
    await worker.evaluate((tab) => chrome.tabs.remove(tab), binding.tabs[3])
    await wait((s) => s.folders[0].hidden.includes('3'), 'manual close')
    await send({ type: 'refresh' })
    assert.equal((await snapshot()).bindings[id].tabs[3], undefined)
    await send({ type: 'restore', id })
    const restored = (await snapshot()).bindings[id].tabs[3]
    await worker.evaluate((tab) => chrome.tabs.ungroup(tab), restored)
    await wait((s) => s.folders[0].hidden.includes('3'), 'manual move')
    // An unrelated group containing a moved placeholder must not be taken over on reconnect.
    const ordinary = await worker.evaluate(async (tab) => {
      const group = await chrome.tabs.group({ tabIds: tab })
      await chrome.tabGroups.update(group, { title: 'My own group' })
      await chrome.storage.session.clear()
      return group
    }, restored)
    await send({ type: 'detect' })
    assert.equal((await snapshot()).bindings[id].groupId, binding.groupId)
    assert.equal((await snapshot()).tabs.find((t) => t.id === restored).groupId, ordinary)
    await worker.evaluate((tab) => chrome.tabs.remove(tab), restored)
    await worker.evaluate(() => {
      globalThis.rows = []
    })
    await send({ type: 'refresh' })
    const empty = await wait((s) => s.tabs.some((t) => t.title === '暂无匹配的 PR'), 'empty group')
    assert.equal(empty.groups[0].id, binding.groupId)
    assert.equal(empty.tabs.filter((t) => t.groupId === binding.groupId).length, 1)
    assert.deepEqual(empty.folders[0].hidden, [])
    await worker.evaluate(() => {
      globalThis.rows = [3, 4]
    })
    await send({ type: 'refresh' })
    await send({
      type: 'save',
      id,
      config: { ...config, name: 'My PRs', color: 'green', sort: 'created' },
    })
    const edited = await snapshot()
    assert.equal(edited.groups[0].id, binding.groupId)
    assert.equal(edited.groups[0].title, 'My PRs (2)')
    assert.equal(edited.groups[0].color, 'green')
    assert.deepEqual(
      edited.tabs.filter((tab) => tab.groupId === binding.groupId).map((t) => t.id),
      [edited.bindings[id].tabs[3], edited.bindings[id].tabs[4]],
    )
    const win = await worker.evaluate(() => chrome.windows.create({ focused: true }))
    await send({
      type: 'save',
      config: { ...config, name: 'Review', color: 'orange', include: ['user-review-requested'] },
    })
    const two = await snapshot()
    assert.equal(two.groups.length, 2)
    assert.equal(two.groups.find((g) => g.title === 'Review (2)').windowId, win.id)
    assert.notEqual(two.groups[0].windowId, two.groups[1].windowId)
    const second = two.folders[1].id
    await worker.evaluate(() => {
      globalThis.queries = []
    })
    await send({ type: 'refresh' })
    assert.equal(await worker.evaluate(() => queries.length), 2)
    await page.bringToFront()
    await shot('folders')
    await send({ type: 'pause', id })
    await worker.evaluate(() => {
      globalThis.rows = [4]
    })
    await send({ type: 'refresh' })
    assert.equal((await snapshot()).folders[0].items.length, 2)
    await send({ type: 'resume', id })
    const one = await snapshot()
    assert.equal(one.folders[0].items.length, 1)
    assert.equal(one.tabs.filter((t) => t.groupId === one.bindings[id].groupId).length, 1)
    await worker.evaluate(
      (tabs) => chrome.tabs.remove(tabs),
      Object.values((await snapshot()).bindings[second].tabs),
    )
    await wait((s) => !s.folders[1].config.enabled, 'manual group close')
    await send({ type: 'delete', id: second })
    await worker.evaluate(() => {
      globalThis.mode = 'limited'
    })
    await assert.rejects(send({ type: 'choices', kind: 'orgs', term: '', orgs: [] }), /限流/)
    assert.ok((await send({ type: 'read' })).retryAt > Date.now())
    await worker.evaluate(async () => {
      globalThis.mode = 'ok'
      await chrome.storage.session.remove('retryAt')
      globalThis.account = 'alice'
    })
    const switched = await send({ type: 'detect' })
    assert.equal(switched.login, 'alice')
    assert.deepEqual(switched.folders, [])
    assert.equal((await snapshot()).groups.length, 0)
    assert.equal(await pr.locator('textarea').inputValue(), 'pending review')
    await worker.evaluate(() => {
      globalThis.account = 'octocat'
    })
    const restoredAccount = await send({ type: 'detect' })
    assert.equal(restoredAccount.folders[0].id, id)
    assert.equal((await snapshot()).groups.length, 1)
    await worker.evaluate(() => {
      globalThis.mode = 'expired'
    })
    const expired = await send({ type: 'refresh' })
    assert.equal(expired.connected, false)
    assert.equal((await snapshot()).groups.length, 1)
    await context.close()

    app = await launch(profile, true)
    const cold = await app.send({ type: 'detect' })
    assert.equal(cold.connected, true)
    assert.equal(cold.folders[0].id, id)
    await app.send({ type: 'refresh' })
    const reboot = await app.wait(
      (s) => s.groups.length === 1 && s.tabs.filter((t) => t.title.includes('Change')).length === 3,
      'restart',
    )
    await app.worker.evaluate(
      (tab) => chrome.tabs.update(tab, { active: true }),
      reboot.bindings[id].tabs[1],
    )
    await app.wait((s) => s.tabs.some((t) => t.title === 'Mock PR'), 'activate after restart')
    await app.send({ type: 'delete', id })
    const last = await app.snapshot()
    assert.equal(last.groups.length, 0)
    assert.ok(last.tabs.some((t) => t.title === 'Mock PR' && t.groupId === -1))
    assert.ok(!last.tabs.some((t) => t.url?.includes('/pr.html')))
  },
)
