import test from 'node:test'
import assert from 'node:assert/strict'
import * as web from '../lib/github.ts'
import { commitItems, defaults, visible, validate } from '../lib/model.ts'

function row(n, repo = 'Org/One', draft = false) {
  const [owner_login, name] = repo.split('/')
  return {
    id: String(7000 + n),
    repo: { repository: { owner_login, name } },
    number: n,
    state: draft ? 'draft' : 'open',
    hl_title: 'Fix &amp; <em>test</em> ' + n,
    created: new Date(100000 - n * 1000).toISOString(),
    reviewable_state: draft ? 'draft' : 'ready',
  }
}
function html(login, body = '') {
  return (
    '<html><head><meta name="user-login" content="' +
    login +
    '"></head><body>' +
    body +
    '</body></html>'
  )
}
function search(items, extra = {}, login = 'me') {
  const route = {
    type: 'pullrequests',
    logged_in: !!login,
    page: 1,
    page_count: items.length ? 1 : 0,
    result_count: items.length,
    errors: [],
    protected_org_logins: [],
    results: items,
    warn_limited_results: false,
    ...extra,
  }
  return html(
    login,
    '<script type="application/json" data-target="react-app.embeddedData">' +
      JSON.stringify({ payload: { blackbirdSearchRoute: route } }) +
      '</script>',
  )
}
test('detects the web account, distinguishes signed out from a broken page', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(html('alice')))
  assert.equal(await web.authenticate(), 'alice')
  const [url, init] = mock.mock.calls[0].arguments
  assert.equal(new URL(url).origin, 'https://github.com')
  assert.equal(init.credentials, 'include')
  assert.equal(new Headers(init.headers).has('authorization'), false)
  mock.mock.mockImplementation(async () => new Response(html('')))
  assert.equal(await web.authenticate(), undefined)
  mock.mock.mockImplementation(async () => new Response('<body>Challenge</body>'))
  await assert.rejects(web.authenticate(), (e) => !e.unauthorized)
})
test('OR of selected roles with intersecting scopes, decoded titles and shared searches', async (t) => {
  const queries = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const q = new URL(url).searchParams.get('q')
    queries.push(q)
    return new Response(
      search(
        q.includes('author:me')
          ? [row(2, 'org/two'), row(1), row(3, 'other/test')]
          : [row(1), row(4, 'org/One', true), row(5, 'org/three')],
      ),
    )
  })
  const source = web.github('me')
  const config = {
    ...defaults(),
    orgs: ['org'],
    repos: ['org/one', 'ORG/two', 'other/test'],
    drafts: false,
  }
  const results = await source.search(config)
  assert.deepEqual(
    results.map((i) => i.number),
    [2, 1],
  )
  assert.equal(results[0].title, 'Fix & test 2')
  assert.equal(results[0].url, 'https://github.com/org/two/pull/2')
  assert.deepEqual(
    (await source.search({ ...config, sort: 'created' })).map((i) => i.number),
    [1, 2],
  )
  assert.deepEqual(
    (await source.search({ ...config, sort: 'repo' })).map((i) => i.number),
    [1, 2],
  )
  assert.equal(queries.length, 2)
  assert.match(queries[1], /user-review-requested:me/)
  assert.match(queries[0], /draft:false archived:false/)
})
test('a valid empty page is distinct from malformed, partial, SSO-limited and mixed-account results', async (t) => {
  const config = { ...defaults(), include: ['author'] }
  const mock = t.mock.method(globalThis, 'fetch', async (url) => {
    const page = Number(new URL(url).searchParams.get('p'))
    return new Response(
      search(page === 1 ? [row(1)] : [row(2)], { page, page_count: 2, result_count: 2 }),
    )
  })
  assert.equal((await web.github('me').search(config)).length, 2)
  mock.mock.mockImplementation(async () => new Response(search([])))
  assert.deepEqual(await web.github('me').search(config), [])
  for (const input of [
    html('me'),
    search([], { logged_in: false }),
    search([], { errors: ['error'] }),
    search([], { warn_limited_results: true }),
    search([], { protected_org_logins: ['enterprise'] }),
    search([], { result_count: 1 }),
    search([row(1)], { page_count: 2, result_count: 2 }),
    search([], { result_count: 1001 }),
    search([row(1, '../bad')]),
    search([], {}, 'alice'),
    search([], {}, ''),
  ]) {
    mock.mock.mockImplementation(async () => new Response(input))
    await assert.rejects(web.github('me').search(config))
  }
})
test('rate limits do not turn into empty results', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 429, headers: { 'retry-after': '75' } }),
  )
  const now = Date.now()
  await assert.rejects(web.github('me').search(defaults()), (e) => e.retryAt >= now + 75000)
})
test('scope choices come from the current account and validated search results', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname } = new URL(url)
    if (pathname === '/settings/organizations')
      return new Response(html('me', '<a href="/organizations/acme/settings/profile">acme</a>'))
    if (pathname === '/settings/repositories')
      return new Response(html('me', '<main><a href="/acme/app">app</a></main>'))
    return new Response(search([row(1, 'acme/docs')], { type: 'repositories' }))
  })
  assert.ok((await web.choices('me', 'orgs', '', [])).includes('acme'))
  assert.ok((await web.choices('me', 'repos', '', [])).includes('acme/app'))
  assert.ok((await web.choices('me', 'repos', 'doc', ['acme'])).includes('acme/docs'))
})
test('legacy PR keys and hide records survive a switch from issue IDs to web IDs', () => {
  const folder = {
    items: [{ id: '42', url: 'https://github.com/Org/name/pull/2' }],
    hidden: ['42'],
  }
  const fresh = { id: '8888', url: 'https://github.com/org/name/pull/2' }
  commitItems(folder, [fresh])
  assert.equal(folder.items[0].id, '42')
  assert.equal(visible(folder).length, 0)
  assert.equal(fresh.id, '8888')
  commitItems(folder, [])
  commitItems(folder, [fresh])
  assert.equal(visible(folder).length, 1)
  assert.throws(() => validate({ ...defaults(), include: [] }))
  assert.throws(() => validate({ ...defaults(), repos: ['org/foo is:closed'] }))
})
test('bad repository metadata cannot create a PR for an undefined owner', async (t) => {
  const invalid = row(1)
  delete invalid.repo.repository.owner_login
  t.mock.method(globalThis, 'fetch', async () => new Response(search([invalid])))
  await assert.rejects(web.github('me').search(defaults()))
})
test('a web PR ID equal to another legacy issue ID does not share a hidden tab', () => {
  const folder = {
    items: [{ id: '12', url: 'https://github.com/demo/old/pull/10' }],
    hidden: ['12'],
  }
  commitItems(folder, [
    { id: '12', url: 'https://github.com/demo/new/pull/1' },
    { id: '34', url: 'https://github.com/demo/old/pull/10' },
  ])
  assert.deepEqual(
    visible(folder).map((i) => i.url),
    ['https://github.com/demo/new/pull/1'],
  )
  assert.equal(new Set(folder.items.map((i) => i.id)).size, 2)
})
test('only repository and organization suggestions are extracted from settings', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        html(
          'me',
          '<a href="/orgs/design/people">Design</a><a data-hovercard-type="organization" href="/lab">Lab</a><a href="/settings/profile">Settings</a><a href="/demo/web">Web</a>',
        ),
      ),
  )
  assert.deepEqual(await web.choices('me', 'orgs', '', []), ['design', 'lab'])
  assert.deepEqual(await web.choices('me', 'repos', '', []), ['demo/web'])
})
