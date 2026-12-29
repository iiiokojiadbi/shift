import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { freshWorkspace, test, workspace } from './fixture.mjs'

async function paperFrame(page) {
  return page.evaluate(() => {
    const style = selector => getComputedStyle(document.querySelector(selector))
    return {
      paper: style('#shell').backgroundColor,
      grid: style('#shell').backgroundImage,
      header: style('header').borderBottomWidth,
      project: style('#project-name').boxShadow,
      reports: style('#report-tools').boxShadow,
      theme: style('#theme').backgroundColor,
    }
  })
}

async function assertMarker(label) {
  const marker = await label.evaluate(node => {
    const style = getComputedStyle(node, '::after')
    return [style.backgroundColor, style.clipPath]
  })
  assert.notEqual(marker[0], 'rgba(0, 0, 0, 0)')
  assert.match(marker[1], /^polygon/)
}

test('the project switcher works from the keyboard without taking browser shortcuts', async () => {
  const { page, url } = await workspace()
  await page.goto(url)
  const header = page.locator('header')
  const language = header.getByRole('button', { pressed: true })
  const projects = header.locator('#project-name button')
  assert.equal(await language.textContent(), 'RU')
  assert.equal(await projects.getAttribute('title'), 'Проекты')
  for (const modifier of ['ctrlKey', 'metaKey']) {
    assert.ok(
      await page.evaluate(
        key => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', [key]: true, cancelable: true })),
        modifier,
      ),
    )
  }
  await header.getByRole('button', { name: 'English' }).click()
  assert.equal(await projects.getAttribute('title'), 'Projects')
  await page.setViewportSize({ width: 320, height: 640 })
  assert.ok(await header.evaluate(node => node.scrollWidth <= node.clientWidth))
  await projects.press('Enter')
  await page.getByRole('option').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('option').waitFor({ state: 'hidden' })
  assert.ok(await projects.evaluate(node => node === document.activeElement))
  assert.equal(await page.locator('#project-menu, #nav, #sidebar, #collapse').count(), 0)
  assert.equal(await page.locator('#open-projects, .entry.project').count(), 0)
  await page.locator('.board').waitFor()
  assert.equal(await language.textContent(), 'EN')
  await header.getByRole('button', { name: 'Русский' }).press('Enter')
  assert.equal(await projects.getAttribute('title'), 'Проекты')
  assert.ok(await language.evaluate(node => node === document.activeElement))
})

test('the canvas reaches all six full views and only shows modes for the current material', async () => {
  const { page, url } = await freshWorkspace()
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(url)
  const canvas = page.locator('[data-mode=overview]')
  await canvas.waitFor()
  const frame = await paperFrame(page)
  const actions = page.locator('#view-actions')
  const back = page.locator('#back-to-canvas')
  for (const [key, modes] of [
    ['cases', ['cases', 'list', 'archive']],
    ['history', ['history', 'contexts', 'backup']],
    ['decisions', ['decisions', 'temporary', 'builtins', 'instructions']],
    ['map', ['map', 'board']],
    ['code', []],
    ['ideas', []],
  ]) {
    await canvas.locator('[data-page=' + key + ']').press('Enter')
    await actions.waitFor()
    assert.deepEqual(await paperFrame(page), frame, key)
    await assertMarker(page.locator(modes.length ? '#view-actions [aria-current=true] span' : '.view-title span'))
    assert.equal(await page.locator('#project-menu, #nav, #sidebar, #collapse').count(), 0)
    assert.deepEqual(await actions.locator('[data-page]').evaluateAll(links => links.map(link => link.dataset.page)), modes)
    for (const mode of modes.slice(1)) {
      const link = actions.locator('[data-page=' + mode + ']')
      await link.press('Enter')
      await actions.locator('[data-page=' + mode + '][aria-current=true]').waitFor()
      await assertMarker(link.locator('span'))
      assert.deepEqual(await paperFrame(page), frame, mode)
      assert.ok(
        await link.evaluate(node => {
          const row = node.parentElement.getBoundingClientRect()
          const rect = node.getBoundingClientRect()
          return rect.left >= row.left - 1 && rect.right <= row.right + 1 && row.height < 55
        }),
      )
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    await back.press('Enter')
    await canvas.waitFor()
  }
})

test('the full project map, records and opened annotations keep the canvas paper and controls', async () => {
  const { page, cwd, url } = await freshWorkspace()
  await writeFixture(join(cwd, '.shift/glossary'), '# Terms\n\n## Test\nMeans: An example')
  await writeFixture(join(cwd, '.shift/annotations/1.md'), '# A title\n\nDescription with **markup**.\n\nMore details')
  await page.setViewportSize({ width: 2560, height: 1315 })
  await page.goto(url)
  const map = page.locator('[data-column=files] [data-page=map]')
  await map.waitFor()
  const article = page.locator('#content article')
  const paper = async frame => {
    await article.waitFor()
    assert.deepEqual(await paperFrame(page), frame)
    const box = await article.evaluate(node => {
      const style = getComputedStyle(node)
      return [style.backgroundColor, style.borderLeftWidth, style.boxShadow]
    })
    assert.deepEqual(box, ['rgba(0, 0, 0, 0)', '0px', 'none'])
  }
  for (const width of [2560, 390]) {
    await page.setViewportSize({ width, height: 900 })
    if (width === 390) await page.locator('#theme button').last().click()
    const frame = await paperFrame(page)
    assert.match(frame.grid, /radial-gradient/)
    assert.notEqual(frame.project, 'none')
    assert.notEqual(frame.reports, 'none')
    await map.press('Enter')
    const note = article.getByRole('button', { name: '#1', exact: true })
    await note.waitFor()
    await paper(frame)
    await assertMarker(page.locator('[data-page=map][aria-current=true] span'))
    const arrows = page.locator('.view-modes > button')
    if (width === 390) {
      assert.ok(await arrows.first().isDisabled())
      await arrows.last().press('Enter')
      assert.ok(await page.locator('[data-page=glossary]').evaluate(link => link === document.activeElement))
    } else assert.ok(await arrows.first().isHidden())
    await page.locator('[data-page=glossary]').press('Enter')
    await article.locator('h1', { hasText: 'Terms' }).waitFor()
    await paper(frame)
    await page.locator('[data-page=board]').press('Enter')
    await article.locator('h1', { hasText: 'Project' }).waitFor()
    await paper(frame)
    if (width === 390) assert.ok(await arrows.last().isDisabled())
    await page.locator('[data-page=map]').press('Enter')
    await note.press('Enter')
    await page.locator('article [name=record]').waitFor()
    await paper(frame)
    await page.locator('.detail-nav .back').press('Enter')
    await note.waitFor()
    await page.locator('#back-to-canvas').press('Enter')
    await map.waitFor()
  }
})

test('the project switcher remembers a full view and a report independently across projects', async () => {
  const { page, cwd, run, url } = await freshWorkspace()
  const other = join(cwd, 'second')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version=4')
  await writeFixture(join(other, '.shift/board'), '# Other')
  run('web', '--project', other, '--no-open')
  await page.goto(url)
  const picker = page.locator('#project-name button')
  await page.locator('[data-report=journal]').click()
  await page.locator('[data-report=journal][aria-current=page]').waitFor()
  await picker.click()
  await page.getByRole('option').filter({ hasText: 'second' }).click()
  await page.locator('[data-page=cases]').click()
  await page.locator('[data-page=list]').click()
  await page.locator('[data-page=list][aria-current=true]').waitFor()
  await picker.click()
  await page.getByRole('option').filter({ hasNotText: 'second' }).click()
  await page.locator('[data-report=journal][aria-current=page]').waitFor()
  await picker.click()
  await page.getByRole('option').filter({ hasText: 'second' }).click()
  await page.locator('[data-page=list][aria-current=true]').waitFor()
  await page.locator('#back-to-canvas').click()
  await page.locator('[data-canvas]').waitFor()
})

test('the chosen theme paints before settings load and follows the user between the project URL and the workspace root', async () => {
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
      assert.ok(await page.locator('#report-tools').isHidden())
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
  await page.goto(new URL(url).origin)
  await page.locator('.board').waitFor()
  assert.equal(page.url(), url)
  assert.equal(await theme(), 'dark')
  await reload('dark')
  await toggle.click()
  await page.locator('.board').waitFor()
  assert.equal(await theme(), 'light')
  await reload('light')
})

test('configured themes stay defaults and a previous project choice carries over to the workspace root', async () => {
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
  await page.goto(new URL(url).origin)
  await page.locator('.board').waitFor()
  assert.equal(page.url(), url)
  assert.equal(await theme(), 'dark')
})

test('reload shows the saved project language on the first visible frame and keeps it on a visit to the workspace root', async () => {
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
      const title = label('#project-name button')
      const language = label('#language [aria-pressed=true]')
      if (title || language) seen.add(`${title}/${language}`)
      if (!document.querySelector('.board')) requestAnimationFrame(sample)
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
    const name = await page.locator('#project-name button').textContent()
    await page.waitForFunction(() => window.initialFrames.size > 0)
    assert.deepEqual(await page.evaluate(() => [...window.initialFrames]), [`${name}/${expected}`])
  }
  await page.goto(url)
  await check('EN')
  await page.locator('button[lang=ru]').click()
  await page.reload()
  await check('RU')
  await page.goto(new URL(url).origin)
  await page.locator('.board').waitFor()
  assert.equal(page.url(), url)
  assert.equal(await language.textContent(), 'RU')
  await page.reload()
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
  const controls = await page.evaluateHandle(() => [...document.querySelectorAll('header button, [data-page], .filters, .filters button')])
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
    const ready = page.waitForRequest('**/cases?view=board&archive=true')
    await page.route(
      '**/cases?view=board&archive=true',
      async route => {
        await hold
        await route.fulfill({ status, json: status === 200 ? [] : { error: 'Old request' } })
      },
      { times: 1 },
    )
    const archive = page.locator('[data-page=archive]')
    const result = page.waitForResponse('**/cases?view=board&archive=true')
    await archive.click()
    await ready
    try {
      await page.locator('[data-page=list]').click()
      await page.locator('[data-page=list][aria-current=true]').waitFor()
    } finally {
      release()
    }
    await (await result).finished()
    assert.equal(await page.locator('#error').textContent(), '')
    assert.ok(await page.locator('.filters').isVisible())
    await page.locator('[data-page=cases]').click()
    await page.locator('.board').waitFor()
  }
})

test('language keeps the current document mounted without fetching it again', async () => {
  const { page, url, cwd } = await workspace({ section: 'decisions' })
  await writeFixture(join(cwd, '.shift/decisions'), '## Rules\n\nA decision')
  await page.goto(url)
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
  await page.locator('#project-name button').click()
  await page.getByRole('option').filter({ hasText: 'other' }).click()
  await page.locator('[data-canvas]').waitFor()
  await page.locator('[data-page=cases]').click()
  await page.locator('.board').waitFor()
  await page.getByText('Second project case', { exact: true }).waitFor()
  assert.equal(await page.locator('.column').first().getAttribute('data-status'), 'To Do')
  assert.equal(await page.locator('#project-name button').getAttribute('title'), 'Projects')
  const mounted = await page.evaluateHandle(() => [
    ...document.querySelectorAll('#theme button, #language button, .filters, .filters button, [data-page=cases]'),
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
  await page.locator('#project-name button').click()
  await page.getByRole('option').filter({ hasNotText: 'other' }).click()
  await ready
  try {
    assert.equal(page.url(), second.url)
    assert.equal(await page.locator('#project-name button').textContent(), 'other')
    assert.ok(await page.getByText('Second project case', { exact: true }).isVisible())
  } finally {
    resume()
  }
  await page.getByText('First project case', { exact: true }).waitFor()
  assert.equal(page.url(), url)
  assert.ok(await mounted.evaluate(nodes => nodes.every(node => node.isConnected)))
  assert.equal(await page.locator('.column').first().getAttribute('data-status'), 'Hold')
  assert.equal(await page.locator('#project-name button').getAttribute('title'), 'Проекты')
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
  await page.locator('.board').waitFor()
  assert.match(await page.locator('#notice').textContent(), /sft web/)
  await page.unroute('**/settings', missing)
  await page.route('**/settings', route => route.fulfill({ status: 400, json: { error: 'Invalid workspace.toml' } }))
  await page.goto(url)
  await page.getByText('Invalid workspace.toml').waitFor()
  assert.equal(await page.locator('.board').count(), 0)
})

test('a missing link never selects a different project and the root recovers from an empty catalog', async () => {
  const { page, url } = await freshWorkspace()
  const origin = new URL(url).origin
  await page.route('**/api/projects', route => route.fulfill({ json: [] }), { times: 1 })
  await page.goto(origin)
  await page.locator('#content .empty').waitFor()
  assert.equal(await page.locator('[data-canvas]').count(), 0)
  assert.ok(await page.locator('#project-settings').isHidden())
  await page.locator('#project-name button').click()
  await page.getByRole('option').click()
  await page.locator('[data-canvas]').waitFor()
  assert.equal(page.url(), url)
  await page.goto(origin + '/?project=missing')
  await page.getByText(/Проект из ссылки/).waitFor()
  assert.equal(await page.locator('[data-canvas]').count(), 0)
  assert.equal(page.url(), origin + '/?project=missing')
  await page.goto(origin)
  await page.locator('[data-canvas]').waitFor()
  assert.equal(page.url(), url)
})

test('a failed project change keeps the selected project and its current view', async () => {
  const { page, cwd, url, run } = await workspace()
  await page.goto(url)
  await page.locator('.board').waitFor()
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version=4')
  await writeFixture(join(other, '.shift/board'), '# Other')
  const id = new URL(run('web', '--project', other, '--no-open').url).searchParams.get('project')
  await page.route('**/project/' + id + '/settings', route => route.fulfill({ status: 400, json: { error: 'Cannot read settings' } }))
  const button = page.locator('#project-name button')
  const original = await button.textContent()
  await button.click()
  await page.getByRole('option').filter({ hasText: 'other' }).click()
  await page.locator('#error').getByText('Cannot read settings').waitFor()
  assert.equal(await button.textContent(), original)
  assert.equal(page.url(), url)
  assert.ok(await page.locator('.board').isVisible())
  await button.click()
  assert.ok(await page.getByRole('option', { selected: true }).filter({ hasText: original }).isVisible())
})

test('an unsaved idea blocks a project switch without selecting the destination', async () => {
  const { page, cwd, url, run } = await workspace({ section: 'ideas' })
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version=4')
  await writeFixture(join(other, '.shift/board'), '# Other')
  run('web', '--project', other, '--no-open')
  await page.goto(url)
  const field = page.locator('[name=idea]')
  await field.fill('Unsaved')
  const picker = page.locator('#project-name button')
  const title = await picker.textContent()
  await picker.click()
  await page.getByRole('option').filter({ hasText: 'other' }).click()
  await page
    .locator('#error')
    .getByText(/Сохраните/)
    .waitFor()
  assert.equal(await picker.textContent(), title)
  assert.equal(page.url(), url)
  assert.equal(await field.textContent(), 'Unsaved')
})

test('reopening the selector cancels a pending switch even when the current project is chosen again', async () => {
  const { page, cwd, url, run } = await freshWorkspace()
  const other = join(cwd, 'second')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version=4')
  await writeFixture(join(other, '.shift/board'), '# Second')
  const id = new URL(run('web', '--project', other, '--no-open').url).searchParams.get('project')
  await page.goto(url)
  const pending = Promise.withResolvers()
  const path = '**/project/' + id + '/settings'
  await page.route(path, pending.resolve, { times: 1 })
  const picker = page.locator('#project-name button')
  await picker.click()
  await page.getByRole('option').filter({ hasText: 'second' }).click()
  const route = await pending.promise
  await picker.click()
  await page.getByRole('option', { selected: true }).click()
  const response = page.waitForResponse(path)
  await route.continue()
  await (await response).finished()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(page.url(), url)
  assert.ok(await page.locator('[data-canvas]').isVisible())
  assert.doesNotMatch(await picker.textContent(), /second/)
})

test('a delayed reconnect on an unknown project cannot replace a new draft', async () => {
  const { page, url } = await freshWorkspace()
  const path = '**/api/settings'
  await page.route(path, route => route.abort(), { times: 1 })
  await page.goto(new URL('/?project=missing', url).href)
  await page.locator('#connection button').waitFor()
  const pending = Promise.withResolvers()
  await page.route(path, pending.resolve, { times: 1 })
  await page.locator('#connection button').click()
  const route = await pending.promise
  await page.locator('#project-name button').click()
  await page.getByRole('option').click()
  await page.locator('[data-page=ideas]').click()
  const field = page.locator('[name=idea]')
  await field.fill('Keep this draft')
  const response = page.waitForResponse(path)
  await route.continue()
  await (await response).finished()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(page.url(), url)
  assert.equal(await field.textContent(), 'Keep this draft')
})

test('a failed history read still offers session context and memory versions', async () => {
  const { page, url } = await freshWorkspace()
  await page.route('**/history', route => route.fulfill({ status: 400, json: { error: 'History unavailable' } }))
  await page.goto(url)
  await page.locator('[data-page=history]').click()
  await page.locator('#error').getByText('History unavailable').waitFor()
  for (const key of ['contexts', 'backup']) {
    await page.locator('[data-page=' + key + ']').click()
    await page.locator('[data-page=' + key + '][aria-current=true]').waitFor()
    assert.equal(await page.locator('#error').textContent(), '')
  }
  await page.locator('#back-to-canvas').click()
  await page.locator('[data-mode=overview]').waitFor()
})
