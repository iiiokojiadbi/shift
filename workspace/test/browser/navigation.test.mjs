import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { test, workspace } from './fixture.mjs'

test('the sidebar opens projects and leaves browser shortcuts alone', async () => {
  const { page, url } = await workspace()
  await page.goto(url)
  const header = page.locator('header')
  const language = header.getByRole('button', { pressed: true })
  await language.waitFor()
  assert.equal(await language.textContent(), 'RU')
  const projects = page.locator('#sidebar #projects button')
  await projects.waitFor()
  assert.equal(await projects.textContent(), 'Проекты')
  assert.equal(await page.getByRole('searchbox').count(), 0)
  assert.equal(await header.locator('#projects').count(), 0)
  await header.getByRole('button', { name: 'Свернуть меню' }).click()
  for (const modifier of ['ctrlKey', 'metaKey']) {
    const handled = await page.evaluate(
      key => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', [key]: true, cancelable: true })),
      modifier,
    )
    assert.ok(handled)
    assert.ok(await projects.isVisible())
    assert.equal(await header.locator('#collapse button').getAttribute('aria-expanded'), 'false')
  }
  await header.getByRole('button', { name: 'English' }).click()
  assert.equal(await projects.textContent(), 'Projects')
  assert.equal(await language.textContent(), 'EN')
  await page.setViewportSize({ width: 320, height: 640 })
  assert.ok(await projects.isHidden())
  assert.ok(await header.evaluate(node => node.scrollWidth <= node.clientWidth))
  await header.locator('#collapse button').click()
  await projects.click()
  await page.locator('.entry.project').waitFor()
  assert.ok(await page.locator('#sidebar').isHidden())
  assert.ok(await header.locator('#collapse').isHidden())
  assert.ok(await language.evaluate(node => node.getBoundingClientRect().top < 30))
  await header.locator('#open-projects button').click()
  await page.locator('.board').waitFor()
  assert.equal(await language.textContent(), 'EN')
  await header.getByRole('button', { name: 'Русский' }).press('Enter')
  assert.equal(await projects.textContent(), 'Проекты')
  assert.equal(await language.textContent(), 'RU')
  assert.ok(await language.evaluate(node => node === document.activeElement))
})

test('the sidebar toggle stays reachable while scrolling documents and ideas', async () => {
  const { page, cwd, url, run } = await workspace()
  await writeFixture(join(cwd, 'guide.md'), '# Guide\n\n' + 'Paragraph\n\n'.repeat(60))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  const db = join(cwd, '.shift/history.db')
  const { revision } = (await archiveCall(db, { action: 'shadow-inspect', file: 'guide.md', prepare: true })).prepared
  await archiveCall(db, { action: 'shadow-write', file: 'guide.md', revision, section: 'Introduction', lines: '1', text: 'Note' })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: 'guide.md', exact: true }).click()
  const notes = page.locator('[data-annotated] [aria-expanded]')
  await notes.waitFor()
  const toggle = page.locator('#collapse button')
  // A locator click would scroll an offscreen button back into view.
  const reachable = async control => {
    const box = await control.boundingBox()
    const { width, height } = page.viewportSize()
    assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height)
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    assert.ok(await control.evaluate((node, p) => node.contains(document.elementFromPoint(p.x, p.y)), point))
    return { ...point, width: box.width, height: box.height }
  }
  for (const width of [1280, 801, 800, 320]) {
    await page.setViewportSize({ width, height: 640 })
    // The media query change reaches the menu on the next rendering update.
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame)
      scrollTo(0, 600)
    })
    for (const expanded of [width > 800, width <= 800]) {
      assert.equal(await toggle.getAttribute('aria-expanded'), String(expanded))
      if (width > 800 || !expanded) await reachable(notes)
      const button = await reachable(toggle)
      if (width <= 800) {
        assert.ok(button.width >= 44 && button.height >= 44)
        assert.equal(await toggle.getAttribute('data-icon'), expanded ? 'close' : 'menu')
      }
      await page.mouse.click(button.x, button.y)
      assert.equal(await toggle.getAttribute('aria-expanded'), String(!expanded))
      assert.ok(await page.evaluate(() => scrollY > 300))
    }
  }

  // With a second project open the tabs wrap onto another line on phones.
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(other, '.shift/board'), '# Other')
  run('idea', 'create', 'Group', '--project', other, ...Array.from({ length: 40 }, (_, i) => ['--point', 'Point ' + i]).flat())
  await page.goto(run('web', '--project', other, '--no-open').url)
  await page.locator('#open-projects button').waitFor()
  await page.locator('[data-column=ideas] button[title="Идеи"]').click()
  await page.locator('[data-idea]').waitFor()
  await page.evaluate(() => scrollTo(0, 600))
  assert.ok(await page.evaluate(() => scrollY > 300))
  await reachable(toggle)
  await reachable(page.locator('[name=ideaSearch]'))
})

test('collapsed navigation previews the nearest group over the board without moving it', async () => {
  const { page, url, cwd } = await workspace()
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, 'docs/guide.md'), '# Guide')
  await writeFixture(join(cwd, '.shift/map'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
  await page.goto(url)
  const toggle = page.locator('#collapse button')
  const rail = page.locator('#sidebar')
  const list = page.locator('[data-page=list]')
  await list.waitFor()
  const full = await rail.boundingBox()
  await toggle.click()
  const compact = await rail.boundingBox()
  const shortcut = await page.locator('#projects button').boundingBox()
  assert.ok(shortcut.x + shortcut.width < (await toggle.boundingBox()).x)
  const board = await page.locator('.board').boundingBox()
  assert.ok(compact.width < full.width)
  const reveal = async row => {
    await row.scrollIntoViewIfNeeded()
    const icon = row.locator('svg').first()
    const before = await icon.boundingBox()
    assert.ok((await row.boundingBox()).width < compact.width)
    await icon.hover()
    const open = await row.boundingBox()
    assert.ok(open.x + open.width > board.x)
    await page.mouse.move(open.x + open.width - 8, open.y + open.height / 2, { steps: 6 })
    assert.deepEqual(await row.boundingBox(), open)
    assert.deepEqual(await icon.boundingBox(), before)
    assert.deepEqual(await page.locator('.board').boundingBox(), board)
    assert.deepEqual(await rail.boundingBox(), compact)
  }
  await reveal(page.locator('#projects button'))
  const folder = page.locator('#nav .folder')
  const file = page.locator('#nav .folder + .nav-items button')
  const map = page.locator('[data-page=map]')
  const shift = page.locator('.tree-head', { hasText: 'SHIFT' })
  await reveal(shift)
  assert.equal((await map.boundingBox()).width, (await shift.boundingBox()).width)
  await page.mouse.move(500, 20)
  await reveal(folder)
  assert.ok(await file.isVisible())
  const corners = await folder.evaluate(el =>
    [el, el.parentElement, el.nextElementSibling].map(node => getComputedStyle(node).borderRadius),
  )
  assert.notEqual(corners[0], '0px')
  assert.deepEqual(corners, [corners[0], corners[0], corners[0]])
  const siblings = page.locator('.tree-head').last()
  const nextIcon = await siblings.locator('svg').first().boundingBox()
  assert.ok((await file.boundingBox()).x > nextIcon.x + nextIcon.width)
  assert.ok((await map.boundingBox()).width < compact.width)
  assert.ok((await shift.boundingBox()).width < compact.width)
  await file.hover()
  await page.mouse.move(500, 20)
  assert.ok(await file.isHidden())
  await reveal(folder)
  await page.mouse.down()
  await page.mouse.up()
  await file.waitFor()
  await page.mouse.move(500, 20)
  await reveal(file)
  await reveal(list)
  const archive = page.locator('[data-page=archive]')
  for (const member of [archive, page.locator('#nav h3'), page.locator('[data-page=cases]')]) {
    assert.equal((await member.boundingBox()).width, (await list.boundingBox()).width)
  }
  await page.mouse.down()
  await page.mouse.up()
  await page.locator('[data-page=list][aria-current=true]').waitFor()
  await page.mouse.move(500, 20)
  assert.ok((await list.boundingBox()).width < compact.width)
  await list.focus()
  await page.keyboard.press('Tab')
  assert.ok(await archive.evaluate(node => node === document.activeElement))
  assert.ok((await archive.boundingBox()).width > compact.width)
  await page.keyboard.press('Tab')
  const ideas = page.locator('[data-page=ideas]')
  assert.ok(await ideas.evaluate(node => node === document.activeElement && !node.closest('.nav-group')))
  assert.ok((await ideas.boundingBox()).width > compact.width)
  assert.ok((await archive.boundingBox()).width < compact.width)
  await toggle.click()
  assert.deepEqual(await rail.boundingBox(), full)
})

test('a folded section can preview a folder and open a file without changing the layout', async () => {
  const { page, url, cwd } = await workspace()
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, 'README.md'), '# Intro')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version=4\n[docs]\nsources=["README.md","docs"]')
  await writeFixture(join(cwd, 'docs/guide.md'), '## Example\n\nOpened from the folder')
  await writeFixture(
    join(cwd, '.shift/map'),
    '# Map\n<!-- shift:docs — generated -->\n- `README.md` — Intro\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n',
  )
  await page.goto(url)
  const docs = page.locator('.tree-head', { hasText: 'Документация' })
  const intro = page.locator('#nav button[title="README.md"]')
  const folder = page.locator('#nav .folder')
  const file = page.locator('#nav .folder + .nav-items button')
  await docs.click()
  await page.locator('#collapse button').click()
  await page.locator('[data-page=journal]').focus()
  for (const row of [
    page.locator('[data-page=backup]'),
    page.locator('.tree-head').first(),
    page.locator('[data-page=instructions]'),
    page.locator('[data-page=map]'),
    page.locator('[data-record="board"]'),
    docs,
    intro,
    folder,
    file,
  ]) {
    await page.keyboard.press('Tab')
    assert.ok(await row.evaluate(node => node === document.activeElement))
  }
  await page.keyboard.press('Escape')
  assert.ok(await docs.evaluate(node => node === document.activeElement))
  assert.ok(await folder.isHidden())
  await docs.hover()
  const trigger = await folder.boundingBox()
  await folder.hover()
  assert.deepEqual(await folder.boundingBox(), trigger)
  assert.ok(await intro.isHidden())
  await file.click()
  await page.getByText('Opened from the folder').waitFor()
  assert.equal(await file.getAttribute('aria-current'), 'true')
  assert.equal(await page.locator('#nav [aria-current=true]').count(), 1)
  await page.locator('#collapse button').click()
  assert.ok(await folder.isHidden())
  await docs.click()
  assert.ok(await folder.isVisible())
  assert.ok(await file.isHidden())
  const accent = await folder.evaluate(el => getComputedStyle(el).color)
  await folder.click()
  assert.ok(await file.isVisible())
  assert.equal(await file.getAttribute('aria-current'), 'true')
  assert.equal(await file.evaluate(el => getComputedStyle(el).color), accent)
  assert.notEqual(await folder.evaluate(el => getComputedStyle(el).color), accent)
})

test('the catalog replaces project navigation and preserves the compact menu on return', async () => {
  const { page, url } = await workspace()
  await page.goto(url)
  const toggle = page.locator('#collapse button')
  await toggle.click()
  await page.locator('#projects button').click()
  await page.locator('.entry.project').waitFor()
  assert.ok(await page.locator('#sidebar').isHidden())
  assert.ok(await toggle.isHidden())
  assert.equal((await page.locator('header').boundingBox()).x, 0)
  await page.locator('#open-projects button').click()
  await page.locator('.board').waitFor()
  assert.ok(await page.locator('#sidebar').isVisible())
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
})

test('the chosen theme paints before settings load and follows the user between a project and the catalog', async () => {
  const { page, url } = await workspace()
  const toggle = page.locator('#theme button').last()
  const theme = () => page.locator('html').getAttribute('data-theme')
  const reload = async expected => {
    // Inspect the first frame before the application receives any settings.
    const gate = Promise.withResolvers()
    await page.route(
      '**/api/projects',
      async route => {
        await gate.promise
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await page.reload()
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), expected)
    } finally {
      gate.resolve()
    }
    await toggle.waitFor()
    assert.equal(await theme(), expected)
  }
  await page.goto(url)
  await toggle.click()
  assert.equal(await theme(), 'dark')
  await reload('dark')
  assert.equal(await toggle.getAttribute('aria-label'), 'Светлая тема')
  await page.locator('#projects button').click()
  await page.locator('.entry.project').waitFor()
  assert.equal(await theme(), 'dark')
  await reload('dark')
  await toggle.click()
  await page.locator('.entry.project').click()
  await page.locator('.board').waitFor()
  assert.equal(await theme(), 'light')
  await reload('light')
})

test('configured themes stay defaults and a previous project choice carries over to the catalog', async () => {
  const { page, url, cwd } = await workspace()
  const file = join(cwd, '.shift/workspace.toml')
  await writeFixture(file, 'schema_version=1\n[ui]\ntheme="dark"')
  await page.goto(url)
  const theme = () => page.locator('html').getAttribute('data-theme')
  const toggle = page.locator('#theme button').last()
  await toggle.waitFor()
  assert.equal(await theme(), 'dark')
  await writeFixture(file, 'schema_version=1\n[ui]\ntheme="light"')
  await page.reload()
  await toggle.waitFor()
  assert.equal(await theme(), 'light')
  await page.evaluate(() => localStorage.setItem('theme:' + new URLSearchParams(location.search).get('project'), 'dark'))
  await page.reload()
  await toggle.waitFor()
  assert.equal(await theme(), 'dark')
  await page.locator('#projects button').click()
  await page.locator('.entry.project').waitFor()
  assert.equal(await theme(), 'dark')
})

test('reload shows the saved project language on the first visible frame and keeps the catalog independent', async () => {
  const { page, cwd, url } = await workspace()
  await writeFixture(join(cwd, '.shift/workspace.toml'), 'schema_version=1\n[ui]\nlanguage="en"')
  await page.addInitScript(() => {
    const seen = new Set()
    window.initialFrames = seen
    function sample() {
      const label = selector => {
        const node = document.querySelector(selector)
        return node?.checkVisibility() ? node.textContent : ''
      }
      const title = label('#project-name')
      const language = label('#language [aria-pressed=true]')
      if (title || language) seen.add(`${title}/${language}`)
      if (!document.querySelector('.board, .entry.project')) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  await page.route('**/api/**', async route => {
    await delay(80)
    await route.continue()
  })
  const language = page.locator('#language [aria-pressed=true]')
  const check = async expected => {
    await page.locator('.board').waitFor()
    assert.equal(await language.textContent(), expected)
    const name = await page.locator('#project-name').textContent()
    await page.waitForFunction(() => window.initialFrames.size > 0)
    assert.deepEqual(await page.evaluate(() => [...window.initialFrames]), [`${name}/${expected}`])
  }
  await page.goto(url)
  await check('EN')
  await page.locator('button[lang=ru]').click()
  await page.reload()
  await check('RU')
  await page.locator('#projects button').click()
  await page.locator('.entry.project').waitFor()
  assert.equal(await language.textContent(), 'EN')
  await page.reload()
  await page.locator('.entry.project').click()
  await page.locator('.board').waitFor()
  assert.equal(await language.textContent(), 'RU')
})

test('translations and case views keep shared controls mounted and never clear the pending view', async () => {
  const { page, run, url } = await workspace()
  const first = run('case', 'create', 'Active')
  await page.goto(url)
  await page.locator('.card').first().waitFor()
  const requests = []
  page.on('request', req => {
    if (req.url().includes('/api/')) requests.push(req.url())
  })
  const controls = await page.evaluateHandle(() => [
    ...document.querySelectorAll('header button, #projects button, [data-page], .filters, .filters button'),
  ])
  const card = await page.locator('.card').elementHandle()
  await page.locator('button[lang=en]').click()
  await page.getByRole('button', { name: 'New case' }).waitFor()
  assert.equal(await page.locator('[data-status="To Do"] h3').textContent(), 'To Do1')
  assert.equal(await page.locator('[data-page=cases]').textContent(), 'Board')
  assert.equal(await page.locator('.filters [data-slot=select-trigger]').first().textContent(), 'All criteria')
  assert.deepEqual(requests, [])
  assert.ok(await card.evaluate(node => node.isConnected))
  const disconnected = (archive = false) =>
    controls.evaluate(
      (nodes, inArchive) =>
        nodes.filter(node => !node.isConnected && !(inArchive && node.matches('.new-case'))).map(node => node.outerHTML.slice(0, 100)),
      archive,
    )
  assert.deepEqual(await disconnected(), [])
  const go = async (key, current) => {
    let release
    const hold = new Promise(resolve => {
      release = resolve
    })
    const ready = page.waitForRequest('**/cases?view=board*')
    await page.route(
      '**/cases?view=board*',
      async route => {
        await hold
        await route.continue()
      },
      { times: 1 },
    )
    await page.locator(`[data-page=${key}]`).click()
    await ready
    try {
      assert.ok(await current.isVisible())
    } finally {
      release()
    }
  }
  await go('list', card)
  await page.locator('#content .entry').waitFor()
  assert.deepEqual(await disconnected(), [])
  await go('archive', page.getByText(first.title, { exact: true }))
  await page.locator('#content .empty').waitFor()
  assert.deepEqual(await disconnected(true), [])
  await page.locator('[data-page=cases]').click()
  await page.locator('.board').waitFor()
  assert.equal(await page.locator('#content > .heading').count(), 0)
})

test('a superseded section cannot replace the current view or report a stale error', async () => {
  const { page, url } = await workspace()
  await page.goto(url)
  await page.locator('.board').waitFor()
  for (const status of [200, 400]) {
    let release
    const hold = new Promise(resolve => {
      release = resolve
    })
    const ready = page.waitForRequest('**/history')
    await page.route(
      '**/history',
      async route => {
        await hold
        await route.fulfill({ status, json: status === 200 ? [] : { error: 'Old request' } })
      },
      { times: 1 },
    )
    const history = page.locator('[data-page=history]')
    await history.click()
    await ready
    try {
      await page.locator('[data-page=list]').click()
      await page.locator('[data-page=list][aria-current=true]').waitFor()
    } finally {
      release()
    }
    await page.waitForFunction(() => !document.querySelector('[data-page=history]').disabled)
    assert.equal(await page.locator('#error').textContent(), '')
    assert.ok(await page.locator('.filters').isVisible())
    await page.locator('[data-page=cases]').click()
    await page.locator('.board').waitFor()
  }
})

test('language keeps the current document mounted without fetching it again', async () => {
  const { page, url, cwd } = await workspace()
  await writeFixture(join(cwd, '.shift/decisions'), '## Rules\n\nA decision')
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  assert.equal(await page.getByRole('button', { name: 'Исходник', exact: true }).count(), 0)
  const source = await page.locator('#content article').elementHandle()
  await page.route('**/decisions', route => route.abort())
  await page.locator('button[lang=en]').click()
  await page.locator('button[lang=en][aria-pressed=true]').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Edit', exact: true }).count(), 0)
  assert.ok(await source.isVisible())
  assert.equal(await page.locator('#content > .heading').count(), 0)
})

test('the current project stays visible until the next project is ready', async () => {
  const { page, url, run, cwd } = await workspace()
  run('case', 'create', 'First project case')
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(other, '.shift/board'), '# Other')
  await writeFixture(
    join(other, '.shift/workspace.toml'),
    'schema_version=1\n[ui]\nlanguage="en"\n[board]\nstatuses=["todo","in_progress","hold","done"]',
  )
  const second = run('web', '--project', other, '--no-open')
  run('case', 'create', 'Second project case', '--project', other)
  await page.goto(url)
  await page.locator('.card').waitFor()
  await page.locator('#projects button').click()
  await page.locator('.entry.project').filter({ hasText: 'other' }).click()
  await page.locator('[data-canvas]').waitFor()
  await page.locator('#project-name button').click()
  await page.locator('#project-menu [data-destination=cases]').click()
  await page.getByText('Second project case', { exact: true }).waitFor()
  assert.equal(await page.locator('.column').first().getAttribute('data-status'), 'To Do')
  assert.equal(await page.locator('#projects button').textContent(), 'Projects')
  const mounted = await page.evaluateHandle(() => [
    ...document.querySelectorAll('#theme button, #projects button, #language button, .filters, .filters button, [data-page=cases]'),
  ])
  let resume
  const hold = new Promise(resolve => {
    resume = resolve
  })
  const ready = page.waitForRequest('**/cases?view=board')
  await page.route('**/cases?view=board', async route => {
    await hold
    await route.continue()
  })
  await page.locator('#open-projects button').click()
  await ready
  try {
    assert.equal(page.url(), second.url)
    assert.equal(await page.locator('#project-name').textContent(), 'other')
    assert.ok(await page.getByText('Second project case', { exact: true }).isVisible())
  } finally {
    resume()
  }
  await page.getByText('First project case', { exact: true }).waitFor()
  assert.equal(page.url(), url)
  assert.ok(await mounted.evaluate(nodes => nodes.every(node => node.isConnected)))
  assert.equal(await page.locator('.column').first().getAttribute('data-status'), 'Hold')
  assert.equal(await page.locator('#projects button').textContent(), 'Проекты')
  assert.equal(await page.locator('[data-page=cases]').textContent(), 'Доска')
  assert.equal(await page.getByText('Second project case', { exact: true }).count(), 0)
})

test('only a server without settings routes falls back to defaults after an upgrade', async () => {
  const { page, url, run } = await workspace()
  const row = run('case', 'create', 'Existing board')
  const missing = route => route.fulfill({ status: 404, json: { error: 'Unknown project' } })
  await page.route('**/settings', missing)
  await page.goto(url)
  await page.getByText(row.title).waitFor()
  assert.match(await page.locator('#notice').textContent(), /sft web/)
  await page.goto(new URL(url).origin)
  await page.locator('.entry.project').waitFor()
  assert.match(await page.locator('#notice').textContent(), /sft web/)
  await page.unroute('**/settings', missing)
  await page.route('**/settings', route => route.fulfill({ status: 400, json: { error: 'Invalid workspace.toml' } }))
  await page.goto(url)
  await page.getByText('Invalid workspace.toml').waitFor()
  assert.equal(await page.locator('.board').count(), 0)
})
