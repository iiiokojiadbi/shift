import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test as nodeTest } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { archiveCall } from '../../runtime/archive/archive.mjs'
import { workspaceEndpoint } from '../server/lifecycle.mjs'

const executablePath = process.env.SHIFT_TEST_BROWSER
const test = (name, run) => nodeTest(name, { skip: !executablePath }, run)
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
async function dragWithGuide(page, grip, target, edge, boundary = target) {
  await grip.hover()
  await page.mouse.down()
  const box = await target.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 })
  const guide = page.locator('.md-drop-line')
  const line = await guide.boundingBox({ timeout: 1000 })
  const end = await boundary.boundingBox()
  assert.ok(line && line.width > 100 && line.height >= 2)
  assert.ok(Math.abs(line.y + line.height / 2 - end.y - (edge === 'after' ? end.height : 0)) < 3)
  await page.mouse.up()
  assert.equal(await guide.count(), 0)
}

let browser
let suiteDir
after(async () => {
  try {
    await browser?.close()
  } finally {
    if (suiteDir) await rm(suiteDir, { recursive: true, force: true })
  }
})

async function workspace(t) {
  if (!suiteDir) {
    const base = join(tmpdir(), 'shift')
    await mkdir(base, { recursive: true })
    suiteDir = await mkdtemp(join(base, 'browser-'))
  }
  const cwd = await mkdtemp(join(suiteDir, 'project-'))
  // A port derived from the temporary path can already be reserved by the host.
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = String(probe.address().port)
  await new Promise(resolve => probe.close(resolve))
  const env = {
    ...process.env,
    HOME: cwd,
    USERPROFILE: cwd,
    // A child finishing an archive call can write its transpiler cache after the project is gone.
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(suiteDir, 'transpiler'),
    XDG_STATE_HOME: join(cwd, 'private'),
    SHIFT_WORKSPACE_HOME: join(cwd, 'state'),
    SHIFT_WEB_PORT: port,
  }
  await mkdir(join(cwd, '.shift'))
  await writeFile(join(cwd, '.shift/board.md'), '# Project')
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--json'], { cwd, env, encoding: 'utf8' }))
  const server = spawn(process.execPath, [cli, 'serve'], { cwd, env, stdio: 'inherit' })
  const ended = once(server, 'exit')
  let context
  t.after(async () => {
    try {
      await context?.close()
    } finally {
      server.kill()
      await ended
      await rm(cwd, { recursive: true, force: true })
    }
  })
  if (!browser?.isConnected()) browser = await chromium.launch({ executablePath })
  context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const { origin } = workspaceEndpoint(env.SHIFT_WORKSPACE_HOME, port)
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error('Workspace server exited during startup')
    if ((await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(400) }).catch(() => null))?.ok) break
    await delay(30)
  }
  return { cwd, page, run, url: run('web', '--no-open').url }
}

test('moving a case and refreshing external edits keep the board, filters and unchanged cards mounted', async t => {
  const { page, run, url } = await workspace(t)
  const first = run('case', 'create', 'Move me')
  const other = run('case', 'create', 'Keep me', '--status', 'Done')
  await page.goto(url)
  const target = page.locator('[data-status=Done]')
  await target.getByText(other.title).waitFor()
  const mounted = await page.evaluateHandle(() => [
    document.querySelector('.board'),
    document.querySelector('.filters'),
    document.querySelector('[data-status=Done] .card'),
  ])
  const checkMounted = async () => assert.ok(await mounted.evaluate(nodes => nodes.every(node => node.isConnected)))
  await page.route('**/cases?view=board', async route => {
    await delay(120)
    await route.continue()
  })
  await page.locator('.card', { hasText: first.title }).dragTo(target)
  await target.getByText(first.title).waitFor()
  assert.equal(await page.locator('.column.drop').count(), 0)
  assert.equal(await target.locator('.count').innerText(), '2')
  assert.equal(await page.locator('[data-status="To Do"] .count').innerText(), '0')
  await checkMounted()
  const moved = run('case', 'show', first.id)
  assert.equal(moved.status, 'Done')
  run('case', 'edit', first.id, '--revision', String(moved.revision), '--title', 'CLI change')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await target.getByText('CLI change').waitFor()
  await checkMounted()
})

test('moving a case with the keyboard updates both columns after save', async t => {
  const { page, run, url } = await workspace(t)
  run('case', 'create', 'Keyboard move')
  await page.goto(url)
  const counts = () => page.locator('.column .count').allTextContents()
  await page.locator('.card').press('Enter')
  const status = page.getByRole('combobox', { name: 'Статус' })
  await status.press('Enter')
  await page.getByRole('listbox').waitFor()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await status.getByText('Готово').waitFor()
  assert.deepEqual(await counts(), ['0', '1', '0', '0'])
  await page.getByRole('button', { name: 'Сохранить', exact: true }).press('Enter')
  await page.locator('[data-status=Done] .card').waitFor()
  assert.deepEqual(await counts(), ['0', '0', '0', '1'])
})

test('a drag tints the destination without a frame and clears it on cancel', async t => {
  const { page, url, run } = await workspace(t)
  run('case', 'create', 'Keep here')
  await page.goto(url)
  const target = page.locator('[data-status=Done]')
  const colors = () =>
    target.evaluate(el => {
      const style = getComputedStyle(el)
      return [style.backgroundColor, getComputedStyle(el.querySelector('h3')).color, style.borderColor, style.boxShadow]
    })
  for (const dark of [false, true]) {
    if (dark) await page.locator('#theme button').last().click()
    const before = await colors()
    await page.locator('.card').hover()
    const box = await target.boundingBox()
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + 60, { steps: 14 })
    await page.mouse.move(box.x + box.width / 2, box.y + 70)
    await page.locator('.column.drop').waitFor()
    const during = await colors()
    assert.notEqual(during[0], before[0])
    assert.notEqual(during[1], before[1])
    assert.deepEqual(during.slice(2), before.slice(2))
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.locator('.column.drop').waitFor({ state: 'hidden' })
    assert.deepEqual(await colors(), before)
    assert.equal(await target.locator('.card').count(), 0)
  }
})

test('the sidebar opens projects and leaves browser shortcuts alone', async t => {
  const { page, url } = await workspace(t)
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

test('the sidebar toggle stays reachable while scrolling documents and ideas', async t => {
  const { page, cwd, url, run } = await workspace(t)
  await writeFile(join(cwd, 'guide.md'), '# Guide\n\n' + 'Paragraph\n\n'.repeat(60))
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["guide.md"]')
  const db = join(cwd, '.shift/history.db')
  const { revision } = await archiveCall(db, { action: 'shadow-inspect', file: 'guide.md' })
  await archiveCall(db, { action: 'shadow-write', file: 'guide.md', revision, section: 'Guide', text: 'Note' })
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
  await writeFile(join(other, '.shift/board.md'), '# Other')
  run('idea', 'create', 'Group', '--project', other, ...Array.from({ length: 40 }, (_, i) => ['--point', 'Point ' + i]).flat())
  await page.goto(run('web', '--project', other, '--no-open').url)
  await page.locator('#open-projects button').waitFor()
  await toggle.click()
  await page.locator('[data-page=ideas]').click()
  await page.locator('[data-idea]').waitFor()
  await page.evaluate(() => scrollTo(0, 600))
  assert.ok(await page.evaluate(() => scrollY > 300))
  await reachable(toggle)
  await reachable(page.locator('[name=ideaSearch]'))
})

test('collapsed navigation previews the nearest group over the board without moving it', async t => {
  const { page, url, cwd } = await workspace(t)
  await writeFile(join(cwd, '.shift/SHIFT.md'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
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

test('a folded section can preview a folder and open a file without changing the layout', async t => {
  const { page, url, cwd } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, 'docs/guide.md'), '## Example\n\nOpened from the folder')
  await writeFile(
    join(cwd, '.shift/SHIFT.md'),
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
    page.locator('[data-record="BOARD.md"]'),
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

test('the catalog replaces project navigation and preserves the compact menu on return', async t => {
  const { page, url } = await workspace(t)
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

test('the chosen theme paints before settings load and follows the user between a project and the catalog', async t => {
  const { page, url } = await workspace(t)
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

test('configured themes stay defaults and a previous project choice carries over to the catalog', async t => {
  const { page, url, cwd } = await workspace(t)
  const file = join(cwd, '.shift/workspace.toml')
  await writeFile(file, 'schema_version=1\n[ui]\ntheme="dark"')
  await page.goto(url)
  const theme = () => page.locator('html').getAttribute('data-theme')
  const toggle = page.locator('#theme button').last()
  await toggle.waitFor()
  assert.equal(await theme(), 'dark')
  await writeFile(file, 'schema_version=1\n[ui]\ntheme="light"')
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

test('case views, decisions and document editors align their toolbars and content', async t => {
  const { page, cwd, url, run } = await workspace(t)
  run('case', 'create', 'Example')
  await writeFile(join(cwd, '.shift/USER.md'), '## Access\n\n- One rule\n  Permanent')
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["guide.md"]')
  await writeFile(join(cwd, 'guide.md'), '# Guide\n\n' + 'Paragraph\n\n'.repeat(70))
  const db = join(cwd, '.shift/history.db')
  const { revision } = await archiveCall(db, { action: 'shadow-inspect', file: 'guide.md' })
  await archiveCall(db, { action: 'shadow-write', file: 'guide.md', revision, section: 'Guide', text: 'Note' })
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto(url)
  const top = async selector => (await page.locator(selector).first().boundingBox()).y
  const canvas = await top('.board')
  const action = await top('.new-case')
  await page.locator('[data-page=list]').click()
  assert.equal(await top('.case-row'), canvas)
  await page.locator('[data-page=decisions]').click()
  const save = '#content button[data-variant=solid]'
  await page.locator('[data-owner-budget]').waitFor()
  assert.equal(await top('article'), canvas)
  assert.equal(await top(save), action)
  const paper = page.locator('article')
  const column = async () => {
    const { x, y, width } = await paper.boundingBox()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    return { x, y, width }
  }
  const widths = [1440, 1920, 1280]
  const normal = new Map()
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 })
    const box = await column()
    assert.equal(box.x + box.width / 2, width / 2)
    normal.set(width, box)
  }
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: 'guide.md', exact: true }).click()
  const notes = page.locator('[data-shadow-hints]')
  await notes.waitFor()
  const toggle = page.locator('[data-annotated] button[aria-expanded]')
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 })
    for (const collapsed of [false, true]) {
      if (collapsed) await page.locator('#collapse button').click()
      const chip = await toggle.boundingBox()
      const path = await page.locator('.detail-nav small').boundingBox()
      assert.equal(chip.y, action)
      assert.ok(Math.abs(chip.x - path.x - path.width - 12) < 1)
      const open = await column()
      if (!collapsed) assert.deepEqual(open, normal.get(width))
      assert.equal(open.x + open.width / 2, width / 2)
      assert.equal(open.y, canvas)
      assert.ok((await notes.boundingBox()).x >= open.x + open.width + 16)
      const saveBox = await page.locator(save).boundingBox()
      assert.equal(saveBox.y, action)
      await toggle.click()
      await notes.waitFor({ state: 'hidden' })
      assert.deepEqual(await column(), open)
      assert.deepEqual(await toggle.boundingBox(), chip)
      assert.deepEqual(await page.locator(save).boundingBox(), saveBox)
      await toggle.click()
      await notes.waitFor()
      assert.deepEqual(await column(), open)
      if (collapsed) await page.locator('#collapse button').click()
    }
  }
  await page.locator('.back').click()
  await page.locator('article').getByRole('button', { name: 'guide.md', exact: true }).waitFor()
})

test('classic scrollbars keep the notes mode and the reading column stable beside a short page', async t => {
  const { cwd, url } = await workspace(t)
  const file = 'guide.md'
  const hints = Array.from({ length: 12 }, (_, i) => ({ section: 'Note ' + i, text: 'Read here', lines: String(i + 1) }))
  await writeFile(join(cwd, file), hints.map(hint => hint.section).join('\n'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = await call({ action: 'shadow-inspect' })
  await call({ action: 'shadow-annotate', revision, hints })
  // The usual headless browser hides scrollbars even for overflowing pages.
  const classic = await chromium.launch({ executablePath, ignoreDefaultArgs: ['--hide-scrollbars'] })
  t.after(() => classic.close())
  const page = await classic.newPage({ viewport: { width: 1440, height: 800 } })
  page.setDefaultTimeout(5000)
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const notes = page.locator('[data-shadow-hints]')
  const paper = page.locator('article')
  const toggle = page.locator('[data-annotated] button[aria-expanded]')
  await notes.waitFor()
  const open = await paper.boundingBox()
  await toggle.click()
  await notes.waitFor({ state: 'hidden' })
  assert.deepEqual(await paper.boundingBox(), open)
  await toggle.click()
  await notes.waitFor()
  await page.locator('#collapse button').click()
  await page.setViewportSize({ width: 1280, height: 800 })
  // At 1280 the margin is exactly 240px before subtracting any scrollbar.
  const narrow = await page.evaluate(() => document.documentElement.clientWidth < innerWidth)
  await page.locator(narrow ? '[data-annotated][data-narrow]' : '[data-annotated]:not([data-narrow])').waitFor()
  const before = await paper.boundingBox()
  await toggle.click()
  assert.equal(await notes.evaluate(el => el.matches(':modal')), narrow)
  assert.deepEqual(await paper.boundingBox(), before)
})

test('ideas, shifts, context, journal and documents share a viewport-centered reading column', async t => {
  const { page, url, cwd } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, 'docs/guide.md'), `## Guide\n\n${'long'.repeat(80)}`)
  await writeFile(join(cwd, '.shift/SHIFT.md'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
  const resize = width => page.setViewportSize({ width, height: 800 })
  const column = async (selector, centered = true) => {
    const panel = page.locator(selector)
    await panel.waitFor()
    const { x, width } = await panel.boundingBox()
    const rail = await page.locator('#sidebar').boundingBox()
    assert.ok(width <= 768)
    assert.ok(x >= (rail?.width || 0) + 12)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (centered) assert.equal(x + width / 2, page.viewportSize().width / 2)
    return { x, width }
  }
  await resize(1920)
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  const map = await column('#content article')
  for (const key of ['list', 'archive', 'ideas', 'history', 'contexts', 'journal']) {
    await page.locator(`[data-page=${key}]`).click()
    await page.locator(`[data-page=${key}][aria-current=true]`).waitFor()
    assert.deepEqual(await column('#content'), map)
    await page.locator('#collapse button').click()
    assert.deepEqual(await column('#content'), map)
    await page.locator('#collapse button').click()
    await resize(320)
    await column('#content')
    await resize(1920)
  }
  await page.locator('[data-page=map]').click()
  await page.locator('article button').click()
  await page.locator('article h2', { hasText: 'Guide' }).waitFor()
  assert.deepEqual(await column('article'), map)
  assert.deepEqual(await column('#content:has(article) > div:last-child > div'), map)
  const back = await page.locator('.back').boundingBox()
  const path = await page.locator('.detail-nav small').boundingBox()
  assert.ok(path.x >= back.x + back.width + 8)
  assert.equal(back.y + back.height / 2, path.y + path.height / 2)
  const toggle = page.locator('#collapse button')
  await toggle.click()
  assert.deepEqual(await column('article'), map)
  assert.equal(await page.getByRole('button', { name: 'Исходник', exact: true }).count(), 0)
  assert.deepEqual(await column('#content article'), map)
  await toggle.click()
  await resize(1280)
  await column('#content article')
  await resize(1024)
  await column('#content article', false)
  await toggle.click()
  await column('#content article')
  await resize(320)
  await column('#content article')
  await column('article')
  await resize(1920)
  await page.locator('[data-page=cases]').click()
  await page.locator('.board').waitFor()
  assert.ok((await page.locator('.board').boundingBox()).width > map.width)
})

test('reload shows the saved project language on the first visible frame and keeps the catalog independent', async t => {
  const { page, cwd, url } = await workspace(t)
  await writeFile(join(cwd, '.shift/workspace.toml'), 'schema_version=1\n[ui]\nlanguage="en"')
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

test('translations and case views keep shared controls mounted and never clear the pending view', async t => {
  const { page, run, url } = await workspace(t)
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

test('a superseded section cannot replace the current view or report a stale error', async t => {
  const { page, url } = await workspace(t)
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

test('language keeps the current document mounted without fetching it again', async t => {
  const { page, url, cwd } = await workspace(t)
  await writeFile(join(cwd, '.shift/USER.md'), '## Rules\n\nA decision')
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

test('the current project stays visible until the next project is ready', async t => {
  const { page, url, run, cwd } = await workspace(t)
  run('case', 'create', 'First project case')
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFile(join(other, '.shift/board.md'), '# Other')
  await writeFile(
    join(other, '.shift/workspace.toml'),
    'schema_version=1\n[ui]\nlanguage="en"\n[board]\nstatuses=["todo","in_progress","hold","done"]',
  )
  const second = run('web', '--project', other, '--no-open')
  run('case', 'create', 'Second project case', '--project', other)
  await page.goto(url)
  await page.locator('.card').waitFor()
  await page.locator('#projects button').click()
  await page.locator('.entry.project').filter({ hasText: 'other' }).click()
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

test('board columns fill the available height and scroll cards independently', async t => {
  const { page, url } = await workspace(t)
  await page.route('**/cases?view=board', route =>
    route.fulfill({
      json: Array.from({ length: 40 }, (_, i) => ({
        id: `CASE-${i + 1}`,
        revision: 1,
        title: `Card ${i + 1}`,
        status: i % 2 ? 'Done' : 'Hold',
      })),
    }),
  )
  await page.goto(url)
  const column = page.locator('[data-status=Hold]')
  await column.locator('.card').first().waitFor()
  for (const [width, height] of [
    [1440, 900],
    [1120, 650],
    [960, 850],
    [768, 960],
  ]) {
    await page.setViewportSize({ width, height })
    const bounds = await page.locator('.column').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().bottom))
    assert.equal(height - Math.max(...bounds), width > 800 ? 16 : 12)
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height)
  }
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 })
    const heading = column.locator('h3')
    const before = await heading.boundingBox()
    const list = column.locator('.cards')
    await list.evaluate(node => {
      node.scrollTop = node.scrollHeight
    })
    assert.ok(await list.evaluate(node => node.scrollTop > 0))
    assert.deepEqual(await heading.boundingBox(), before)
    assert.equal(await page.locator('[data-status=Done] .cards').evaluate(node => node.scrollTop), 0)
    assert.ok(await list.evaluate(node => node.lastElementChild.getBoundingClientRect().bottom <= node.getBoundingClientRect().bottom + 1))
  }
})

test('a section link can open a sibling heading in the full document', async t => {
  const { page, cwd, url } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  await writeFile(
    join(cwd, 'docs/guide.md'),
    '## Rules\n\n[See examples](#examples)\n\n## Examples\n\n[More](#examples-1)\n\n## Examples\n\nDetails',
  )
  await writeFile(
    join(cwd, '.shift/SHIFT.md'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n\n  - Rules\n<!-- /shift:docs -->\n',
  )
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.getByRole('button', { name: 'Rules', exact: true }).click()
  const link = page.getByRole('link', { name: 'See examples' })
  await link.waitFor()
  assert.equal(await page.getByText('Details').count(), 0)
  await link.click()
  assert.equal(await page.locator('article [data-focus]').textContent(), 'Examples')
  await page.getByRole('link', { name: 'More' }).click()
  await page.locator('article h2[data-focus] + p').filter({ hasText: 'Details' }).waitFor()
})

test('case validation focuses the title and saving prevents lost edits', async t => {
  const { page, run, url } = await workspace(t)
  const row = run('case', 'create', 'Edit me', '--criteria', '[ ] Test')
  await page.goto(url)
  await page.getByText(row.title).click()
  const heading = page.locator('[data-slot=dialog-title] button')
  assert.equal(await page.locator('textarea[name=title]').count(), 0)
  await heading.click()
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  const save = page.getByRole('button', { name: 'Сохранить', exact: true })
  await title.fill('')
  await save.click()
  await page.locator('#modal-error').waitFor()
  assert.ok(await title.evaluate(input => input === document.activeElement))
  await title.fill('Saved title')
  let release
  const hold = new Promise(resolve => {
    release = resolve
  })
  await page.route('**/cases', async route => {
    await hold
    await route.continue()
  })
  const writing = page.waitForRequest(req => req.method() === 'POST')
  await save.click()
  await writing
  try {
    assert.ok(await title.isDisabled())
  } finally {
    release()
  }
  await page.getByText('Saved title', { exact: true }).waitFor()
  assert.equal(run('case', 'show', row.id).title, 'Saved title')
})

test('only a server without settings routes falls back to defaults after an upgrade', async t => {
  const { page, url, run } = await workspace(t)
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

test('a missing shift linked in Markdown leaves the case board and a visible error', async t => {
  const { page, run, url } = await workspace(t)
  const row = run('case', 'create', 'Linked', '--description', '[Old snapshot](#shift/s-0000000000000001)')
  await page.goto(url)
  await page.getByText(row.title).click()
  assert.equal(await page.locator('[name=shiftId]').count(), 0)
  assert.equal(await page.getByLabel('Связь со сдвигом').count(), 0)
  await page.getByRole('link', { name: 'Old snapshot' }).click()
  await page.locator('#error').waitFor()
  assert.ok(await page.locator('.board').isVisible())
})

test('all cases nests visible children with their epic across sorting, filters and archiving', async t => {
  const { page, run, url } = await workspace(t)
  const epic = run('case', 'create', 'Plan', '--kind', 'epic', '--status', 'Done')
  run('case', 'create', 'Other')
  run('case', 'create', 'Beta', '--parent', epic.id)
  run('case', 'create', 'Alpha', '--parent', epic.id)
  await page.goto(url)
  await page.locator('[data-page=list]').click()
  const rows = page.locator('.case-row')
  await rows.first().waitFor()
  const titles = () => rows.locator('strong').allTextContents()
  assert.deepEqual(await titles(), ['Plan', 'Beta', 'Alpha', 'Other'])
  const group = page.getByRole('group', { name: epic.id, exact: true })
  assert.deepEqual(await group.locator('small').allTextContents(), ['CASE-3', 'CASE-4'])
  assert.ok((await group.boundingBox()).x > (await rows.first().boundingBox()).x)
  await page.locator('.filters [aria-label="Сортировка"]').click()
  await page.getByRole('option', { name: 'По названию' }).click()
  await rows.first().getByText('Other').waitFor()
  assert.deepEqual(await titles(), ['Other', 'Plan', 'Alpha', 'Beta'])
  await page.locator('.filters').getByText('Незавершенные').click()
  await group.waitFor({ state: 'hidden' })
  assert.deepEqual(await titles(), ['Alpha', 'Beta', 'Other'])
  assert.equal(await rows.first().locator('small').textContent(), 'CASE-4 · CASE-1')
  await page.locator('.filters').getByText('Все дела').click()
  await group.waitFor()
  await page.setViewportSize({ width: 320, height: 760 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await group.getByText('Beta').click()
  await page.locator('[data-slot=dialog-title]', { hasText: 'Beta' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  run('case', 'archive', epic.id, '--revision', '1')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await group.waitFor({ state: 'hidden' })
  assert.deepEqual(await titles(), ['Alpha', 'Beta', 'Other'])
})

test('SHIFT lists current records, keeps the map interactive and leaves OWNER in Decisions', async t => {
  const { page, cwd, url, run } = await workspace(t)
  const put = (name, text) => writeFile(join(cwd, '.shift', name), text)
  await put('USER.md', '## Rules\n\n- Ours\n  Permanent')
  await put('settings.toml', 'schema_version = 3\n[files]\nglossary = "terms.md"\n')
  const glossary = '# Terms\n\n## Device\nVariants: devices\nMeans: The **current** term.'
  await writeFile(join(cwd, 'terms.md'), glossary)
  await put('GLOSSARY.md', 'Obsolete')
  await put('SHIFT.md', '# Map\n<!-- shift:docs — generated -->\n- `terms.md` — Terms\n- `README.md` — Intro\n<!-- /shift:docs -->\n')
  await page.goto(url)
  const items = page.locator('#nav [data-record]')
  await items.first().waitFor()
  assert.deepEqual(await items.allTextContents(), ['SHIFT.md', 'GLOSSARY.md', 'BOARD.md'])
  assert.equal(await page.locator('#nav button[title="terms.md"]').count(), 0)
  assert.equal(await page.locator('#nav button[title="README.md"]').count(), 1)
  const terms = page.locator('[data-record="GLOSSARY.md"]')
  await terms.click()
  await page.locator('article strong', { hasText: 'current' }).waitFor()
  assert.equal(await page.locator('article [contenteditable=true]').count(), 0)
  assert.equal(await terms.getAttribute('title'), 'Глоссарий проекта')
  await page.getByRole('button', { name: 'English' }).click()
  assert.equal(await terms.getAttribute('title'), 'Project glossary')
  assert.equal(run('glossary'), glossary)
  assert.equal(run('records', 'GLOSSARY.md'), glossary)
  assert.equal(run('records', 'BOARD.md'), '# Project')
  assert.equal(run('records', 'board.md'), '# Project')
  await page.reload()
  await page.locator('article h2', { hasText: 'Device' }).waitFor()
  await page.locator('[data-record="BOARD.md"]').click()
  await page.locator('article h1', { hasText: 'Project' }).waitFor()
  await put('letter.md', '## Next\n\nResume here')
  await page.locator('[data-page=map]').click()
  await page.locator('article button', { hasText: 'README.md' }).waitFor()
  assert.deepEqual(await items.allTextContents(), ['SHIFT.md', 'GLOSSARY.md', 'BOARD.md'])
  assert.throws(() => run('records', 'letter.md'), /Unknown Shift record/)
  assert.deepEqual(
    run('records').map(row => row.name),
    await items.allTextContents(),
  )
  const root = new URL(url)
  const api = `${root.origin}/api/project/${root.searchParams.get('project')}/records`
  for (const name of ['USER.md', 'letter.md', '../terms.md', 'knowledge/traps.md', 'settings.toml']) {
    assert.equal((await fetch(`${api}?id=${encodeURIComponent(name)}`)).status, 400)
  }
  assert.equal((await fetch(`${api}?id=BOARD.md`, { method: 'POST' })).status, 405)
  await page.evaluate(id => sessionStorage.setItem('open-projects', JSON.stringify([[id, 'letter.md']])), root.searchParams.get('project'))
  await page.reload()
  await page.locator('.board').waitFor()
  assert.equal(await page.locator('[data-record="letter.md"]').count(), 0)
  assert.equal(await readFile(join(cwd, '.shift/letter.md'), 'utf8'), '## Next\n\nResume here')
})

test('built-in instructions separate startup profiles from the main guide without opening a project record', async t => {
  const { page, url, cwd } = await workspace(t)
  await writeFile(join(cwd, '.shift/USER.md'), 'Private decision')
  await writeFile(join(cwd, '.shift/letter.md'), 'Private letter')
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 3\nknowledge = "split"\n[docs]\ndirs = []\nshadow = ["docs"]\n')
  await page.goto(url)
  const nav = page.locator('[data-page=instructions]')
  const view = page.locator('#content')
  const choices = view.locator('[data-slot=select-trigger]')
  const choose = async (i, name) => {
    await choices.nth(i).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  assert.equal(await nav.innerText(), 'Инструкции')
  const response = page.waitForResponse(r => r.url().endsWith('/instructions'))
  await nav.click()
  const result = await response
  const preview = await result.json()
  assert.doesNotMatch(JSON.stringify(preview), /Private decision|Private letter/)
  assert.equal((await fetch(result.url(), { method: 'POST' })).status, 405)
  await view.locator('article h2', { hasText: 'Shift terms' }).waitFor()
  assert.equal(await nav.getAttribute('aria-current'), 'true')
  assert.equal(await nav.getAttribute('data-record'), null)
  assert.equal(await view.locator('[contenteditable=true],textarea:not([aria-hidden=true])').count(), 0)
  assert.match(await view.innerText(), /Shadow Docs builds the map/)
  await view.getByRole('button', { name: 'Исходный текст' }).click()
  const source = view.locator('pre')
  assert.equal(await source.textContent(), preview.main[3])
  await choose(0, 'Main · уровень 2')
  assert.match(await source.textContent(), /after="wait" only/)
  await choose(0, 'Worker · чтение')
  assert.equal(await source.textContent(), preview.worker.read)
  assert.doesNotMatch(await source.textContent(), /shift_guide|call shift with/)
  await page.setViewportSize({ width: 320, height: 620 })
  await view.getByText('По запросу', { exact: true }).click()
  assert.match(await view.innerText(), /только основному агенту/)
  assert.equal(await choices.first().innerText(), 'Main · уровень 2')
  assert.match(await source.textContent(), /after="wait" only/)
  await choose(0, 'Main · уровень 3')
  await choose(1, 'Знания')
  assert.match(await source.textContent(), /^Knowledge placement: split\./)
  assert.match(await source.textContent(), /runbook-<subject>/)
  const raw = view.getByRole('button', { name: 'Исходный текст' })
  await raw.click()
  const article = view.locator('article')
  assert.match(await article.innerText(), /runbook-<subject>\.md/)
  await choose(1, 'Решения пользователя')
  assert.match(await article.innerText(), /Until <observable outcome>/)
  await page.evaluate(() => (document.documentElement.style.fontSize = '32px'))
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
  await choose(1, 'Знания')
  await raw.click()
  assert.match(await source.textContent(), /runbook-<subject>\.md/)
  await page.getByRole('button', { name: 'English' }).click()
  assert.equal(await choices.last().innerText(), 'Knowledge')
  assert.equal(await nav.innerText(), 'Instructions')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await view.getByText('At startup', { exact: true }).click()
  assert.equal(await source.textContent(), preview.worker.read)
  await choose(0, 'Worker · shared edits')
  assert.match(await source.textContent(), /Use shift_record/)
  await page.reload()
  await view.locator('article h2', { hasText: 'Shift terms' }).waitFor()
  assert.equal(await nav.getAttribute('aria-current'), 'true')
  await page.route('**/instructions', route => route.fulfill({ status: 404, json: { error: 'Unknown project' } }))
  await page.reload()
  await view.getByText('Restart the Shift server for the new features.').waitFor()
})

test('owner navigation hides groups and keeps both directions of a legacy footnote', async t => {
  const { page, cwd, url } = await workspace(t)
  const owner = join(cwd, '.shift/USER.md')
  await writeFile(owner, '## [Other](docs/guide.md)\n\nText[^1]\n\n[^1]: Source')
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  await page.locator('article h2', { hasText: 'Other' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Other', exact: true }).count(), 0)
  await page.locator('article sup a').click()
  await page.locator('article li[data-focus]').waitFor()
  await page.locator('article li a').click()
  await page.locator('article sup a[data-focus]').waitFor()
  await writeFile(owner, '')
  await page.locator('[data-page=decisions]').click()
  await page.locator('article [name=record] p:has(br)').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Исходник', exact: true }).count(), 0)
  assert.equal(await page.locator('#content pre').count(), 0)
})

nodeTest(
  'a late move acknowledgement does not discard a concurrent create or roll back a move',
  {
    skip: !executablePath,
    timeout: 20000,
  },
  async t => {
    const { page, run, url } = await workspace(t)
    const row = run('case', 'create', 'First')
    await page.goto(url)
    await page.getByText(row.title).waitFor()
    const waiting = new Map()
    await page.route('**/cases*', async route => {
      const method = route.request().method()
      const gate = waiting.get(method)
      if (!gate) return route.continue()
      waiting.delete(method)
      const response = await route.fetch()
      gate.loaded()
      await gate.gated
      await route.fulfill({ response })
    })
    function holdResponse(method) {
      let release, loaded
      const gated = new Promise(resolve => {
        release = resolve
      })
      const ready = new Promise(resolve => {
        loaded = resolve
      })
      waiting.set(method, { loaded, gated })
      return { ready, release }
    }
    const move = holdResponse('POST')
    await page.locator('.card').dragTo(page.locator('[data-status=Done]'))
    await move.ready
    const pending = page.locator('.card[aria-busy=true]')
    await pending.waitFor()
    assert.equal(await pending.getAttribute('draggable'), 'false')
    assert.deepEqual(await page.locator('.column .count').allTextContents(), ['0', '1', '0', '0'])
    await page.getByRole('button', { name: 'Новое дело' }).click()
    await page.getByRole('textbox', { name: 'Название', exact: true }).fill('Second')
    const afterCreate = holdResponse('GET')
    await page.getByRole('button', { name: 'Создать', exact: true }).click()
    await afterCreate.ready
    move.release()
    await page.locator('[data-status=Done] .card').waitFor()
    afterCreate.release()
    await page.getByText('Second', { exact: true }).waitFor()
    run('case', 'edit', 'CASE-2', '--revision', '1', '--title', 'Renamed')
    const poll = holdResponse('GET')
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await poll.ready
    const hold = page.locator('[data-status=Hold]')
    await page.locator('[data-status=Done] .card').dragTo(hold)
    await hold.getByText(row.title).waitFor()
    poll.release()
    await page.getByText('Renamed', { exact: true }).waitFor()
    assert.ok(await hold.getByText(row.title).isVisible())
  },
)

test('ideas form one editable outline with keyboard entry, search and reversible removal', async t => {
  const { page, run, url } = await workspace(t)
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  const point = page.locator('[name=point]')
  const capture = page.locator('[name=idea]')
  const save = button('Сохранить')
  await page.locator('[data-page=ideas]').click()
  await capture.fill('Idea A')
  await capture.press('Enter')
  assert.ok(await point.evaluate(el => el === document.activeElement))
  await page.keyboard.insertText('First')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Second')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  assert.ok(await capture.evaluate(el => el === document.activeElement))
  await page.keyboard.insertText('Idea B')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Another')
  await page.locator('[data-page=cases]').click()
  await page
    .locator('#error')
    .getByText(/Сохраните/)
    .waitFor()
  assert.equal(await point.textContent(), 'Another')
  await point.press('Control+Enter')
  await page.locator('[data-idea="2"]').waitFor()
  await page.reload()
  const row = page.locator('[data-idea="1"]')
  await row.waitFor()
  assert.equal(await row.locator('h2').textContent(), 'Idea A')
  await row.getByText('First', { exact: true }).waitFor()
  await page.getByText('Another', { exact: true }).waitFor()
  await row.getByText('Second', { exact: true }).click()
  assert.ok(await point.evaluate(el => el === document.activeElement))
  await point.fill('Corrected second')
  await row.getByRole('button', { name: 'Убрать пункт' }).first().click()
  await button('Вернуть пункт').click()
  await row.getByRole('button', { name: 'Убрать пункт' }).first().click()
  await row.getByText('Idea A').click()
  await page.locator('[name=ideaText]').fill('Changed')
  await page.locator('[data-idea="2"]').getByRole('button', { name: 'Удалить группу' }).click()
  await button('Вернуть группу').click()
  await page.getByText('Another', { exact: true }).waitFor()
  let release
  const wait = new Promise(resolve => {
    release = resolve
  })
  await page.route(
    '**/ideas',
    async route => {
      await wait
      await route.continue()
    },
    { times: 1 },
  )
  await save.click()
  const search = page.locator('[name=ideaSearch]')
  await search.fill('seCOnd')
  release()
  await save.waitFor({ state: 'hidden' })
  assert.equal(await search.inputValue(), 'seCOnd')
  assert.ok(await search.evaluate(el => el === document.activeElement))
  assert.equal(await page.getByText('Idea B').count(), 0)
  await row.getByText('Corrected second').waitFor()
  assert.deepEqual(run('idea', 'show', '1').points, ['Corrected second'])
  assert.equal(await row.getByText('First').count(), 0)
  await search.fill('')
  await row.getByRole('button', { name: 'Удалить группу' }).click()
  await save.click()
  await row.waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByText('Idea B').waitFor()
  assert.equal(await row.count(), 0)
  assert.deepEqual(run('case', 'list'), [])
})

test('ideas keep existing Markdown and stable links when adding points with the mouse', async t => {
  const { page, url, cwd } = await workspace(t)
  const { ideas } = await import('../storage/ideas.mjs')
  const text = '## Legacy\n\nA **formatted** second paragraph'
  const first = await ideas(cwd, 'create', { text, points: ['> Existing'] })
  await page.goto(url)
  await page.locator('[data-page=ideas]').click()
  const row = page.locator(`[data-idea="${first.id}"]`)
  await row.locator('strong').waitFor()
  await row.getByRole('button', { name: 'Новый пункт…' }).click()
  await page.locator('[name=point]').fill('Another point')
  await page.locator('[name=idea]').fill('New heading')
  await page.getByRole('article').getByRole('button', { name: 'Новый пункт…' }).last().click()
  await page.locator('[name=point]').fill('First point')
  await page.setViewportSize({ width: 320, height: 720 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.locator('[data-idea="2"]').waitFor()
  await row.locator('blockquote').waitFor()
  assert.deepEqual(await ideas(cwd, 'list'), [
    { id: 2, revision: 1, text: 'New heading', points: ['First point'] },
    { ...first, revision: 2, points: ['> Existing', 'Another point'] },
  ])
})

test('a conflict on one idea preserves the whole draft for recovery', async t => {
  const { page, url, run } = await workspace(t)
  const idea = run('idea', 'create', 'Original', '--point', 'Keep me')
  await page.goto(url)
  await page.locator('[data-page=ideas]').click()
  await page.locator('[name=idea]').fill('Draft')
  await page.locator('[data-idea="1"] h2').click()
  await page.locator('[name=ideaText]').fill('Local')
  const remote = run('idea', 'item', String(idea.id), '1', 'Remote', '--revision', String(idea.revision))
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page
    .locator('#error')
    .getByText(/Идея изменилась/)
    .waitFor()
  assert.equal(await page.locator('[name=idea]').textContent(), 'Draft')
  assert.deepEqual(run('idea', 'list'), [remote])
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  await page.getByRole('button', { name: 'Не сохранять' }).click()
  await page.locator('[name=idea] p:has(br)').waitFor()
})

async function formatText(field, text, key) {
  await field.fill(text)
  await field.getByText(text, { exact: true }).dblclick()
  await field.press(key)
}

test('a card renders Markdown comments, formats, quotes, edits and deletes without losing field edits', async t => {
  const { page, run, url } = await workspace(t)
  const row = run('case', 'create', 'Case', '--description', '**Strong**')
  await page.goto(url)
  await page.locator('.card').click()
  const dialog = page.getByRole('dialog')
  const button = name => dialog.getByRole('button', { name, exact: true })
  const note = dialog.locator('[name=comment]')
  await dialog.locator('strong', { hasText: 'Strong' }).waitFor()
  assert.ok(!(await button('К проектам с черновиком').count()))
  assert.equal(await button('Текст').count(), 0)
  await formatText(note, 'Remark', 'Control+b')
  await dialog.locator('strong', { hasText: 'Remark' }).waitFor()
  await button('Добавить комментарий').click()
  await button('Ответить с цитатой').click()
  await note.locator('blockquote strong').waitFor()
  await note.press('Control+End')
  await page.keyboard.insertText('Answer')
  await note.press('Control+Enter')
  await dialog.locator('blockquote strong').waitFor()
  assert.equal(run('case', 'show', row.id).comments[1].text, '> **Remark**\n\nAnswer')
  await dialog.locator('[data-editable] strong', { hasText: 'Remark' }).first().click()
  assert.ok(await note.evaluate(el => el === document.activeElement))
  await formatText(note, 'Corrected', 'Control+i')
  await note.press('Control+b')
  await button('Сохранить комментарий').click()
  await dialog.locator('em', { hasText: 'Corrected' }).waitFor()
  page.once('dialog', d => d.accept())
  await button('Удалить комментарий').last().click()
  await dialog.locator('blockquote').waitFor({ state: 'hidden' })
  const description = dialog.locator('[name=description]')
  await description.fill('Updated')
  await description.getByText('Updated', { exact: true }).dblclick()
  await description.press('Control+b')
  await description.press('Control+Alt+2')
  await dialog.locator('h2', { hasText: 'Updated' }).waitFor()
  await button('Сохранить').click()
  await dialog.waitFor({ state: 'hidden' })
  const result = run('case', 'show', row.id)
  assert.equal(result.description, '## Updated')
  assert.equal(result.comments.length, 1)
  assert.equal(result.comments[0].text, '*Corrected*')
  assert.ok(result.comments[0].editedAt)
})

test('the card links a case to an epic, with navigation in both directions', async t => {
  const { page, run, url } = await workspace(t)
  const epic = run('case', 'create', 'Plan', '--kind', 'epic')
  await page.goto(url)
  await page.locator('.new-case').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('textarea[name=title]').fill('Part')
  await dialog.locator('[data-slot=select-trigger][aria-label="Замысел"]').click()
  await page.getByRole('option', { name: /Plan/ }).click()
  await dialog.getByRole('button', { name: 'Создать' }).click()
  await page.getByText('Part', { exact: true }).click()
  assert.equal(run('case', 'show', 'CASE-2').parent, epic.id)
  await page.getByRole('button', { name: 'Открыть замысел' }).click()
  await dialog.locator('[data-slot=dialog-title]', { hasText: 'Plan' }).waitFor()
  await dialog.getByRole('button', { name: /CASE-2/ }).click()
  await dialog.locator('[data-slot=dialog-title]', { hasText: 'Part' }).waitFor()
})

test('card columns scroll independently only when needed and keep Markdown criteria interactive', async t => {
  const { page, run, url } = await workspace(t)
  await page.setViewportSize({ width: 1366, height: 850 })
  const small = run('case', 'create', 'Short', '--criteria', '[ ] **Check**')
  const big = run('case', 'create', 'Large', '--kind', 'epic', '--description', 'Line\n\n'.repeat(65))
  for (let i = 0; i < 14; i++) run('case', 'create', `Child ${i}${' with a long title '.repeat(4)}`, '--parent', big.id)
  await page.goto(url)
  await page.getByText('Short', { exact: true }).click()
  const dialog = page.getByRole('dialog')
  const columns = dialog.locator('fieldset')
  await dialog.locator('li[data-item]').getByRole('checkbox').click()
  const overflow = el => el.scrollHeight - el.clientHeight
  assert.equal(await dialog.evaluate(overflow), 0)
  assert.deepEqual(await columns.evaluateAll(nodes => nodes.map(n => n.scrollHeight - n.clientHeight)), [0, 0])
  await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(run('case', 'show', small.id).criteria, '[x] **Check**')
  await page.getByText('Large', { exact: true }).click()
  await columns.first().waitFor()
  const before = await dialog.locator('[data-slot=dialog-title]').boundingBox()
  assert.equal(await dialog.evaluate(overflow), 0)
  for (const side of [columns.first(), columns.last()]) {
    assert.ok((await side.evaluate(overflow)) > 0)
    await side.evaluate(el => {
      el.scrollTop = 80
    })
    assert.equal(await side.evaluate(el => el.scrollTop), 80)
    assert.deepEqual(await dialog.locator('[data-slot=dialog-title]').boundingBox(), before)
  }
  assert.equal(await columns.first().evaluate(el => el.scrollTop), 80)
  await page.setViewportSize({ width: 320, height: 680 })
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
  const metadata = columns.last().locator('small').last()
  await metadata.scrollIntoViewIfNeeded()
  assert.ok(await metadata.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
})

test('posting a comment does not authorize replacing a concurrent title edit', async t => {
  const { page, run, url } = await workspace(t)
  const item = run('case', 'create', 'Race')
  await page.goto(url)
  await page.locator('.card').click()
  await page.locator('[data-slot=dialog-title] button').click()
  await page.locator('[name=title]').fill('Local')
  run('case', 'edit', item.id, '--revision', '1', '--title', 'Remote')
  await page.locator('[name=comment]').fill('Still applies')
  await page.getByRole('button', { name: 'Добавить комментарий' }).click()
  await page.getByText('Still applies', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.locator('#modal-error').waitFor()
  assert.equal(await page.locator('[name=title]').inputValue(), 'Local')
  const saved = run('case', 'show', item.id)
  assert.equal(saved.title, 'Remote')
  assert.equal(saved.comments[0].text, 'Still applies')
})

test('a legacy server keeps ordinary card editing and reports unavailable ideas', async t => {
  const { page, run, url } = await workspace(t)
  const row = run('case', 'create', 'Legacy')
  delete row.kind
  delete row.parent
  await page.route('**/cases?view=editor*', r => r.fulfill({ json: row }))
  await page.route('**/ideas', r => r.fulfill({ status: 404, json: { error: 'Unknown project' } }))
  await page.goto(url)
  await page.locator('.card').click()
  await page.locator('[data-slot=dialog-title] button').click()
  await page.locator('[name=title]').fill('Renamed')
  const posted = page.waitForRequest(req => req.method() === 'POST')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  assert.deepEqual((await posted).postDataJSON().input, { id: row.id, revision: row.revision, title: 'Renamed' })
  await page.getByText('Renamed', { exact: true }).waitFor()
  await page.locator('[data-page=ideas]').click()
  await page.getByText(/перезапустите сервер/).waitFor()
  await page.reload()
  await page.getByText(/перезапустите сервер/).waitFor()
  await page.locator('[data-page=cases]').click()
  await page.getByText('Renamed', { exact: true }).waitFor()
})

test('case lists add, check, reorder and remove individual items without editing Markdown', async t => {
  const { page, run, url } = await workspace(t)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url)
  await page.locator('.new-case').click()
  const dialog = page.getByRole('dialog')
  const action = name => dialog.getByRole('button', { name, exact: true })
  const checks = dialog.getByRole('list', { name: 'Критерии приемки' }).locator('li[data-item]')
  const decisions = dialog.getByRole('list', { name: 'Решения по делу' }).locator('li[data-item]')
  const grip = row => row.getByRole('button', { name: /Переместить пункт/ })
  const add = async (label, name, text) => {
    assert.equal(await action(label).count(), 0)
    const input = dialog.locator(`[name="${name}"]`)
    const placeholder = input.locator('li[data-placeholder]')
    await placeholder.locator('p').click()
    await page.keyboard.insertText(text)
    assert.ok(await input.evaluate(el => el === document.activeElement))
    assert.equal(await placeholder.count(), 1)
    await page.keyboard.press(text.includes('\n') ? 'Control+Enter' : 'Enter')
    assert.ok(await placeholder.evaluate(el => el.contains(window.getSelection().focusNode)))
  }
  await dialog.locator('textarea[name=title]').fill('Lists')
  await add('Добавить критерий', 'criteria', 'Same')
  await checks.first().getByRole('checkbox').click()
  await add('Добавить критерий', 'criteria', 'Same')
  await add('Добавить критерий', 'criteria', 'Another')
  await checks.first().hover()
  await dragWithGuide(page, grip(checks.first()), checks.last(), 'after')
  await checks.nth(1).getByText('Another', { exact: true }).waitFor()
  await checks.last().getByRole('checkbox', { checked: true }).waitFor()
  await checks.first().hover()
  await checks.first().getByRole('button', { name: 'Убрать пункт' }).click()
  await checks.first().getByRole('button', { name: 'Вернуть пункт' }).click()
  await checks.first().getByRole('button', { name: 'Убрать пункт' }).click()
  await checks.nth(1).hover()
  await checks.nth(1).locator('p').dblclick()
  await page.keyboard.insertText('First')
  await page.keyboard.press('Shift+Home')
  await page.keyboard.press('Control+b')
  await page.keyboard.press('Enter')
  await checks.nth(1).locator('strong').waitFor()
  await add('Добавить решение', 'decision', 'Earlier')
  await add('Добавить решение', 'decision', 'More\ncontext')
  await grip(decisions.last()).press('ArrowUp')
  await decisions.first().getByText('context', { exact: true }).waitFor()
  assert.equal(await decisions.getByRole('checkbox').count(), 0)
  await formatText(dialog.locator('[name=summary]'), 'Result', 'Control+b')
  await action('Создать').click()
  await dialog.waitFor({ state: 'hidden' })
  const created = run('case', 'show', 'CASE-1')
  assert.equal(created.criteria, '- [ ] **First**\n- [x] Same')
  assert.equal(created.decision, '- More\n  \n  context\n- Earlier')
  assert.equal(created.summary, '**Result**')
  await page.reload()
  await page.locator('.card .progress', { hasText: '1/2' }).click()
  await dialog.locator('strong', { hasText: 'Result' }).waitFor()
  await decisions.last().hover()
  await decisions.last().getByRole('button', { name: 'Убрать пункт' }).click()
  await decisions.first().locator('p').first().click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('Updated')
  await checks.first().getByRole('checkbox').click()
  await action('Сохранить').click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.card .progress', { hasText: '2/2' }).waitFor()
  assert.equal(run('case', 'show', 'CASE-1').decision, '- Updated')
  assert.deepEqual(errors, [])
})

test('case lists preserve older text and cancel blank or discarded items without changing the revision', async t => {
  const { page, run, url } = await workspace(t)
  const item = run('case', 'create', 'Legacy', '--criteria', '* [X] First\r\n\r\nSecond', '--decision', 'Intro\r\n\r\n- Nested')
  await page.goto(url)
  await page.locator('.card').click()
  const dialog = page.getByRole('dialog')
  const empty = dialog.locator('[name=criteria] li[data-placeholder] p')
  await empty.click()
  await page.keyboard.insertText('Cancel')
  await page.keyboard.press('Escape')
  await empty.click()
  await page.keyboard.insertText('Erase')
  await page.keyboard.press('Control+Shift+ArrowLeft')
  await page.keyboard.press('Backspace')
  assert.equal(await dialog.locator('li[data-placeholder]').count(), 2)
  assert.equal(await dialog.locator('[name=criteria] li[data-item]').count(), 2)
  const row = dialog.getByRole('list', { name: 'Решения по делу' }).locator('li[data-item]')
  assert.equal(await row.count(), 1)
  await row.hover()
  await row.getByText('Intro').dblclick()
  await page.keyboard.insertText('Changed')
  await page.keyboard.press('Escape')
  await row.getByText('Intro').waitFor()
  await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(run('case', 'show', item.id), item)
})

test('long titles and criteria wrap in place, checks do not duplicate text, and a discarded row is recoverable', async t => {
  const { page, run, url } = await workspace(t)
  const title = 'Test '.repeat(62).trim()
  const text = 'Long criterion '.repeat(12).trim()
  const item = run('case', 'create', title, '--criteria', `- [ ] **${text}**\nSecond`)
  await page.goto(url)
  await page.locator('[data-page=list]').click()
  const id = page.locator('.case-row small')
  assert.ok(await id.evaluate(el => el.clientHeight < 2 * parseFloat(getComputedStyle(el).lineHeight)))
  await id.click()
  const dialog = page.getByRole('dialog')
  const button = name => page.getByRole('button', { name, exact: true })
  const titleButton = dialog.locator('[data-slot=dialog-title] button')
  const box = await titleButton.boundingBox()
  const description = await dialog.locator('fieldset section').first().boundingBox()
  const aligned = rect => Math.abs(rect.x - description.x) < 1 && rect.x + rect.width <= description.x + description.width + 1
  assert.ok(aligned(box))
  assert.ok(
    await titleButton.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el.querySelector('span'))
      const prefix = el.querySelector('small').getBoundingClientRect()
      const rects = range.getClientRects()
      return (
        rects.length > 1 &&
        rects[0].top < prefix.bottom &&
        rects[0].left > prefix.right &&
        Array.from(rects).some(rect => rect.top > prefix.bottom && Math.abs(rect.left - prefix.left) < 1)
      )
    }),
  )
  await titleButton.click()
  const field = dialog.locator('[name=title]')
  const editBox = await field.boundingBox()
  assert.ok(aligned(editBox))
  assert.ok(Math.abs(editBox.height - box.height) < 2)
  assert.equal(await field.inputValue(), title)
  await field.fill('Revised')
  const row = dialog.locator('li[data-item]').first()
  for (let n = 0; n < 5; n++) {
    await row.getByRole('checkbox').click()
    assert.equal(await row.locator('p').textContent(), text)
  }
  await row.hover()
  await row.locator('p').click()
  assert.ok(await row.locator('p').evaluate(el => el.clientHeight > 40))
  await page.keyboard.press('Enter')
  await row.getByRole('button', { name: 'Убрать пункт' }).click()
  assert.ok(await row.getByRole('checkbox').isDisabled())
  await button('Закрыть').click()
  await button('Продолжить редактирование').click()
  await button('Вернуть пункт').click()
  assert.ok(await row.getByRole('checkbox').isChecked())
  assert.equal(await field.inputValue(), 'Revised')
  await button('Сохранить').click()
  await dialog.waitFor({ state: 'hidden' })
  const saved = run('case', 'show', item.id)
  assert.equal(saved.criteria, `- [x] **${text}**\nSecond`)
  assert.equal(saved.title, 'Revised')
})

test('idea search shares the first heading row on wide screens and keeps drafts reachable', async t => {
  const { page, run, url } = await workspace(t)
  run('idea', 'create', 'Planning', ...Array.from({ length: 40 }, (_, i) => ['--point', 'Note ' + i]).flat())
  await page.goto(url)
  await page.locator('[data-page=ideas]').click()
  const search = page.locator('[name=ideaSearch]')
  const heading = page.locator('[data-idea] h2').first()
  for (const width of [1406, 1280, 1024, 320]) {
    await page.setViewportSize({ width, height: 640 })
    const title = await heading.boundingBox()
    const field = await search.boundingBox()
    if (width >= 1280) {
      assert.ok(field.x > title.x + title.width)
      assert.ok(Math.abs(title.y - field.y) < 2)
    } else assert.ok(field.y + field.height < title.y)
    assert.ok(field.x + field.width <= width)
  }
  await page.setViewportSize({ width: 1406, height: 640 })
  await page.locator('[name=idea]').click()
  await page.keyboard.type('Draft')
  const save = page.getByRole('button', { name: 'Сохранить', exact: true })
  await save.waitFor()
  assert.ok(await page.evaluate(() => scrollY > 100))
  for (const item of [search, save]) {
    const box = await item.boundingBox()
    assert.ok(box.x > (await heading.boundingBox()).x + (await heading.boundingBox()).width)
    assert.ok(box.y >= 0 && box.y + box.height < 640)
  }
  await search.fill('Note 28')
  await page.getByText('Note 28', { exact: true }).waitFor()
  assert.ok(await page.locator('[name=idea]').getByText('Draft').isVisible())
})

test('the project prefix and idea search keep a thin visible focus ring in both themes', async t => {
  const { page, url } = await workspace(t)
  await page.goto(url)
  await page.locator('[data-page=ideas]').click()
  for (const dark of [false, true]) {
    if (dark) await page.locator('#theme button').last().click()
    for (const name of ['ideaSearch', 'prefix']) {
      if (name === 'prefix') await page.locator('#project-settings').press('Enter')
      const input = page.locator('input[name=' + name + ']')
      await input.focus()
      const ring = await input.evaluate(el => {
        const style = getComputedStyle(el)
        return [style.outlineWidth, style.outlineStyle, style.borderTopWidth, style.outlineColor === style.borderTopColor]
      })
      assert.deepEqual(ring, ['1px', 'solid', '1px', true])
      if (name === 'prefix') await page.keyboard.press('Escape')
    }
  }
})

test('project prefixes, multiple sources and epic membership work from either side of the board', async t => {
  const { page, run, url } = await workspace(t)
  const first = run('case', 'create', 'First', '--source', 'One\nTwo')
  const button = name => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  await page.goto(url)
  await button('Настройки проекта').click()
  await dialog.locator('[name=prefix]').fill('task')
  await button('Сохранить').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(run('case', 'prefix').prefix, 'TASK')
  await page.locator('.new-case').click()
  await dialog.locator('[name=title]').fill('Epic')
  const select = async (label, name) => {
    await dialog.locator(`[data-slot=select-trigger][aria-label="${label}"]`).click()
    await page.getByRole('option', { name }).click()
  }
  await select('Тип', 'Замысел')
  await dialog.getByText('Решения по замыслу').waitFor()
  assert.equal(await dialog.getByText('Критерии приемки').count(), 0)
  await select('Связать с делом', /CASE-1/)
  await button('Добавить источник').click()
  await dialog.locator('[name=source]').fill('https://example.org/issue')
  await dialog.locator('[name=source]').press('Enter')
  await button('Добавить источник').click()
  await dialog.locator('[name=source]').fill('Other')
  await button('Создать').click()
  await dialog.waitFor({ state: 'hidden' })
  const epic = run('case', 'show', 'TASK-2')
  assert.deepEqual(epic.sources, ['https://example.org/issue', 'Other'])
  assert.deepEqual(epic.children, [first.id])
  assert.equal(run('case', 'show', first.id).parent, epic.id)
  await page.getByText('Epic', { exact: true }).click()
  await dialog.getByRole('link', { name: 'https://example.org/issue' }).waitFor()
  assert.equal(await dialog.locator('[name=comment]').count(), 0)
  await button('Отвязать дело').click()
  await button('Сохранить').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(run('case', 'show', first.id).parent, '')
  await page.getByText('First', { exact: true }).click()
  await dialog.getByText('One Two', { exact: true }).click()
  const source = dialog.locator('[name=source]')
  assert.equal(await source.inputValue(), 'One\nTwo')
  await source.fill('Changed')
  await button('Закрыть').click()
  await button('Не сохранять').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(run('case', 'show', first.id).source, 'One\nTwo')
})

test('visual Markdown preserves unsupported blocks and their original source when another paragraph changes', async t => {
  const { page, run, url } = await workspace(t)
  const source = [
    '---',
    'description: Keep',
    '---',
    '',
    '## Report',
    '<!-- shift:summary Open this section. -->',
    '',
    'Before',
    '',
    'Reference[^x].',
    '',
    '[^x]: Keep this note.',
    '',
    '![Chart](./chart.png)',
    '',
    '| A | B |',
    '|---|---|',
    '| x | y |',
    '',
  ].join('\r\n')
  const row = run('case', 'create', 'Protected', `--description=${source}`)
  await page.goto(url)
  await page.locator('.card').click()
  const visual = page.locator('[contenteditable=true][name=description]')
  await visual.getByRole('heading', { name: 'Report' }).waitFor()
  await visual.locator('table').waitFor()
  assert.doesNotMatch(await visual.textContent(), /shift:summary|description: Keep|\[\^x\]/)
  const save = page.getByRole('button', { name: 'Сохранить', exact: true })
  await save.click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(run('case', 'show', row.id).revision, row.revision)
  await page.locator('.card').click()
  await visual.getByText('Before', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' changed')
  await save.click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(run('case', 'show', row.id).description, source.replace('Before', 'Before changed'))
})

test('visual Markdown adds blocks from the gutter and slash menu, reorders and undoes without editing source', async t => {
  const { page, run, url } = await workspace(t)
  const row = run('case', 'create', 'Visual', '--description', 'First')
  await page.goto(url)
  await page.locator('.card').click()
  const text = page.locator('[contenteditable=true][name=description]')
  const button = name => page.getByRole('button', { name, exact: true })
  await text.hover()
  await button('Добавить блок').first().click()
  await page.getByText('/h2', { exact: true }).waitFor()
  await button('Заголовок 2').click()
  await page.keyboard.insertText('Next')
  await text.locator('h2', { hasText: 'Next' }).waitFor()
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('/quote')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Quote')
  await text.locator('blockquote', { hasText: 'Quote' }).waitFor()
  await text.locator('h2').hover()
  await button('Действия с блоком').first().click()
  await button('Дублировать блок').click()
  assert.equal(await text.locator('h2').count(), 2)
  await page.keyboard.press('Control+z')
  assert.equal(await text.locator('h2').count(), 1)
  await text.locator('h2').hover()
  await dragWithGuide(page, button('Действия с блоком').first(), text.locator('p').first(), 'before')
  await text.locator('h2:first-child').waitFor()
  await button('Сохранить').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(run('case', 'show', row.id).description, '## Next\n\nFirst\n\n> Quote')
})

test('visual Markdown selection formats text and links to another case using its stable ID', async t => {
  const { page, run, url } = await workspace(t)
  run('case', 'create', 'Target')
  const item = run('case', 'create', 'Origin', '--description', 'Select')
  await page.goto(url)
  await page.getByText('Origin', { exact: true }).click()
  const text = page.locator('[contenteditable=true][name=description]')
  const button = name => page.getByRole('button', { name, exact: true })
  await text.getByText('Select').dblclick()
  await button('Полужирный').click()
  await text.locator('strong').waitFor()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('/case')
  await page.keyboard.press('Enter')
  await button('CASE-1 · Target').click()
  await text.getByRole('link', { name: 'CASE-1' }).waitFor()
  await button('Сохранить').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(run('case', 'show', item.id).description, '**Select**\n\n[CASE-1](#case/CASE-1)')
  await page.getByText('Origin', { exact: true }).click()
  await text.getByRole('link', { name: 'CASE-1' }).click()
  await page.locator('[data-slot=dialog-title]', { hasText: 'Target' }).waitFor()
})

test('document and list editors respect the same form locks and dispose their menus', async t => {
  const { page, run, url } = await workspace(t)
  const row = run('case', 'create', 'Input rules')
  await page.goto(url)
  await page.locator('.card').click()
  await page.locator('[name=description][contenteditable=true]').waitFor()
  assert.equal(await page.locator('.md-popup:popover-open').count(), 0)
  for (const name of ['description', 'criteria']) {
    const field = page.locator(`[name=${name}][contenteditable=true]`)
    await field.locator('p').first().click()
    await field.evaluate(el => {
      const group = el.closest('fieldset')
      const paste = text => {
        const data = new DataTransfer()
        data.setData('text/plain', text)
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }
      for (const attr of ['disabled', 'inert']) {
        group.setAttribute(attr, '')
        paste('Blocked\nSecond')
        group.removeAttribute(attr)
      }
      paste('Allowed')
    })
    await field.getByText('Allowed', { exact: true }).first().waitFor()
    assert.doesNotMatch(await field.innerText(), /Blocked|Second/)
  }
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.md-popup, .md-rail').count(), 0)
  const saved = run('case', 'show', row.id)
  assert.equal(saved.description, 'Allowed')
  assert.equal(saved.criteria, '- [ ] Allowed')
})

test('visual Markdown pastes a table, edits a cell and keeps raw HTML inert', async t => {
  const { page, run, url } = await workspace(t)
  const row = run('case', 'create', 'Grid')
  await page.goto(url)
  await page.locator('.card').click()
  const text = page.locator('[contenteditable=true][name=description]')
  await text.click()
  await text.evaluate(el => {
    const data = new DataTransfer()
    data.setData('text/plain', '| Name | Count |\n| --- | --- |\n| A | 1 |\n\n<img src="/bad.png">')
    data.setData('text/html', '<img src="/wrong.png">')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await text.locator('td').first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('B')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const saved = run('case', 'show', row.id).description
  assert.match(saved, /AB/)
  assert.ok(saved.includes('<img src="/bad.png">'))
  await page.locator('.card').click()
  await text.getByText('AB').waitFor()
  assert.equal(await text.locator('img').count(), 0)
})

test('visual Markdown formats short items and sends a formatted reply from the block editor', async t => {
  const { page, run, url } = await workspace(t)
  const item = run('case', 'create', 'Formatting')
  await page.goto(url)
  await page.locator('.card').click()
  const button = name => page.getByRole('button', { name, exact: true })
  await page.locator('[name=criteria] li[data-placeholder] p').click()
  await page.keyboard.insertText('Check')
  const criterion = page.locator('[name=criteria]')
  await criterion.getByText('Check', { exact: true }).dblclick()
  await button('Полужирный').click()
  await criterion.press('Enter')
  await page.locator('li[data-item] strong').waitFor()
  const note = page.locator('[contenteditable=true][name=comment]')
  await note.click()
  await page.keyboard.insertText('Note')
  await note.getByText('Note').dblclick()
  await button('Курсив').click()
  await note.press('Control+Enter')
  await button('Ответить с цитатой').click()
  await note.locator('blockquote em').waitFor()
  await page.keyboard.insertText('Reply')
  await note.press('Control+Enter')
  await page.locator('section blockquote em').waitFor()
  await button('Сохранить').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const saved = run('case', 'show', item.id)
  assert.equal(saved.criteria, '- [ ] **Check**')
  assert.equal(saved.comments[1].text, '> *Note*\n\nReply')
  await page.locator('[data-page=ideas]').click()
  const capture = page.locator('[name=idea]')
  await capture.fill('Idea')
  await capture.getByText('Idea', { exact: true }).dblclick()
  await button('Курсив').click()
  await capture.press('Control+Enter')
  await page.locator('[data-idea] em').waitFor()
})

test('visual Markdown uses English shortcuts in Russian, with a mapped section picker and literal code', async t => {
  const { page, run, url, cwd } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, 'docs/guide.md'), '## Rules\n\nSection body')
  await writeFile(
    join(cwd, '.shift/SHIFT.md'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n\n  - Rules\n<!-- /shift:docs -->\n',
  )
  const row = run('case', 'create', 'Links')
  await page.goto(url)
  await page.locator('.card').click()
  const text = page.locator('[contenteditable=true][name=description]')
  await text.click()
  await page.keyboard.insertText('/дело')
  assert.equal(await page.getByText('/case', { exact: true }).count(), 0)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('/section')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Rules · docs/guide.md' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/code')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/case')
  await text.locator('pre code', { hasText: '/case' }).waitFor()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const result = run('case', 'show', row.id)
  assert.match(result.description, /^\[Rules\]\(#doc\/docs%2Fguide.md\/Rules\)/)
  await page.locator('.card').click()
  await text.getByRole('link', { name: 'Rules' }).click()
  await page.getByText('Section body').waitFor()
})

test('workspace Markdown saves mapped files conditionally and validates the archived user record', async t => {
  const { cwd, url, run } = await workspace(t)
  const root = new URL(url)
  const api = section => `${root.origin}/api/project/${root.searchParams.get('project')}/${section}`
  const begin = section => fetch(`${api(section)}${section.includes('?') ? '&' : '?'}view=edit`)
  const save = (section, revision, text) =>
    fetch(api(section), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'replace', input: { revision, text } }),
    })
  await mkdir(join(cwd, 'docs'))
  const path = join(cwd, 'docs/guide.md')
  await writeFile(path, '## Original')
  const file = 'document?id=docs/guide.md'
  const first = await (await begin(file)).json()
  assert.equal(first.text, '## Original')
  await writeFile(path, '## External')
  assert.equal((await save(file, first.revision, '## Revised')).status, 409)
  assert.equal(await readFile(path, 'utf8'), '## External')
  const { revision } = await (await begin(file)).json()
  const results = await Promise.all(['One', 'Two'].map(name => save(file, revision, `## ${name}`)))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  if (process.platform !== 'win32') {
    await symlink(join(cwd, '.shift/board.md'), join(cwd, 'docs/link.md'))
    assert.equal((await begin('document?id=docs/link.md')).status, 400)
  }
  for (const id of ['.shift/board.md', '.shift/SHIFT.md', 'docs/../README.md', 'docs/missing.md']) {
    assert.equal((await begin(`document?id=${id}`)).status, 400)
  }
  const owner = await (await begin('decisions')).json()
  assert.equal((await save('decisions', owner.revision, '- Bad')).status, 400)
  const rule = '## Rules\n\n- Check before saving.\n  Permanent'
  assert.equal((await save('decisions', owner.revision, rule)).status, 200)
  assert.equal(run('decisions'), rule)
  await assert.rejects(readFile(join(cwd, '.shift/USER.md')), { code: 'ENOENT' })
  assert.equal((await save('decisions', owner.revision, 'none')).status, 409)
  assert.equal((await save('history', owner.revision, 'none')).status, 405)
})

// Draft and saved text share the same layout. Seeing the edited line alone
// cannot tell us that the server accepted the revision.
async function saveRecord(page) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && /\/(document|decisions)$/.test(new URL(r.url()).pathname)),
    page.locator('#content').getByRole('button', { name: 'Сохранить', exact: true }).click(),
  ])
  assert.equal(response.status(), 200)
  await page.locator('article:not([inert]) [name=record]').waitFor()
}

test('workspace Markdown edits a section in place, keeps drafts on conflict and saves user rules', async t => {
  const { page, url, cwd, run } = await workspace(t)
  const file = join(cwd, 'docs/guide.md')
  await mkdir(join(cwd, 'docs'))
  const map =
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n\n  - Rules\\\n    When to use them.\n<!-- /shift:docs -->\n'
  const original = '---\ndescription: Project\n---\n\n## Rules\n<!-- shift:summary Keep this. -->\n\nStart\n\n## Elsewhere\n\nKeep.'
  await writeFile(file, original)
  await writeFile(join(cwd, '.shift/SHIFT.md'), map)
  await writeFile(join(cwd, '.shift/USER.md'), '## Rules\n\n- First rule\n  Permanent\n- Next rule\n  Until tested')
  await page.goto(url)
  const button = name => page.locator('#content').getByRole('button', { name, exact: true })
  await page.locator('[data-page=map]').click()
  assert.equal(await button('Исходник').count(), 0)
  await button('Rules').click()
  assert.equal(await button('Изменить').count(), 0)
  const start = page.locator('article').getByText('Start', { exact: true })
  const box = await start.boundingBox()
  await page.mouse.move(box.x, box.y + 8)
  await page.mouse.down()
  await page.mouse.move(box.x + 35, box.y + 8, { steps: 5 })
  await page.mouse.up()
  assert.ok(await page.evaluate(() => window.getSelection().toString().includes('Sta')))
  assert.ok(await button('Сохранить').isDisabled())
  await start.click()
  const editor = page.locator('[contenteditable=true][name=record]')
  await editor.waitFor()
  assert.equal(await editor.evaluate(el => el === document.activeElement && window.getSelection().anchorNode.textContent === 'Start'), true)
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  await page.locator('article').getByText('Start updated').waitFor()
  const saved = original.replace('Start', 'Start updated')
  assert.equal(await readFile(file, 'utf8'), saved)
  await page.locator('article').getByText('Start updated').click()
  await editor.waitFor()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' Draft')
  await writeFile(file, 'External change')
  await button('Сохранить').click()
  await page.locator('[role=alert]:visible').waitFor()
  await editor.getByText('Start updated Draft').waitFor()
  assert.equal(await readFile(file, 'utf8'), 'External change')
  await button('Отмена').click()
  await page.getByRole('button', { name: 'Не сохранять', exact: true }).click()
  await page.locator('[data-page=decisions]').click()
  await page.locator('article li').first().click()
  await editor
    .locator('li')
    .first()
    .click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Home')
  await page.keyboard.insertText('Updated ')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'Updated' }).waitFor()
  assert.equal(run('decisions'), '## Rules\n\n- Updated First rule\n  Permanent\n- Next rule\n  Until tested')
})

test('workspace Markdown offers blocks in ideas and points, with fixed rows and no command menu in case lists', async t => {
  const { page, run, url } = await workspace(t)
  const item = run('case', 'create', 'List')
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  const write = async (name, command, text) => {
    const area = page.locator(`[name="${name}"][contenteditable=true]`)
    await area.click()
    await page.keyboard.type(command)
    await page.keyboard.press('Enter')
    await page.keyboard.insertText(text)
    return area
  }
  await page.locator('[data-page=ideas]').click()
  const capture = await write('idea', '/h2', 'Plan')
  await capture.locator('h2').waitFor()
  await capture.press('Control+Enter')
  await page.locator('[data-idea] h2').first().waitFor()
  await button('Новый пункт…').click()
  const point = await write('point', '/quote', 'Try it')
  await point.locator('blockquote').waitFor()
  await button('Сохранить').click()
  await page.locator('li blockquote', { hasText: 'Try it' }).waitFor()
  await page.locator('[data-page=cases]').click()
  await page.locator('.card').click()
  for (const [name, text] of [
    ['decision', '/quote'],
    ['criteria', '/case'],
  ]) {
    const placeholder = page.locator(`[name="${name}"] li[data-placeholder] p`)
    await placeholder.click()
    await page.keyboard.type(text)
    assert.equal(await page.locator('.md-popup:popover-open').count(), 0)
    assert.equal(await page.locator(`[data-list]:has([name="${name}"]) .md-rail`).count(), 0)
    await page.keyboard.press('Enter')
    await page.keyboard.type('Next')
    assert.equal(await placeholder.count(), 1)
  }
  await button('Сохранить').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const saved = run('case', 'show', item.id)
  assert.equal(saved.decision, '- /quote\n- Next')
  assert.equal(saved.criteria, '- [ ] /case\n- [ ] Next')
})

test('the journal separates reads from prepared context on open, back and refresh', async t => {
  const { page, url } = await workspace(t)
  const meta = { at: new Date().toISOString(), host: 'pi', role: 'main', session: 'example' }
  const rows = [
    { ...meta, id: 'c-1', doctrine: 'Legacy snapshot' },
    { ...meta, id: 'c-2', kind: 'prepared', doctrine: 'Current snapshot' },
    { ...meta, id: 'c-3', kind: 'read', path: 'docs/check.md', heading: 'Guide', text: 'Read result' },
  ]
  await page.route('**/contexts*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({ json: id ? rows.find(row => row.id === id) : rows })
  })
  await page.goto(url)
  const go = async key => {
    await page.locator(`[data-page=${key}]`).click()
    await page.locator(`[data-page=${key}][aria-current=true]`).waitFor()
  }
  const events = page.locator('.entry.context')
  await go('contexts')
  assert.equal(await events.count(), 2)
  assert.equal(await events.filter({ hasText: 'docs/check.md' }).count(), 0)
  await go('journal')
  assert.equal(await events.count(), 1)
  await events.filter({ hasText: 'docs/check.md' }).click()
  await page.locator('article', { hasText: 'Read result' }).waitFor()
  await page.locator('.back').click()
  await events.first().waitFor()
  assert.equal(await events.count(), 1)
  assert.equal(await page.locator('[data-page=journal]').getAttribute('aria-current'), 'true')
  rows.push({ ...meta, id: 'c-4', kind: 'read', path: 'docs/new.md' })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await events.filter({ hasText: 'docs/new.md' }).waitFor()
  assert.equal(await events.count(), 2)
  await go('contexts')
  await events.first().click()
  await page.locator('article', { hasText: 'Legacy snapshot' }).waitFor()
})

test('shift details expose the observed start only and keep references in the delivered letter', async t => {
  const { page, cwd, run, url } = await workspace(t)
  const { id: card } = run('case', 'create', 'From the delivered letter')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), request)
  const files = {
    'letter.md': 'Old letter',
    'board.md': 'Old board',
    'knowledge/traps-tools.md': 'Only in archive',
    'settings.toml': 'private settings',
  }
  const id = await call({ action: 'begin', key: 'one', about: 'Before', files })
  await call({ action: 'finish', id, state: 'complete', about: 'After', limit: 10, session: 'reader', wait: true })
  const continuation = [
    '<shift id="' + id + '">',
    'Work continues.',
    '',
    '<file path=".shift/BOARD.md">',
    '## Fresh board',
    '</file>',
    '',
    '<shifts>',
    '- Earlier description',
    '</shifts>',
    '',
    '<letter shift="' + id + '">',
    '## Next',
    '',
    '[Open case](#case/' + card + ')',
    '</letter>',
    '</shift>',
  ].join('\n')
  await call({
    action: 'context-put',
    kind: 'start',
    shift: id,
    initial: (await call({ action: 'read', id })).initial,
    host: 'pi',
    session: 'reader',
    role: 'main',
    source: 'shift-start',
    doctrine: 'Prepared instructions',
    files: '<file path=".shift/SHIFT.md">\n- knowledge/traps-tools.md\n</file>',
    continuation,
  })
  await page.goto(url)
  await page.locator('[data-page=history]').click()
  const pending = page.waitForResponse(r => r.url().endsWith('/history?id=' + id))
  await page.locator('.entry.shift').click()
  const data = await (await pending).json()
  assert.equal(data.start.continuation, continuation)
  assert.doesNotMatch(JSON.stringify(data), /Only in archive|Old board|Old letter|private settings/)
  const content = page.locator('#content')
  await content.getByText('Fresh board', { exact: true }).waitFor()
  assert.match(await content.innerText(), /Prepared instructions[\s\S]*knowledge\/traps-tools.md[\s\S]*Earlier description/)
  await content.getByText('Что подготовил Shift').waitFor()
  await content.getByText('Нет подтверждения доставки письма.').waitFor()
  await content.getByRole('button', { name: 'К продолжению' }).click()
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Продолжение после сдвига')
  await call({ action: 'received', id, session: 'reader', limit: 10 })
  await page.locator('[data-page=history]').click()
  await page.locator('.entry.shift').click()
  await content.getByText(/Адаптер подтвердил получение письма · reader/).waitFor()
  await content.getByText('Open case').click()
  await page.getByRole('dialog').getByText('From the delivered letter', { exact: true }).waitFor()
  assert.deepEqual((await call({ action: 'read', id })).files, files)
})

test('glossary fields look the same in SHIFT, session files, reads and retained shifts', async t => {
  const { page, url, cwd, run } = await workspace(t)
  const labels = ['Variants:', 'Means:', 'Avoid:', 'Where:', 'Unconfirmed:']
  const glossary = [
    '~~~',
    'Means: literal',
    '~~~',
    '## Stretch',
    'Variants: example',
    'Means:example',
    '  Avoid: old',
    'Where: example',
    'Unconfirmed: example',
  ].join('\r\n')
  const numbered = glossary
    .split('\r\n')
    .map((line, i) => `${i + 1} | ${line}`)
    .join('\r\n')
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 3\n[files]\nglossary = "terms.md"\n')
  await writeFile(join(cwd, 'terms.md'), glossary)
  const at = new Date().toISOString()
  const rows = [
    { id: 'c-1', role: 'main', files: `<file path=".shift/GLOSSARY.md">\n${glossary}\n</file>` },
    { id: 'c-2', role: 'worker', files: `<file path="terms.md">\n${glossary}\n</file>` },
    { id: 'c-3', role: 'main', kind: 'read', path: 'terms.md', text: glossary },
    { id: 'c-4', role: 'worker', kind: 'read', path: 'old.md', glossaryPath: 'old.md', text: numbered },
    { id: 'c-5', role: 'main', kind: 'read', path: 'GLOSSARY.md', text: glossary },
    { id: 'c-7', role: 'main', kind: 'read', path: 'terms.md', text: `d-828e5463-5316-4223-b7e0-07d680d35884\n${numbered}` },
    { id: 'c-6', role: 'main', glossaryPath: 'other.md', files: `<file path="terms.md">\n${glossary}\n</file>` },
  ].map(row => ({ at, host: 'pi', session: row.id, ...row }))
  await page.route('**/contexts*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({ json: id ? rows.find(row => row.id === id) : rows })
  })
  const shift = { id: 's-1', about: 'Saved shift', start: { ...rows[0], doctrine: 'Instructions', continuation: 'Means: plain text' } }
  await page.route('**/history*', route => route.fulfill({ json: route.request().url().includes('?') ? shift : [shift] }))
  await page.goto(url)
  await page.locator('[data-record="GLOSSARY.md"]').click()
  const fields = page.locator('#content article p > strong:first-child')
  await fields.first().waitFor()
  assert.deepEqual(await fields.allTextContents(), labels)
  assert.equal(run('glossary'), glossary)
  assert.equal((await page.locator('#content article pre').textContent()).trim(), 'Means: literal')
  await page.locator('[data-page=contexts]').click()
  await page.locator('.entry.context', { hasText: 'c-1' }).waitFor()
  await rm(join(cwd, 'terms.md'))
  await page.goto(url)
  for (const row of rows) {
    await page.locator(`[data-page=${row.kind === 'read' ? 'journal' : 'contexts'}]`).click()
    await page.locator('.entry.context', { hasText: row.id }).click()
    await page.locator('#content article', { hasText: 'Stretch' }).waitFor()
    assert.deepEqual(await fields.allTextContents(), ['c-5', 'c-6'].includes(row.id) ? [] : labels)
    if (row.text?.endsWith(numbered)) {
      assert.equal(await fields.nth(1).locator('..').textContent(), '6 | Means: example')
      assert.equal((await page.locator('#content article pre').textContent()).trim(), '1 | ~~~\n2 | Means: literal\n3 | ~~~')
    }
  }
  await page.locator('[data-page=history]').click()
  await page.locator('.entry.shift').click()
  await page.locator('#content article', { hasText: 'Means: plain text' }).waitFor()
  assert.equal(await page.locator('#content h3', { hasText: /^GLOSSARY\.md$/ }).count(), 1)
  assert.deepEqual(await fields.allTextContents(), labels)
})

test('workspace Markdown shows immutable context and saved files without source controls', async t => {
  const { page, url } = await workspace(t)
  const context = '<file path=".shift/USER.md">\n## Inside\n\n**Text**\n</file>'
  const snap = {
    id: 'c-1',
    at: new Date().toISOString(),
    host: 'pi',
    role: 'worker',
    source: 'prompt',
    session: 'session',
    doctrine: '<shift note="worker instructions">\nFollow the project rules.\n</shift>',
    files: [context, '<file path="docs/terms.md">\n# Glossary\n</file>'].join('\n\n'),
  }
  const about = '---\ndescription: A saved shift\nat: 2026-12-01T12:30:00Z\ntokens: 162K → 8K\nsession: demo-main\n---\n'
  const board = '## Status\n\n- **Done**'
  await page.route('**/contexts*', route => route.fulfill({ json: route.request().url().includes('?') ? snap : [snap] }))
  await page.route('**/history*', route =>
    route.fulfill({
      json: route.request().url().includes('?')
        ? { about, start: { ...snap, continuation: [board, '# Letter'].join('\n\n') } }
        : [
            { id: 's-1', about },
            { id: 's-0', about: 'Earlier shift' },
          ],
    }),
  )
  await page.goto(url)
  const controls = page.locator('#content')
  const button = name => controls.getByRole('button', { name, exact: true })
  await page.locator('[data-page=contexts]').click()
  await page.locator('.entry.context').click()
  await controls.locator('article', { hasText: 'Follow the project rules.' }).waitFor()
  await controls.locator('article strong', { hasText: 'Text' }).waitFor()
  await controls.locator('article h1', { hasText: 'Glossary' }).waitFor()
  assert.deepEqual(await controls.locator(':scope > h3').allTextContents(), ['Инструкция', 'USER.md', 'docs/terms.md'])
  assert.equal(await controls.locator('article').count(), 3)
  assert.equal(await button('Изменить').count(), 0)
  assert.equal(await button('Исходник').count(), 0)
  await page.locator('[data-page=history]').click()
  const row = page.locator('.entry.shift', { hasText: 'A saved shift' })
  assert.doesNotMatch(await row.textContent(), /description:|---/)
  await page.locator('.entry.shift', { hasText: 'Earlier shift' }).waitFor()
  await row.click()
  await controls.getByText('A saved shift', { exact: true }).waitFor()
  await controls.getByText(/162K → 8K/).waitFor()
  assert.equal(await controls.locator('article:empty').count(), 0)
  await controls.locator('article strong', { hasText: 'Done' }).waitFor()
  assert.equal(await button('Изменить').count(), 0)
  assert.equal(await button('Исходник').count(), 0)
  await controls.locator('article h1', { hasText: 'Letter' }).waitFor()
})

test('empty editors keep block controls beside the first line and reachable before any pointer move', async t => {
  const { page, url } = await workspace(t)
  await page.goto(url)
  const check = async name => {
    const field = page.locator(`[contenteditable=true][name=${name}]`)
    await field.focus()
    const plus = field.locator('..').locator('.md-rail button').first()
    const box = await field.boundingBox()
    const button = await plus.boundingBox()
    assert.ok(Math.abs(button.y - box.y) < 3, `${name} line at ${box.y} and controls at ${button.y}`)
    await page.mouse.move(box.x + 25, box.y + 10)
    await page.mouse.move(button.x + 8, button.y + 10, { steps: 12 })
    assert.equal(await plus.evaluate(node => getComputedStyle(node.parentElement).opacity), '1')
    await page.mouse.down()
    await page.mouse.up()
    await page.locator('.md-popup:popover-open input').waitFor()
    await page.keyboard.press('Escape')
  }
  await page.locator('[data-page=ideas]').click()
  await check('idea')
  await page.locator('[data-page=cases]').click()
  await page.locator('.new-case').click()
  await check('description')
  await check('summary')
})

test('editor hints leave the caret clear even when the task checkbox changes width', async t => {
  const { page, url } = await workspace(t)
  await page.goto(url)
  await page.locator('.new-case').click()
  await page.locator('[name=criteria] input').evaluate(el => {
    el.style.width = '24px'
  })
  for (const name of ['description', 'criteria', 'decision', 'summary']) {
    const line = page.locator(`[name=${name}] p`)
    await line.click()
    const gap = await line.evaluate(el => {
      const hint = getComputedStyle(el, '::before')
      if (hint.content === 'none') return 0
      const caret = document.createRange()
      caret.selectNode(el.querySelector('br'))
      return el.getBoundingClientRect().left + parseFloat(hint.left) - caret.getBoundingClientRect().left
    })
    assert.ok(gap >= 2 && gap <= 5, `${name} hint gap: ${gap}px`)
  }
})

test('continue after a code block without Enter and send a task list comment with the button', async t => {
  const { page, run, url } = await workspace(t)
  const description = 'Before\n\n```js\nexample()\n```'
  const row = run('case', 'create', 'Continue', '--description', description, '--summary', 'Ready')
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  const append = page.locator('[name=description] ~ button')
  await page.locator('.card').click()
  await append.click()
  await button('Закрыть').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(run('case', 'show', row.id), row)
  await page.locator('.card').click()
  await append.click()
  await page.keyboard.insertText('After')
  await page.locator('[name=description] > p', { hasText: 'After' }).waitFor()
  const note = page.locator('[name=comment]')
  await note.click()
  await page.keyboard.type('/task')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Check')
  await note.getByRole('checkbox').click()
  await button('Добавить комментарий').click()
  await button('Ответить с цитатой').waitFor()
  await button('Сохранить').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const saved = run('case', 'show', row.id)
  assert.equal(saved.description, `${description}\n\nAfter`)
  assert.equal(saved.comments[0].text, '- [x] Check')
})

test('a new OWNER bullet with a hard break keeps the duration of both decisions', async t => {
  const { page, run, cwd, url } = await workspace(t)
  const initial = '# Owner\n\n## Policy\n\n- Existing rule\n  Until merged'
  await writeFile(join(cwd, '.shift/USER.md'), initial)
  await page.goto(url)
  await page.locator('[data-page=temporary]').click()
  await page.locator('article li').click()
  const editor = page.locator('[name=record]')
  await editor.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Another rule')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.insertText('reviewed')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'Another rule' }).waitFor()
  assert.equal(run('decisions'), `${initial}\n- Another rule\n  Until reviewed`)
})

test('block actions align with the first line of headings, nested content and the continuation hint', async t => {
  const { page, run, url } = await workspace(t)
  const description = [
    '# Title',
    `## ${'Long heading '.repeat(16)}`,
    'Text',
    '> Quote',
    '- [ ] Item',
    '| Table |\n| --- |\n| Body |',
    '```\nCode\n```',
  ].join('\n\n')
  run('case', 'create', 'Align', '--description', description)
  await page.goto(url)
  await page.locator('.card').click()
  const editor = page.locator('[name=description]')
  const controls = editor.locator('..').locator('.md-rail button:visible')
  for (const selector of ['h1', 'h2', '> p', 'blockquote p', 'li p', 'th p', 'pre code', '~ button']) {
    const line = page.locator(`[name=description] ${selector}`).first()
    await line.hover({ position: { x: 4, y: 6 } })
    const center = await line.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const rect = range.getClientRects()[0]
      return rect.top + rect.height / 2
    })
    const offsets = await controls.evaluateAll(
      (buttons, center) =>
        buttons.map(b => {
          const box = b.querySelector('svg').getBoundingClientRect()
          return box.top + box.height / 2 - center
        }),
      center,
    )
    assert.equal(offsets.length, selector === '~ button' ? 1 : 2)
    assert.ok(
      offsets.every(offset => Math.abs(offset) < 1),
      `${selector} offsets ${offsets}`,
    )
  }
  await controls.first().click()
  await page.getByRole('button', { name: 'Заголовок 2', exact: true }).click()
  await page.keyboard.insertText('At the end')
  await editor.locator('h2:last-child', { hasText: 'At the end' }).waitFor()
})

test('idea references align block actions with the underlined first line', async t => {
  const { page, run, url } = await workspace(t)
  run('case', 'create', 'Idea link')
  await page.route('**/ideas', route => route.fulfill({ json: [{ id: 1, text: 'тест' }] }))
  await page.goto(url)
  await page.locator('.card').click()
  const field = page.locator('[name=description]')
  await field.click()
  for (const command of ['/idea', '/ideas']) {
    await page.keyboard.insertText(command)
    await field.press('Enter')
    await page.locator('.md-popup:popover-open').getByRole('button', { name: 'тест' }).click()
    const link = field.locator('a[href="#idea/1"]')
    await link.hover()
    assert.equal(await field.textContent(), 'тест')
    const offsets = await link.evaluate(node => {
      const line = node.getClientRects()[0]
      const center = line.top + (line.height + Number.parseFloat(getComputedStyle(node).textUnderlineOffset)) / 2
      return Array.from(node.closest('[role=textbox]').parentElement.querySelectorAll('.md-rail svg'), svg => {
        const box = svg.getBoundingClientRect()
        return box.top + box.height / 2 - center
      })
    })
    assert.equal(offsets.length, 2)
    assert.ok(offsets.every(value => Math.abs(value) < 1))
    await field.fill('')
  }
})

test('command lists scroll inside the frame and stop at the last command', async t => {
  const { page, url } = await workspace(t)
  await page.goto(url)
  await page.locator('.new-case').click()
  const editor = page.locator('[name=description]')
  const panel = page.locator('.md-popup:popover-open')
  for (const mode of ['search', 'slash']) {
    if (mode === 'search') {
      await editor.hover()
      await editor.locator('..').locator('.md-rail button').first().click()
    } else {
      await editor.click()
      await page.keyboard.type('/')
    }
    const list = panel.locator('> div')
    await list.hover()
    await page.mouse.wheel(0, 1600)
    await page.waitForFunction(() => {
      const entries = document.querySelector('.md-popup:popover-open > div')
      return entries && entries.scrollHeight - entries.clientHeight - entries.scrollTop < 1
    })
    const last = list.locator('button').last()
    assert.equal(await last.locator('code').textContent(), '/idea')
    await last.hover()
    const frame = await panel.boundingBox()
    const entries = await list.boundingBox()
    const item = await last.boundingBox()
    assert.ok(Math.abs(entries.y + entries.height - item.y - item.height) < 1)
    assert.ok(frame.y + frame.height - entries.y - entries.height >= 5)
    await page.mouse.move(frame.x + 50, frame.y + frame.height - 2)
    assert.ok(await panel.isVisible())
    await page.keyboard.press('ArrowUp')
    assert.equal(await last.getAttribute('data-current'), '')
    await page.keyboard.press('ArrowDown')
    const first = await list.locator('button').first().boundingBox()
    assert.ok(Math.abs(first.y - entries.y) < 1)
    await page.keyboard.press('Escape')
  }
})

test('erasing decision text never demotes a group or merges its rules', async t => {
  const { page, run, cwd, url } = await workspace(t)
  const source = '# Owner\n\n## Language\n\n- One\n  Permanent main\n- Two\n  Permanent main\n\n## Deploy\n\n- Verify\n  Until done'
  await writeFile(join(cwd, '.shift/USER.md'), source)
  await page.goto(url)
  const doc = page.locator('[name=record]')
  const press = key => page.keyboard.press(key)
  const atStart = async row => {
    await row.click({ position: { x: 1, y: 10 } })
    assert.equal(await row.evaluate(() => window.getSelection().anchorOffset), 0)
    await press('Backspace')
  }
  const erase = async (row, value) => {
    await row.click()
    await press('End')
    for (let i = 0; i < value.length; i++) await press('Backspace')
    await press('Backspace')
    await press('Delete')
  }
  for (const [section, name] of [
    ['decisions', 'Language'],
    ['temporary', 'Deploy'],
  ]) {
    await page.locator(`[data-page=${section}]`).click()
    const title = page.locator(`[data-owner=${section === 'temporary' ? 'temporary' : 'permanent'}] h2`)
    await erase(title, name)
    assert.equal(await title.count(), 1)
    assert.equal(await title.textContent(), '')
    const blocked = await title.evaluate(
      element =>
        !element.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' })),
    )
    assert.ok(blocked)
    if (section === 'decisions') {
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await page.locator('[role=alert]', { hasText: 'Введите название группы' }).waitFor()
      assert.equal(run('decisions'), source)
      await page.locator('[name=record]:focus').waitFor()
      assert.ok(await title.evaluate(node => node.contains(window.getSelection().anchorNode)))
    }
    await page.keyboard.insertText(`${name} revised`)
    await atStart(title)
    await press('End')
    await press('Delete')
    assert.equal(await title.count(), 1)
    const rule = doc.locator('li p').first()
    await atStart(rule)
    if (section === 'decisions') {
      await erase(rule, 'One')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await page.locator('[role=alert]', { hasText: 'Напишите правило' }).waitFor()
      assert.equal(run('decisions'), source)
      await page.locator('[name=record]:focus').waitFor()
      assert.ok(await rule.evaluate(node => node.contains(window.getSelection().anchorNode)))
      await page.keyboard.insertText('First')
      assert.equal(await doc.locator('li').count(), 2)
      assert.equal(await title.locator('[aria-haspopup=listbox]').textContent(), 'main')
    }
    await saveRecord(page)
  }
  assert.equal(run('decisions'), source.replace('Language', 'Language revised').replace('Deploy', 'Deploy revised').replace('One', 'First'))
})

test('empty case rows and idea headings keep their outer structure on repeated deletion', async t => {
  const { page, run, url } = await workspace(t)
  run('idea', 'create', 'Group', '--point', 'Point')
  run('case', 'create', 'Card', '--criteria', '- [x] Check', '--decision', 'Rule')
  await page.goto(url)
  const replace = async (target, value) => {
    const text = await target.textContent()
    await target.click()
    await page.keyboard.press('End')
    for (let i = 0; i <= text.length; i++) await page.keyboard.press('Backspace')
    await page.keyboard.press('Delete')
    await page.keyboard.insertText(value)
  }
  await page.locator('[data-page=ideas]').click()
  await replace(page.locator('[data-idea] h2').getByText('Group', { exact: true }), 'New group')
  await replace(page.locator('[data-idea] li').getByText('Point', { exact: true }), 'New point')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.locator('[data-idea] h2').getByText('New group', { exact: true }).waitFor()
  await page.locator('[data-idea] li').getByText('New point', { exact: true }).waitFor()
  await page.locator('[data-page=cases]').click()
  await page.locator('.card').click()
  for (const field of ['criteria', 'decision']) {
    const list = page.locator(`[name=${field}]`)
    await replace(list.locator('li[data-item] p'), 'Replacement')
    assert.equal(await list.locator('li[data-item] p').textContent(), 'Replacement')
    assert.equal(await list.locator('li[data-placeholder]').count(), 1)
  }
  assert.ok(await page.locator('[name=criteria] li[data-item] input').isChecked())
})

test('owner navigation shows two pages and both block menus offer only group and rule', async t => {
  const { page, run, cwd, url } = await workspace(t)
  const initial = '# Решения\n\n## Работа с делами\n\n- Сохранить итог.\n  Permanent'
  await writeFile(join(cwd, '.shift/USER.md'), initial)
  await page.goto(url)
  const permanent = page.locator('[data-page=decisions]')
  await permanent.click()
  assert.deepEqual(await permanent.locator('..').locator('button').allTextContents(), ['Постоянные', 'Временные'])
  await page.locator('article li').click()
  const editor = page.locator('[name=record]')
  await editor.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  const menu = page.locator('.md-popup:visible code')
  await menu.first().waitFor()
  assert.deepEqual(await menu.allTextContents(), ['/h2', '/bullet'])
  await page.keyboard.type('h2')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Тест')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/bullet')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('проверка')
  await page.locator('#content .md-rail button').first().click()
  await menu.first().waitFor()
  assert.deepEqual(await menu.allTextContents(), ['/h2', '/bullet'])
  await page.keyboard.press('Escape')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'проверка' }).waitFor()
  assert.equal(run('decisions'), `${initial}\n\n## Тест\n\n- проверка\n  Permanent`)
  assert.doesNotMatch(await page.locator('article').textContent(), /Permanent/)
})

test('user decisions infer the duration, edit a condition and preserve a concurrent CLI change', async t => {
  const { page, run, cwd, url } = await workspace(t)
  await writeFile(join(cwd, '.shift/USER.md'), 'none')
  await page.goto(url)
  const editor = page.locator('[name=record]')
  const button = name => page.getByRole('button', { name, exact: true })
  await page.locator('[data-page=temporary]').click()
  await page.locator('article').click()
  await editor.click()
  await page.keyboard.insertText('Второе')
  await button('Сохранить').click()
  await page.locator('[role=alert]', { hasText: 'Второе' }).waitFor()
  assert.equal(run('decisions'), 'none')
  await button('Когда правило перестанет действовать?').click()
  await page.keyboard.insertText('готово')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'Второе' }).waitFor()
  assert.equal(run('decisions'), '- Второе\n  Until готово')
  await page.locator('article li').click()
  await editor.press('Control+End')
  await page.keyboard.insertText(' к показу')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'к показу' }).waitFor()
  assert.equal(run('decisions'), '- Второе\n  Until готово к показу')
  await page.locator('[data-page=decisions]').click()
  await page.locator('[data-page=decisions][aria-current=true]').waitFor()
  await page.locator('article [name=record] p:has(br)').click()
  await editor.click()
  await page.keyboard.insertText('Первое')
  await button('Напишите новое правило…').click()
  await page.keyboard.insertText('Еще одно')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'Первое' }).waitFor()
  assert.equal(run('decisions', 'permanent'), '- Первое\n- Еще одно')
  await page.locator('article li').first().click()
  await editor.press('Control+End')
  await page.keyboard.insertText(' правка')
  run('decisions', 'temporary', 'CLI', '--group', 'Deploy', '--until', 'done')
  await button('Сохранить').click()
  await page.locator('[role=alert]:visible').waitFor()
  await editor.getByText(/правка/).waitFor()
  assert.match(run('decisions', 'temporary'), /Until done/)
  assert.doesNotMatch(run('decisions'), /правка/)
})

test('a grouped owner edit keeps linked tasks, formatted conditions and the other category', async t => {
  const { page, cwd, url, run } = await workspace(t)
  const initial =
    '# Owner\r\n\r\n## [Deploy](docs/deploy.md)\r\n\r\n- First\r\n  [tasks CASE-5] · Permanent\r\n- **Second**\r\n  [tasks CASE-2, CASE-3] · Until `done`\r\n'
  await writeFile(join(cwd, '.shift/USER.md'), initial)
  await page.goto(url)
  await page.locator('[data-page=temporary]').click()
  await page.locator('article li').click()
  const editor = page.locator('[name=record]')
  await editor.press('Control+End')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.insertText('now')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'now' }).waitFor()
  assert.equal(run('decisions'), initial.replace('`done`', '`done` now'))
  await page.locator('[data-page=decisions]').click()
  await page.locator('article li', { hasText: 'First' }).click()
  await editor.press('Control+End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  await page.locator('article li', { hasText: 'updated' }).waitFor()
  assert.equal(run('decisions'), initial.replace('`done`', '`done` now').replace('First', 'First updated'))
})

test('owner headings and rules keep their positions when editing starts', async t => {
  const { page, cwd, url } = await workspace(t)
  await writeFile(join(cwd, '.shift/USER.md'), '## First\n\n- First rule\n  Permanent\n\n## Second\n\n- Second rule\n  Permanent')
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const positions = () =>
    page.locator('#content h2, #content li').evaluateAll(nodes =>
      nodes.map(node => {
        const range = document.createRange()
        range.selectNodeContents(node.querySelector('p') ?? node)
        const { x, y } = range.getBoundingClientRect()
        return [x, y]
      }),
    )
  await page.locator('#content li').last().waitFor()
  const before = await positions()
  await page.locator('#content li').last().click()
  await page.locator('[name=record]:focus').waitFor()
  assert.deepEqual(await positions(), before)
})

async function textOrigin(locator) {
  return locator.evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode())
    const { x, y } = range.getClientRects()[0]
    return [x, y]
  })
}

test('idea, point and comment stay under the pointer on entry', async t => {
  const { page, url, run } = await workspace(t)
  const item = run('case', 'create', 'Case')
  run('case', 'comment', item.id, '**Remark**')
  await page.goto(url)
  await page.locator('[data-page=ideas]').click()
  await page.locator('[name=idea]').fill('Idea A')
  await page.locator('[name=idea]').press('Control+Enter')
  const positions = []
  const before = []
  const track = async (read, edit) => {
    before.push(await textOrigin(read))
    await read.click()
    positions.push(await textOrigin(edit))
  }
  await track(page.locator('[data-idea]').getByText('Idea A', { exact: true }), page.locator('[name=ideaText] p'))
  await page.getByRole('button', { name: 'Новый пункт…' }).click()
  await page.locator('[name=point]').fill('Record')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await track(page.locator('[data-editable]').getByText('Record', { exact: true }), page.locator('[name=point] p'))
  await page.locator('[data-page=cases]').click()
  await page.locator('.card').click()
  await track(page.locator('[data-editable] strong'), page.locator('[name=comment] strong'))
  assert.deepEqual(positions, before)
})

test('long titles and multiline source tags keep their bounds on click', async t => {
  const { page, url, run } = await workspace(t)
  run(
    'case',
    'create',
    'Long title that wraps over multiple lines '.repeat(3),
    '--source',
    'First\nSecond phrase which wraps in a narrow column and ends here',
  )
  await page.goto(url)
  await page.locator('.card').click()
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 })
    const title = page.locator('[data-title]')
    const bounds = () => Promise.all([title.boundingBox(), textOrigin(title.locator('small'))])
    const original = await bounds()
    await title.locator('button').click()
    assert.deepEqual(await bounds(), original)
    await page.locator('[name=title]').press('Escape')
    const source = page.locator('#overlay section[data-editable]', { hasText: 'Second phrase' })
    await source.scrollIntoViewIfNeeded()
    const before = await source.boundingBox()
    await source.click()
    const editor = page.locator('[name=source]')
    assert.deepEqual(await editor.boundingBox(), before)
    await editor.press('Escape')
  }
})

test('the visual document keeps text in place and follows protected footnotes both ways', async t => {
  const { page, cwd, url } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  const file = join(cwd, 'docs/guide.md')
  const source = '## Guide\n\nOpening\n\nText[^1]\n\n[^1]: Source'
  await writeFile(file, source)
  await writeFile(join(cwd, '.shift/SHIFT.md'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('#content button', { hasText: 'docs/guide.md' }).click()
  const text = page.locator('article p', { hasText: 'Opening' })
  const original = await textOrigin(text)
  await text.click()
  assert.deepEqual(await textOrigin(text), original)
  await page.locator('article sup a').click()
  await page.locator('article [data-focus] a[data-footnote-backref]').click()
  await page.locator('article [data-focus] sup a').waitFor()
  await text.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' edit')
  await saveRecord(page)
  await page.locator('article sup a').waitFor()
  assert.equal(await readFile(file, 'utf8'), source.replace('Opening', 'Opening edit'))
})

test('dirty cards guard reload and older servers cannot corrupt multiple sources', async t => {
  const { page, url, run } = await workspace(t)
  const row = run('case', 'create', 'Legacy tags', '--source', 'First', '--source', 'Second')
  await page.route('**/cases?view=editor*', route => route.fulfill({ json: row }))
  await page.goto(url)
  await page.locator('.card').click()
  await page.getByText('Second', { exact: true }).click()
  assert.equal(await page.locator('[name=source]').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Убрать источник' }).count(), 0)
  const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  assert.equal(await canLeave(), true)
  await page.locator('[name=description]').fill('Local draft')
  assert.equal(await canLeave(), false)
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await canLeave(), true)
  assert.deepEqual(run('case', 'show', row.id).sources, row.sources)
})

test('generated contents and annotations stay locked while heading edits rebuild the contents', async t => {
  const { page, url, cwd } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 3\n[docs]\ndirs = ["docs"]\ntoc = true\n')
  const file = join(cwd, 'docs/guide.md')
  const source = [
    '---',
    'description: Example',
    '---',
    '',
    '# Guide',
    '',
    '<!-- toc -->',
    '- Slots',
    '<!-- /toc -->',
    '',
    '## Slots',
    '<!-- shift:summary Keep this. -->',
    '',
    'Text',
    '',
  ].join('\n')
  await writeFile(file, source)
  await writeFile(join(cwd, '.shift/SHIFT.md'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('#content button', { hasText: 'docs/guide.md' }).click()
  const doc = page.locator('[name=record]')
  const toc = doc.locator('[data-source-block]').filter({ hasText: 'Оглавление обновляется автоматически' })
  await toc.locator('li', { hasText: 'Slots' }).waitFor()
  const controls = page.locator('.md-rail button:visible')
  const locked = doc.locator('[data-source-block]')
  assert.equal(await locked.count(), 3)
  for (const block of await locked.all()) {
    assert.equal(await block.getAttribute('contenteditable'), 'false')
    assert.equal(await block.locator('svg').count(), 1)
    await doc.locator('h1').hover()
    assert.equal(await controls.count(), 2)
    await block.hover()
    assert.equal(await controls.count(), 0)
    await block.click()
    assert.ok(await block.evaluate(el => el === document.activeElement))
    assert.equal(await controls.count(), 0)
    assert.equal(await block.evaluate(el => getComputedStyle(el).outlineStyle), 'none')
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), '')
  }
  await doc.locator('h1').hover()
  await controls.last().click()
  await page.getByRole('button', { name: 'Дублировать блок' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Поднять блок' }).count(), 0)
  await doc.locator('h1').click()
  await doc.locator('h1').hover()
  const grip = await controls.last().boundingBox()
  const metadata = await locked.first().boundingBox()
  await page.mouse.move(grip.x + 4, grip.y + 4)
  await page.mouse.down()
  await page.mouse.move(metadata.x + 6, metadata.y + 6, { steps: 5 })
  await page.mouse.up()
  assert.equal(await doc.locator(':scope > [data-source-block]:first-child').count(), 1)
  const row = await toc.locator('li').boundingBox()
  await page.mouse.move(row.x + 1, row.y + 8)
  await page.mouse.down()
  await page.mouse.move(row.x + 60, row.y + 8, { steps: 5 })
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.getSelection()?.toString().trim()), 'Slots')
  for (const level of ['h1', 'h2']) {
    await doc.locator(level).click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' revised')
  }
  await saveRecord(page)
  await toc.locator('li', { hasText: 'Slots revised' }).waitFor()
  assert.equal(await readFile(file, 'utf8'), source.replace('Guide', 'Guide revised').replaceAll('Slots', 'Slots revised'))
})

test('a stale section opens the full document and Backspace preserves its protected hint', async t => {
  const { page, url, cwd } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  const file = join(cwd, 'docs/guide.md')
  const source = '---\ndescription: Example\n---\n\n## New\n<!-- shift:summary Keep this. -->\n\nText\n'
  await writeFile(file, source)
  await writeFile(
    join(cwd, '.shift/SHIFT.md'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n\n  - Old\n<!-- /shift:docs -->\n',
  )
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('#content').getByRole('button', { name: 'Old' }).click()
  const doc = page.locator('[name=record]')
  await doc.getByText('Text', { exact: true }).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Backspace')
  assert.equal(await doc.locator('[data-source-block]').count(), 2)
  await doc.locator('[data-source-block]').last().hover()
  assert.equal(await page.locator('.md-rail button:visible').count(), 0)
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  assert.equal(await readFile(file, 'utf8'), source.replace('Text', 'Text updated'))
})

test('a CLI issue number in an expiry condition keeps its whole group editable', async t => {
  const { page, url, run } = await workspace(t)
  run('decisions', 'temporary', 'Confirm this', '--group', 'Rules', '--until', '#123 is closed')
  run('decisions', 'temporary', 'Deploy', '--group', 'Rules', '--until', 'ready')
  await page.goto(url)
  await page.locator('[data-page=temporary]').click()
  await page.locator('article li', { hasText: 'Deploy' }).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText(' now')
  await saveRecord(page)
  assert.match(run('decisions'), /Until #123 is closed[\s\S]*Until ready now/)
})

test('an explicit Markdown case link in a retained letter opens the matching card', async t => {
  const { page, url, run } = await workspace(t)
  const { id } = run('case', 'create', 'From letter')
  const snap = {
    id: 's-1',
    about: 'Snapshot',
    caseIds: [id],
    start: { host: 'pi', session: 's', at: new Date().toISOString(), continuation: '[Open card](#case/' + id + ')' },
  }
  await page.route('**/history*', route => route.fulfill({ json: route.request().url().includes('?') ? snap : [snap] }))
  await page.goto(url)
  await page.locator('[data-page=history]').click()
  await page.locator('.entry.shift').click()
  await page.getByText('Open card').click()
  await page.getByRole('dialog').getByText('From letter', { exact: true }).waitFor()
})

test('permanent group recipients expand around the current choice and cover new rules', async t => {
  const { page, url, run } = await workspace(t)
  run('decisions', 'permanent', 'First', '--group', 'Group')
  run('decisions', 'permanent', 'Second', '--group', 'Group')
  run('decisions', 'permanent', 'Another', '--group', 'Others', '--recipient', 'worker')
  run('decisions', 'temporary', 'Temp', '--group', 'Group', '--until', 'approved')
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[name=record]')
  const pickers = editor.locator('[aria-haspopup=listbox]')
  const first = pickers.first()
  const choose = async (target, current, next) => {
    assert.equal(await target.textContent(), current)
    const before = await target.boundingBox()
    await target.click()
    const items = page.getByRole('option')
    await items.first().waitFor()
    assert.deepEqual(await items.allTextContents(), ['main', 'all', 'worker'])
    const selected = await page.getByRole('option', { name: current, exact: true }).boundingBox()
    assert.ok(Math.abs(before.x - selected.x) < 1 && Math.abs(before.y - selected.y) < 1, JSON.stringify({ before, selected }))
    await page.getByRole('option', { name: next, exact: true }).click()
    await page.getByRole('listbox').waitFor({ state: 'hidden' })
    assert.equal(await target.textContent(), next)
  }
  await first.waitFor()
  assert.deepEqual(await pickers.allTextContents(), ['all', 'worker'])
  await page.locator('header').getByRole('button', { name: 'English' }).click()
  assert.equal(await first.getAttribute('aria-label'), 'Group recipient · all')
  await page.locator('header').getByRole('button', { name: 'Русский' }).click()
  assert.equal(await first.getAttribute('aria-label'), 'Получатель группы · all')
  await choose(first, 'all', 'main')
  await page.keyboard.press('Control+z')
  assert.deepEqual(await pickers.allTextContents(), ['all', 'worker'])
  await page.keyboard.press('Control+Shift+z')
  assert.deepEqual(await pickers.allTextContents(), ['main', 'worker'])
  await choose(first, 'main', 'worker')
  await choose(first, 'worker', 'main')
  await saveRecord(page)
  assert.match(
    run('decisions'),
    /First\n {2}Permanent main\n- Second\n {2}Permanent main\n- Temp\n {2}Until approved[\s\S]*Another\n {2}Permanent worker/,
  )
  await page.reload()
  await first.waitFor()
  assert.deepEqual(await pickers.allTextContents(), ['main', 'worker'])
  await editor.locator('li').first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('Middle')
  assert.deepEqual(await pickers.allTextContents(), ['main', 'worker'])
  await saveRecord(page)
  assert.match(
    run('decisions'),
    /First\n {2}Permanent main\n- Middle\n {2}Permanent main\n- Temp\n {2}Until approved\n- Second\n {2}Permanent main/,
  )
  await page.locator('[data-page=temporary]').click()
  await editor.locator('li', { hasText: 'Temp' }).waitFor()
  assert.equal(await pickers.count(), 0)
})

test('the user gutter stays in place between a group heading and an empty view', async t => {
  const { page, url, run } = await workspace(t)
  run('decisions', 'permanent', 'First', '--group', 'Group')
  await page.goto(url)
  const rail = page.locator('#content .md-rail')
  const first = async (view, selector) => {
    if (await page.locator('#sidebar').isHidden()) await page.locator('#collapse button').click()
    await page.locator(`[data-page=${view}]`).click()
    const block = page.locator(`[name=record] > ${selector}:first-child`)
    await block.hover()
    await rail.waitFor()
    const before = await rail.boundingBox()
    assert.ok(before)
    await block.click()
    assert.deepEqual(await rail.boundingBox(), before)
    return before
  }
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 })
    const filled = await first('decisions', 'h2')
    assert.deepEqual(await first('temporary', 'p'), filled)
    assert.deepEqual(await first('decisions', 'h2'), filled)
    assert.deepEqual(await first('temporary', 'p'), filled)
  }
})

test('owner headings move whole groups with their recipient, conditions and ungrouped prefix intact', async t => {
  const { page, cwd, url, run } = await workspace(t)
  const prefix = '- Ungrouped\n  Permanent'
  const a = '## Alpha\n\n- One\n  Permanent main\n- Two\n  Permanent main'
  const b = '## Beta\n\n- Three\n  Permanent worker\n- Four\n  Permanent worker'
  const c = '## Gamma\n\n- Five\n  Until ready\n- Six\n  Until deployed'
  const d = '## Delta\n\n- Seven\n  Until reviewed'
  const source = [prefix, a, b, c, d].join('\n\n')
  await writeFile(join(cwd, '.shift/USER.md'), source)
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[name=record]')
  const headings = editor.locator('h2')
  const grip = page.locator('#content .md-rail button').last()
  await headings.first().hover()
  await grip.dragTo(headings.last())
  assert.deepEqual((await editor.locator('li > p').allTextContents()).slice(1), ['Three', 'Four', 'One', 'Two'])
  await page.keyboard.press('Control+z')
  assert.deepEqual((await editor.locator('li > p').allTextContents()).slice(1), ['One', 'Two', 'Three', 'Four'])
  await headings.first().hover()
  await dragWithGuide(page, grip, editor.getByText('Three', { exact: true }), 'after', editor.locator('li').last())
  await saveRecord(page)
  assert.equal(run('decisions'), [prefix, b, a, c, d].join('\n\n'))
  await headings.last().hover()
  await grip.click()
  await page.locator('.md-popup:visible').getByRole('button', { name: 'Поднять блок' }).click()
  await saveRecord(page)
  assert.equal(run('decisions'), source)
  await page.locator('[data-page=temporary]').click()
  await editor.getByText('Delta', { exact: true }).hover()
  await dragWithGuide(page, grip, editor.locator('li').first(), 'before', headings.first())
  await saveRecord(page)
  assert.equal(run('decisions'), [prefix, a, b, d, c].join('\n\n'))
})

test('literal tags and repeated owner headings keep the original recipients and matching temporary rules', async t => {
  const { page, cwd, url, run } = await workspace(t)
  const a = '## Alpha\n\n- First <path>\n  Permanent worker\n- Wait A\n  Until ready'
  const b = '## Beta <kbd>Tab</kbd>\n\n- Private <src>\n  Permanent main\n- Next\n  Permanent main\n- Wait B\n  Until ready'
  const c = '## Alpha\n\n- Last\n  Permanent\n- Wait C\n  Until checked'
  await writeFile(join(cwd, '.shift/USER.md'), [a, b, c].join('\n\n'))
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[name=record]')
  const headings = editor.locator('h2')
  const recipients = headings.locator('[aria-haspopup=listbox]')
  await headings.first().hover()
  assert.deepEqual(await recipients.allTextContents(), ['worker', 'main', 'all'])
  assert.equal(await editor.locator('kbd, path, src').count(), 0)
  const grip = page.locator('#content .md-rail button').last()
  await grip.dragTo(headings.last())
  await saveRecord(page)
  assert.equal(run('decisions'), [b, c, a].join('\n\n'))
  assert.deepEqual(await recipients.allTextContents(), ['main', 'all', 'worker'])
  await recipients.first().click()
  await page.getByRole('option', { name: 'worker' }).click()
  await saveRecord(page)
  const changed = b.replaceAll('Permanent main', 'Permanent worker')
  assert.equal(run('decisions'), [changed, c, a].join('\n\n'))
  const rules = editor.locator('li')
  await rules.nth(1).hover()
  await grip.dragTo(rules.first())
  await saveRecord(page)
  const reordered = changed.replace('Private <src>\n  Permanent worker\n- Next', 'Next\n  Permanent worker\n- Private <src>')
  assert.equal(run('decisions'), [reordered, c, a].join('\n\n'))
  await page.locator('[data-page=temporary]').click()
  await editor.getByText('Wait C', { exact: false }).first().waitFor()
  await headings.last().hover()
  await grip.dragTo(headings.nth(1))
  await saveRecord(page)
  assert.equal(run('decisions'), [reordered, a, c].join('\n\n'))
})

test('owner list controls follow a single rule for insert, drag, duplicate and delete', async t => {
  const { page, cwd, url, run } = await workspace(t)
  const long = 'A long decision '.repeat(13).trim()
  const source = `## Group\n\n- ${long}\n  Permanent main\n- Second\n  Permanent main\n- Third\n  Permanent main`
  await writeFile(join(cwd, '.shift/USER.md'), source)
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const items = page.locator('[name=record] li')
  const recipients = page.locator('[name=record] [aria-haspopup=listbox]')
  const rail = page.locator('#content .md-rail')
  const grip = rail.locator('button').last()
  await items.first().waitFor()
  assert.equal(await items.locator('[aria-haspopup=listbox]').count(), 0)
  assert.equal(await page.locator('[name=record] h2 [aria-haspopup=listbox]').count(), 1)
  for (const item of await items.all()) {
    await item.hover()
    const box = await item.boundingBox()
    assert.equal((await rail.boundingBox()).y, box.y)
  }
  await items.nth(1).hover()
  await grip.dragTo(items.first())
  assert.deepEqual(await recipients.allTextContents(), ['main'])
  await items.nth(1).hover()
  await rail.locator('button').first().click()
  await page.locator('.md-popup:visible').getByText('/bullet').click()
  await page.keyboard.insertText('Inserted')
  assert.equal(await items.count(), 4)
  const action = async label => {
    await items.nth(1).hover()
    await grip.click()
    await page.locator('.md-popup:visible').getByRole('button', { name: label }).click()
  }
  await action('Дублировать блок')
  assert.equal(await items.count(), 5)
  await action('Удалить блок')
  await items.nth(2).hover()
  await rail.locator('button').first().click()
  await page.locator('.md-popup:visible').getByText('/h2').click()
  await page.keyboard.insertText('Next group')
  assert.deepEqual(await recipients.allTextContents(), ['main', 'all'])
  await saveRecord(page)
  assert.equal(
    run('decisions'),
    `## Group\n\n- Second\n  Permanent main\n- ${long}\n  Permanent main\n- Inserted\n  Permanent main\n\n## Next group\n\n- Third\n  Permanent`,
  )
})

test('temporary owner list controls move the condition with its rule', async t => {
  const { page, cwd, url, run } = await workspace(t)
  const first = '- First\n  Until reviewed'
  const second = '- Second\n  Until #123 closes'
  const third = '- Third\n  Until ready'
  await writeFile(join(cwd, '.shift/USER.md'), `## Group\n\n${first}\n${second}\n${third}`)
  await page.goto(url)
  await page.locator('[data-page=temporary]').click()
  const items = page.locator('[name=record] li')
  const rail = page.locator('#content .md-rail')
  await items.nth(1).hover()
  assert.equal((await rail.boundingBox()).y, (await items.nth(1).boundingBox()).y)
  await rail.locator('button').last().dragTo(items.last())
  await saveRecord(page)
  assert.equal(run('decisions'), `## Group\n\n${first}\n${third}\n${second}`)
})

test('unnamed and migrated permanent groups start shared and a moved rule adopts its destination', async t => {
  const { page, cwd, run, url } = await workspace(t)
  await writeFile(
    join(cwd, '.shift/USER.md'),
    '# Rules\n\n- No heading\n  Permanent\n- Same group\n  Permanent\n\n## Expiry\n\n- Temporary\n  Until done\n\n## Legacy\n\n- Old\n  Permanent\n\n## Agents\n\n- Other\n  Permanent worker',
  )
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[name=record]')
  const labels = editor.locator('[aria-haspopup=listbox]')
  await labels.first().waitFor()
  assert.deepEqual(await labels.allTextContents(), ['all', 'all', 'worker'])
  await labels.first().click()
  await page.getByRole('option', { name: 'main' }).click()
  await saveRecord(page)
  assert.match(run('decisions'), /No heading\n {2}Permanent main\n- Same group\n {2}Permanent main/)
  await editor.locator('li', { hasText: 'Old' }).hover()
  await page
    .locator('#content .md-rail button')
    .last()
    .dragTo(editor.locator('li', { hasText: 'Other' }))
  await saveRecord(page)
  const saved = run('decisions')
  assert.match(saved, /Other\n {2}Permanent worker\n- Old\n {2}Permanent worker/)
  assert.match(saved, /Temporary\n {2}Until done/)
  assert.deepEqual(await labels.allTextContents(), ['main', 'worker'])
  run('decisions', 'permanent', '--group', 'Agents', '--recipient', 'main')
  run('decisions', 'permanent', 'Added', '--group', 'Agents')
  assert.match(run('decisions'), /Other\n {2}Permanent main\n- Old\n {2}Permanent main\n- Added\n {2}Permanent main/)
})

test('capital letters and icons share the vertical center of toolbar buttons', async t => {
  const { page, url } = await workspace(t)
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto(url)
  await page.locator('[data-page=list]').click()
  await page.locator('.new-case').waitFor()
  for (const language of ['ru', 'en']) {
    await page.locator('button[lang=' + language + ']').click()
    const offCenter = await page.locator('.filters button').evaluateAll(buttons => {
      const center = el => {
        const rect = el.getBoundingClientRect()
        return rect.top + rect.height / 2
      }
      return buttons
        .filter(button => {
          // Measure the font's capital height from the actual baseline.
          const probe = document.createElement('span')
          probe.style.cssText = 'display:inline-block;width:0;height:1cap;vertical-align:baseline'
          button.querySelector('span').append(probe)
          const middle = center(button)
          const offset = Math.abs(center(probe) - middle)
          probe.remove()
          const icon = button.querySelector('svg')
          return offset > 0.5 || (icon && Math.abs(center(icon) - middle) > 0.5)
        })
        .map(button => button.textContent)
    })
    assert.deepEqual(offCenter, [])
  }
})

test('board filters reflow at 320px with larger browser fonts in both languages', async t => {
  const { page, run, url } = await workspace(t)
  run('case', 'create', 'Finished', '--status', 'Done')
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(url)
  const cdp = await page.context().newCDPSession(page)
  const filters = page.locator('.filters')
  const check = async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const bad = await page.locator('.filters button, [role=option]').evaluateAll(nodes =>
      nodes
        .filter(node => {
          const box = node.getBoundingClientRect()
          return (
            box.left < 0 || box.right > innerWidth || node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1
          )
        })
        .map(node => node.textContent),
    )
    assert.deepEqual(bad, [])
  }
  for (const standard of [16, 32]) {
    await cdp.send('Page.setFontSizes', { fontSizes: { standard } })
    for (const language of ['ru', 'en']) {
      await page.locator('button[lang=' + language + ']').click()
      await check()
      await filters.getByRole('radio').first().press('ArrowRight')
      await filters.locator('.reset').waitFor()
      for (const select of await filters.getByRole('combobox').all()) {
        await select.press('Enter')
        await page.getByRole('listbox').waitFor()
        await check()
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('Enter')
        await page.getByRole('listbox').waitFor({ state: 'hidden' })
        await check()
      }
      assert.equal(await filters.getByRole('combobox').last().innerText(), language === 'ru' ? 'По обновлению' : 'Recently updated')
      await filters.locator('.reset').press('Enter')
      await page.locator('.card').waitFor()
    }
  }
})

test('filters can use the right margin while new case starts next to the first row', async t => {
  const { page, url, run } = await workspace(t)
  run('case', 'create', 'Open')
  const done = run('case', 'create', 'Finished', '--status', 'Done')
  await page.setViewportSize({ width: 1600, height: 800 })
  await page.goto(url)
  await page.locator('[data-page=list]').click()
  await page.locator('.case-row').last().waitFor()
  const create = page.locator('.filters .new-case')
  const reset = page.locator('.filters .reset')
  const before = await create.boundingBox()
  await page.locator('.filters').getByText('Незавершенные').click()
  await reset.waitFor()
  assert.deepEqual(await create.boundingBox(), before)
  const checkReset = async () => {
    const status = await page.locator('.filters [role=combobox]').last().boundingBox()
    const clear = await reset.boundingBox()
    const canvas = await page.locator('#content').boundingBox()
    assert.equal(clear.y, status.y)
    assert.ok(clear.x > status.x + status.width && clear.x + clear.width > canvas.x + canvas.width)
    assert.ok(clear.x + clear.width <= page.viewportSize().width)
  }
  for (const width of [1600, 1406, 1280, 1120]) {
    await page.setViewportSize({ width, height: 790 })
    const row = await page.locator('.case-row').first().boundingBox()
    const button = await create.boundingBox()
    assert.equal(button.y, row.y)
    assert.ok(button.x > row.x + row.width && button.x + button.width <= width)
    if (width >= 1280) await checkReset()
  }
  for (const width of [1024, 390, 320]) {
    await page.setViewportSize({ width, height: 790 })
    const left = await reset.boundingBox()
    const right = await create.boundingBox()
    assert.equal(left.y, right.y)
    assert.ok(left.x + left.width < right.x)
    assert.ok(right.x + right.width <= width)
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth)
  }
  await reset.click()
  await reset.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.case-row').count(), 2)
  await page.setViewportSize({ width: 1406, height: 790 })
  run('case', 'archive', done.id, '--revision', String(done.revision))
  await page.locator('[data-page=archive]').click()
  await create.waitFor({ state: 'hidden' })
  await page.locator('.filters').getByText('Незавершенные').click()
  await reset.waitFor()
  await checkReset()
  await reset.click()
  await page.locator('.case-row').getByText('Finished').waitFor()
})

test('runbooks, experience and mechanisms have independent sidebar icons and previews', async t => {
  const { cwd, page, url } = await workspace(t)
  const map = ['# Map', '<!-- shift:docs — generated -->', '## Knowledge']
  await mkdir(join(cwd, '.shift/knowledge'))
  for (const [kind, title] of [
    ['runbook', 'Deploy'],
    ['experience', 'Timeouts'],
    ['mechanism', 'Queue'],
  ]) {
    const path = `.shift/knowledge/${kind}-example.md`
    await writeFile(join(cwd, path), '# ' + title)
    map.push(`- \`${path}\` — ${title}`)
  }
  await writeFile(join(cwd, '.shift/SHIFT.md'), [...map, '<!-- /shift:docs -->', ''].join('\n'))
  await page.goto(url)
  const groups = page.locator('#nav .tree-head.category')
  const icons = async () => {
    const paths = await groups.locator('svg:first-child:visible path').evaluateAll(nodes => nodes.map(node => node.getAttribute('d')))
    assert.equal(new Set(paths).size, 3)
    assert.ok(paths.every(Boolean))
  }
  await groups.last().waitFor()
  assert.equal(
    await page
      .locator('#nav')
      .getByText(/^Знания/)
      .count(),
    0,
  )
  assert.deepEqual(await groups.allTextContents(), ['Процедуры (1)', 'Опыт (1)', 'Механизмы (1)'])
  await icons()
  await groups.first().click()
  await groups.last().click()
  await page.locator('button[lang=en]').click()
  assert.deepEqual(await groups.allTextContents(), ['Runbooks (1)', 'Experience (1)', 'Mechanisms (1)'])
  const file = title => page.locator('#nav').getByRole('button', { name: title, exact: true })
  assert.ok(await file('Deploy').isVisible())
  assert.ok(await file('Queue').isVisible())
  assert.ok(await file('Timeouts').isHidden())
  await page.locator('#theme button').last().click()
  await page.locator('#collapse button').click()
  await icons()
  await file('Deploy').focus()
  await page.keyboard.press('Tab')
  await file('Timeouts').waitFor()
  await page.keyboard.press('Tab')
  assert.ok(await file('Timeouts').evaluate(node => node === document.activeElement))
  await page.keyboard.press('Escape')
  assert.ok(await groups.nth(1).evaluate(node => node === document.activeElement))
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('#collapse button').click()
  await icons()
  await groups.nth(1).click()
  await file('Timeouts').waitFor()
})

test('knowledge has its own navigation and links to a document section without editing Markdown', async t => {
  const { cwd, page, run, url } = await workspace(t)
  const file = '.shift/knowledge/traps.md',
    document = 'docs/release.md'
  const map = [
    '# Map',
    '<!-- shift:docs — generated -->',
    '## Documents',
    '- `docs/release.md` — Release',
    '',
    '  - Publish\\',
    '    Before publishing.',
    '',
    '## Knowledge',
    '- `.shift/knowledge/traps.md` — Traps',
    '',
    '  - Verify',
    '<!-- /shift:docs -->',
    '',
  ].join('\n')
  await mkdir(join(cwd, 'docs'))
  await mkdir(join(cwd, '.shift/knowledge'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 3\ncommit = true\n[docs]\ndirs = ["docs"]\n')
  await writeFile(join(cwd, '.shift/SHIFT.md'), map)
  await writeFile(join(cwd, document), '# Release\n\n## Publish\n\nProcedure')
  await writeFile(join(cwd, file), '# Traps\n\n## Verify\n\nLocal detail')
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  await page.locator('#nav .tree-head', { hasText: 'Опыт (1)' }).waitFor()
  assert.equal(await page.locator('#nav .category').count(), 1)
  await page.locator('#nav .tree-head', { hasText: 'Документация (1)' }).waitFor()
  await button('Опыт (1)').click()
  assert.equal((await button('Traps').boundingBox()).x, (await button('docs').boundingBox()).x)
  await button('Traps').click()
  await button('Добавить связь').click()
  await page.locator('[aria-label="Секция"]').click()
  await page.getByRole('option', { name: 'Publish' }).click()
  await button('Связать').click()
  await page.locator('section button', { hasText: 'docs/release.md → Publish' }).click()
  await page.getByText('Procedure', { exact: true }).waitFor()
  await page.locator('section button', { hasText: 'traps.md → Verify' }).waitFor()
  const link = run('link', file, 'Verify', document, 'Publish')
  assert.deepEqual(run('links', document), [{ ...link, problem: '' }])
  assert.equal(run('document', file), '# Traps\n\n## Verify\n\nLocal detail')
  assert.equal(await readFile(join(cwd, '.shift/SHIFT.md'), 'utf8'), map)
  assert.equal(run('map'), map.replace('Before publishing.', 'Before publishing.\n    ↳ traps.md → Verify'))
  await page.locator('[data-page=map]').click()
  await page.locator('article button', { hasText: '↳ traps.md → Verify' }).click()
  await page.getByText('Local detail', { exact: true }).waitFor()
  await button('Убрать связь').click()
  await button('Убрать связь').waitFor({ state: 'detached' })
  assert.deepEqual(run('links'), [])
  if (process.platform !== 'win32') {
    const invalid = 'docs/Release: notes.md'
    await writeFile(join(cwd, invalid), '## Publish')
    assert.throws(() => run('link', file, 'Verify', invalid), /Missing or inactive document/)
  }
  const next = run('link', file, 'Verify', document)
  assert.notEqual(next.id, link.id)
  assert.throws(() => run('unlink', link.id), /Revision conflict/)
  assert.match(run('map'), /— Release\n {2}↳ traps.md → Verify/)
  await writeFile(join(cwd, file), '## Verify\n\n### Verify')
  assert.match(run('links')[0].problem, /ambiguous/)
  assert.throws(() => run('link', file, 'Verify', document), /ambiguous/)
  run('unlink', next.id)
})

test('a runbook links to experience and to a mapped private document from the same panel', async t => {
  const { cwd, page, run, url } = await workspace(t)
  const file = '.shift/knowledge/experience-build.md'
  const book = '.shift/knowledge/runbook-build.md'
  const doc = '.shift/docs/build.md'
  const map = [
    '# Map',
    '<!-- shift:docs — generated -->',
    '## Documents',
    '- `.shift/docs/build.md` — Build',
    '  - Packaging',
    '## Knowledge',
    '### Runbooks',
    '- `.shift/knowledge/runbook-build.md` — Build steps',
    '  - Check',
    '### Experience',
    '- `.shift/knowledge/experience-build.md` — Checks',
    '  - Cache',
    '<!-- /shift:docs -->',
    '',
  ].join('\n')
  await mkdir(join(cwd, '.shift/knowledge'))
  await mkdir(join(cwd, '.shift/docs'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 3\ncommit = true\n[docs]\ndirs = [".shift/docs"]\n')
  await writeFile(join(cwd, '.shift/SHIFT.md'), map)
  await writeFile(join(cwd, file), '# Checks\n## Cache\nClear cache.\n## Pitfall\nCheck the path.')
  await writeFile(join(cwd, book), '# Build steps\n## Check\nRun tests.')
  await writeFile(join(cwd, doc), '# Build\n## Packaging\nPackaging details.')
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  await button('Процедуры (1)').click()
  await button('Build steps').click()
  const connect = async (target, heading) => {
    await button('Добавить связь').click()
    await page.locator('[aria-label="Файл"]').click()
    await page.getByRole('option', { name: target }).click()
    await page.locator('[aria-label="Секция"]').click()
    await page.getByRole('option', { name: heading }).click()
    await button('Связать').click()
    await button('Добавить связь').waitFor()
  }
  await connect('experience-build.md', 'Check')
  await connect('.shift/docs/build.md', 'Packaging')
  const links = run('links', book)
  assert.equal(links.length, 2)
  assert.deepEqual(
    links.map(r => [r.file, r.topic, r.document, r.section, r.problem]),
    [
      [file, 'Cache', book, 'Check', ''],
      [book, 'Check', doc, 'Packaging', ''],
    ],
  )
  assert.equal(run('link', file, 'Cache', book, 'Check').id, links[0].id)
  assert.throws(() => run('link', book, 'Check', file, 'Cache'), /Link experience/)
  assert.throws(() => run('link', file, 'Cache', file, 'Cache'), /Link experience/)
  assert.match(run('map'), /Packaging\n {4}↳ runbook-build.md → Check/)
  assert.match(run('map'), /Check\n {4}↳ experience-build.md → Cache/)
  await page.locator('section button', { hasText: 'experience-build.md → Cache' }).click()
  await page.getByText('Clear cache.', { exact: true }).waitFor()
  await page.locator('section button', { hasText: 'runbook-build.md → Check' }).click()
  await page.getByText('Run tests.', { exact: true }).waitFor()
  await page.locator('section button', { hasText: '.shift/docs/build.md → Packaging' }).click()
  await page.getByText('Packaging details.', { exact: true }).waitFor()
  const pick = async (field, name) => {
    await page.locator(`[aria-label="${field}"]`).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  await button('Опыт (1)').click()
  await button('Checks').click()
  await page.getByText('Check the path.', { exact: true }).waitFor()
  await button('Добавить связь').click()
  await pick('Файл', 'runbook-build.md')
  await pick('Тема знания', 'Pitfall')
  await pick('Файл', doc)
  await button('Связать').click()
  await button('Добавить связь').waitFor()
  assert.equal(run('links', file).find(row => row.document === doc).topic, 'Pitfall')
  await page.locator('section button', { hasText: doc }).click()
  await page.getByText('Packaging details.', { exact: true }).waitFor()
  await button('Добавить связь').click()
  await pick('Знания', 'runbook-build.md')
  await pick('Секция', 'Packaging')
  await pick('Знания', 'experience-build.md')
  await button('Связать').click()
  await button('Добавить связь').waitFor()
  assert.equal(run('links', file).find(row => row.document === doc && row.topic === 'Cache').section, 'Packaging')
})

test('a standalone mechanism is visible in Native without a links panel or managed docs', async t => {
  const { cwd, page, run, url } = await workspace(t)
  const path = '.shift/knowledge/mechanism-queue.md'
  const map = [
    '# Map',
    '<!-- shift:docs — generated -->',
    '## Documents',
    '- `docs/old.md` — Stale guide',
    '## Knowledge',
    '### Mechanisms',
    '- `.shift/knowledge/mechanism-queue.md` — Retries — How the queue drains',
    '<!-- /shift:docs -->',
  ].join('\n')
  await mkdir(join(cwd, '.shift/knowledge'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 3\ncommit = true\n[docs]\ndirs = []\n')
  await writeFile(join(cwd, '.shift/SHIFT.md'), map)
  await writeFile(join(cwd, 'queue.ts'), 'send()')
  const text =
    '---\nkind: mechanism\nabout: How the queue drains\n---\n# Retries\n## Entry points\n- `queue.ts` — delivery\n## Flow\nWait for confirmation.\n## Verification\nExpect one message.'
  await writeFile(join(cwd, path), text)
  const tool = (action, key) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('../../runtime/archive/cli.mjs', import.meta.url)), join(cwd, '.shift/history.db')],
        { input: JSON.stringify({ action, file: 'knowledge/mechanism-queue.md', text, sources: ['queue.ts'], key }) },
      ),
    )
  const open = async () => {
    await page.goto(url)
    const button = name => page.getByRole('button', { name, exact: true })
    if (!(await button('Retries').isVisible())) await button('Механизмы (1)').click()
    await button('Retries').click()
    await page.getByText('Wait for confirmation.').waitFor()
    assert.equal(await button('Добавить связь').count(), 0)
    assert.equal(await button('Stale guide').count(), 0)
  }
  await open()
  await page.getByText('Описание не проверено').waitFor()
  assert.throws(() => run('link', path, 'Flow', 'docs/old.md'), /standalone/)
  tool('mechanism-confirm', tool('mechanism-inspect').token)
  await open()
  await page.getByText(/Выбранные файлы совпадают/).waitFor()
  await writeFile(join(cwd, 'queue.ts'), 'sendTwice()')
  await open()
  await page.getByText(/Изменились: queue.ts/).waitFor()
})

test('history cleanup requires confirmation and only removes an interrupted snapshot', async t => {
  const { page, cwd, url } = await workspace(t)
  const { archiveCall } = await import('../../runtime/archive/archive.mjs')
  const path = join(cwd, '.shift/history.db')
  const add = key => archiveCall(path, { action: 'begin', key, about: key, files: { 'board.md': 'BOARD', 'letter.md': key } })
  const id = await add('Interrupted example')
  const other = await add('Another shift')
  await archiveCall(path, { action: 'finish', id: other, state: 'complete', about: 'Completed example', limit: 10 })
  await page.goto(url)
  await page.locator('[data-page=history]').click()
  const button = name => page.getByRole('button', { name, exact: true })
  await page.getByText('Completed example', { exact: true }).click()
  await page.getByText('Точный снимок старта для этого сдвига недоступен.').waitFor()
  assert.equal(await page.getByText('Another shift', { exact: true }).count(), 0)
  assert.equal(await button('Удалить снимок').count(), 0)
  await page.locator('[data-page=history]').click()
  await page.getByText('Interrupted example', { exact: true }).click()
  await button('Удалить снимок').click()
  await button('Отмена').click()
  assert.equal((await archiveCall(path, { action: 'read', id })).state, 'pending')
  await button('Удалить снимок').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить снимок' }).click()
  await page.getByText('Completed example', { exact: true }).waitFor()
  assert.equal(await page.getByText('Interrupted example', { exact: true }).count(), 0)
  assert.deepEqual(
    (await archiveCall(path, { action: 'list' })).map(row => row.id),
    [other],
  )
})

test('context size opens before the count finishes and reuses only the active project and role', async t => {
  const { page, url, cwd, run } = await workspace(t)
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFile(join(other, '.shift/board.md'), '# Other')
  const second = run('web', '--project', other, '--no-open')
  const first = new URL(url).searchParams.get('project')
  const requests = []
  const hold = Promise.withResolvers()
  const update = Promise.withResolvers()
  const worker = Promise.withResolvers()
  await page.route('**/sizes?id=*', async route => {
    const path = route.request().url()
    const role = new URL(path).searchParams.get('id')
    const current = path.includes('/' + first + '/')
    const total = !current ? 444 : role === 'worker' ? 333 : requests.length ? 222 : 111
    requests.push(path)
    if (total === 111) await hold.promise
    if (total === 222) await update.promise
    if (total === 333) await worker.promise
    await route.fulfill({ json: { role, total, method: 'estimate', included: [], outside: [] } })
  })
  await page.goto(url)
  const sizes = page.locator('[data-page=sizes]')
  const loading = page.locator('#content [role=status][data-calculating]')
  const total = page.locator('#content h2 strong')
  const heading = async () => {
    const positions = []
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 800 })
      positions.push(
        await page.locator('#content h2').evaluate(node => {
          const range = document.createRange()
          range.selectNodeContents(node.firstChild)
          const { x, y } = range.getBoundingClientRect()
          return [x, y, node.parentElement.getBoundingClientRect().height]
        }),
      )
    }
    await page.setViewportSize({ width: 1440, height: 800 })
    return positions
  }
  const away = async () => {
    await page.locator('[data-page=cases]').click()
    await page.locator('.board').waitFor()
  }
  try {
    await sizes.click()
    await loading.waitFor()
    const initial = await heading()
    assert.equal(await sizes.getAttribute('aria-current'), 'true')
    await away()
    await sizes.click()
    await loading.waitFor()
    hold.resolve()
    await total.getByText('≈ 111').waitFor()
    assert.deepEqual(await heading(), initial)
    assert.equal(requests.length, 1)
    await away()
    await sizes.click()
    await loading.waitFor()
    assert.equal(await total.innerText(), '≈ 111')
    update.resolve()
    await total.getByText('≈ 222').waitFor()
    await page.getByText('Worker', { exact: true }).click()
    await loading.waitFor()
    assert.equal(await total.textContent(), '')
    assert.deepEqual(await heading(), initial)
    await page.locator('#projects button').click()
    await page.locator('.entry.project').filter({ hasText: 'other' }).click()
    await page.locator('.board').waitFor()
    assert.equal(page.url(), second.url)
    await sizes.click()
    await total.getByText('≈ 444').waitFor()
    const finished = page.waitForResponse('**/sizes?id=worker')
    worker.resolve()
    await (await finished).finished()
    assert.equal(await total.innerText(), '≈ 444')
    assert.equal(await loading.count(), 0)
  } finally {
    hold.resolve()
    update.resolve()
    worker.resolve()
  }
})

test('context size ignores counts started before a save for both roles', async t => {
  const { page, url, cwd } = await workspace(t)
  await writeFile(join(cwd, '.shift/USER.md'), '## Rules\n\n- One\n  Permanent')
  const before = { main: Promise.withResolvers(), worker: Promise.withResolvers() }
  const reply = (route, role, total) => route.fulfill({ json: { role, total, method: 'estimate', included: [], outside: [] } })
  for (const role of ['main', 'worker']) {
    const path = '**/sizes?id=' + role
    await page.route(path, route => reply(route, role, role === 'main' ? 222 : 333))
    await page.route(path, before[role].resolve, { times: 1 })
  }
  await page.goto(url)
  const sizes = page.locator('[data-page=sizes]')
  const total = page.locator('#content h2 strong')
  await sizes.click()
  const main = await before.main.promise
  await page.getByText('Worker', { exact: true }).click()
  const worker = await before.worker.promise
  await page.locator('[data-page=decisions]').click()
  await page.locator('[name=record] li').first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  await sizes.click()
  await total.getByText('≈ 333').waitFor()
  await reply(worker, 'worker', 111)
  await page.getByText('Main', { exact: true }).click()
  await total.getByText('≈ 222').waitFor()
  const finished = page.waitForResponse('**/sizes?id=main')
  await reply(main, 'main', 111)
  await (await finished).finished()
  assert.equal(await total.innerText(), '≈ 222')
})

test('context size keeps a pending count when a save in the previous project finishes', async t => {
  const { page, url, cwd, run } = await workspace(t)
  run('case', 'create', 'Move me')
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFile(join(other, '.shift/board.md'), '# Other')
  run('web', '--project', other, '--no-open')
  const moved = Promise.withResolvers()
  const pending = Promise.withResolvers()
  let requests = 0
  await page.route('**/cases', moved.resolve, { times: 1 })
  await page.route('**/sizes?id=main', route => {
    if (++requests === 1) pending.resolve(route)
    else return route.fulfill({ status: 500, json: { error: 'Unexpected request' } })
  })
  await page.goto(url)
  await page.locator('.card').dragTo(page.locator('[data-status=Done]'))
  const save = await moved.promise
  const response = await save.fetch()
  assert.equal(response.status(), 200)
  await page.locator('#projects button').click()
  await page.locator('.entry.project').filter({ hasText: 'other' }).click()
  await page.locator('[data-page=sizes]').click()
  const count = await pending.promise
  const saved = page.waitForResponse('**/cases')
  await save.fulfill({ response })
  await (await saved).finished()
  await count.fulfill({ json: { role: 'main', total: 123, method: 'estimate', included: [], outside: [] } })
  await page.locator('#content [data-calculating]').waitFor({ state: 'hidden' })
  assert.equal(requests, 1)
  assert.equal(await page.locator('#content h2 strong').innerText(), '≈ 123')
})

test('context size offers a retry after a failed count and aligns bars across nested rows', async t => {
  const { page, url } = await workspace(t)
  await page.route('**/sizes?id=main', route => route.fulfill({ status: 500, json: { error: 'Unavailable' } }), { times: 1 })
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  await page.getByRole('button', { name: 'Повторить расчет' }).click()
  const session = page.locator('[data-size=session]')
  await session.waitFor()
  const tracks = page.locator('[data-size] > span[aria-hidden]')
  for (const width of [1440, 1024, 801, 640, 320]) {
    await page.setViewportSize({ width, height: 800 })
    const bars = await tracks.evaluateAll(nodes =>
      nodes.map(node => {
        const { left, right } = node.getBoundingClientRect()
        return [left, right]
      }),
    )
    assert.ok(bars.length > 2 && bars[0][1] > bars[0][0])
    for (const bar of bars) assert.deepEqual(bar, bars[0])
    const box = await session.boundingBox()
    const arrow = await session.locator('[aria-expanded] svg').boundingBox()
    const count = await session.locator('span:last-child').last().boundingBox()
    assert.ok(arrow.x >= box.x + 8)
    assert.ok(count.x + count.width <= box.x + box.width - 8)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
})

test('the size report distinguishes startup, overflow and full navigation and opens grouped files', async t => {
  const { page, url, cwd } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, '.shift/settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]\nstartup_tokens=64\nexclude=["docs/hidden.md"]')
  await writeFile(join(cwd, 'docs/hidden.md'), '## Hidden')
  await writeFile(join(cwd, 'docs/plain.txt'), 'A standalone note.')
  await writeFile(join(cwd, 'docs/invalid.md'), '\0')
  for (let i = 0; i < 12; i++) await writeFile(join(cwd, 'docs', 'guide-' + i + '.md'), '## Start\nUse this document.\n## Details')
  await page.goto(url)
  const response = page.waitForResponse(r => r.url().endsWith('/sizes?id=main'))
  await page.locator('[data-page=sizes]').click()
  const { documents } = await (await response).json()
  assert.equal(documents.rows.length, 14)
  assert.equal(documents.estimated, false)
  assert.ok(documents.reserveUsed > 0 && documents.reserveUsed <= 1000)
  assert.ok(documents.startup.tokens - documents.reserveUsed <= 64)
  assert.doesNotMatch(JSON.stringify(documents), /hidden|standalone|Details/)
  const view = page.locator('[data-budget]')
  await view.locator('[data-filter=sizeOverflow]').click()
  assert.equal(await view.locator('li').count(), documents.overflow)
  await view.locator('[data-filter=sizeUnavailable]').click()
  assert.match(await view.textContent(), /invalid.md/)
  assert.equal(await view.locator('li button').count(), 0)
  await view.locator('[data-filter=sizeEmpty]').click()
  assert.doesNotMatch(await view.textContent(), /invalid.md/)
  assert.match(await view.textContent(), /plain.txt/)
  assert.doesNotMatch(await view.textContent(), /guide-0.md/)
  for (const size of [documents.startup, documents.full])
    assert.ok(
      (await view.textContent()).includes(size.characters.toLocaleString('ru') + ' симв. · ' + size.tokens.toLocaleString('ru') + ' ток.'),
    )
  await page.setViewportSize({ width: 390, height: 850 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await view.getByText('docs/plain.txt', { exact: true }).click()
  assert.equal(await page.locator('#content textarea').first().inputValue(), 'A standalone note.')
})

test('context size separates worker, previews and on-demand files and opens files beside the tree', async t => {
  const { page, url, cwd } = await workspace(t)
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, 'docs/guide.md'), '## Example\n\nOnly visible on opening')
  await writeFile(join(cwd, '.shift/letter.md'), 'Private draft text')
  await writeFile(join(cwd, '.shift/USER.md'), '## Rules\n\n- Main only\n  Permanent main\n')
  await writeFile(
    join(cwd, '.shift/SHIFT.md'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n- `docs/extra.md` — Private\n<!-- /shift:docs -->\n',
  )
  await writeFile(join(cwd, 'docs/extra.md'), 'Only for main')
  await writeFile(join(cwd, '.shift/settings.toml'), '[files]\nalways=["docs/extra.md"]\n')
  await page.goto(url)
  const view = page.locator('#content')
  const result = page.waitForResponse(r => r.url().endsWith('/sizes?id=main'))
  await page.locator('[data-page=sizes]').click()
  const tree = await (await result).json()
  assert.equal(tree.method, 'o200k_base')
  assert.equal(
    tree.total,
    tree.included.reduce((n, row) => n + row.tokens, 0),
  )
  assert.doesNotMatch(JSON.stringify(tree), /Private draft|Only visible|Main only/)
  await view.locator('[data-size=missing]').waitFor()
  const open = name => view.getByRole('button', { name: `Открыть ${name}`, exact: true })
  const toggle = name => view.getByRole('button', { name, exact: true }).click()
  await toggle('SHIFT.md')
  await toggle('Карта документации и знаний')
  await toggle('Документация')
  await open('docs/guide.md').waitFor()
  assert.equal(await open('docs/guide.md').evaluate(el => getComputedStyle(el).borderWidth), '0px')
  await open('docs/guide.md').click()
  await view.getByText('Only visible on opening').first().waitFor()
  await view.locator('.back').click()
  await open('docs/guide.md').waitFor()
  await open('BOARD.md').click()
  await view.getByText('Project').waitFor()
  await view.locator('.back').click()
  await view.getByText('Worker', { exact: true }).click()
  await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
  assert.equal(await view.locator('[data-size=continuation]').count(), 0)
  await open('USER.md').click()
  await view.getByText('none', { exact: true }).waitFor()
  assert.doesNotMatch(await view.textContent(), /Main only/)
  await view.locator('.back').click()
  await open('SHIFT.md').click()
  await view.getByText('docs/guide.md', { exact: true }).waitFor()
  assert.doesNotMatch(await view.textContent(), /extra.md/)
  await view.getByText('docs/guide.md', { exact: true }).click()
  await view.getByText('Only visible on opening').first().waitFor()
  await view.locator('.back').click()
  await toggle('Доступны по запросу')
  await toggle('Документация')
  await open('docs/guide.md').waitFor()
  await page.setViewportSize({ width: 390, height: 850 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('letter estimates open the last completion and handle archived letters expiring while the report is visible', async t => {
  const { page, url, cwd } = await workspace(t)
  const { archiveCall } = await import('../../runtime/archive/archive.mjs')
  const db = join(cwd, '.shift/history.db')
  const add = key => archiveCall(db, { action: 'begin', key, about: key, files: { 'board.md': 'BOARD', 'letter.md': key } })
  const latest = await add('Last completed')
  const prior = await add('Completed earlier')
  for (const id of [prior, latest]) await archiveCall(db, { action: 'finish', id, state: 'complete', about: 'Completed', limit: 10 })
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  await page.locator('[data-size=estimate] [aria-label]').click()
  await page.locator('#content').getByText('Last completed', { exact: true }).waitFor()
  await page.locator('.back').click()
  await page.locator('[data-size=saved] button').click()
  const arrow = page.getByRole('button', { name: `Открыть ${latest}`, exact: true })
  await arrow.waitFor()
  await archiveCall(db, { action: 'delete', id: latest })
  const failed = page.waitForResponse(r => r.url().endsWith('/history?id=' + latest + '&view=letter'))
  await arrow.click()
  assert.deepEqual(await (await failed).json(), { error: 'Unknown shift' })
  await page
    .locator('#error')
    .getByText(/Не удалось открыть сдвиг/)
    .waitFor()
})

test('decision tabs guard drafts before fetching and restore editing on a failed switch', async t => {
  const { cwd, page, url, run } = await workspace(t)
  const source = [
    '## Shared',
    '- One',
    '  Permanent',
    '\n'.repeat(40),
    '- Two',
    '  Permanent',
    '## Private',
    '- Three',
    '  Permanent worker',
  ].join('\n')
  await writeFile(join(cwd, '.shift/USER.md'), source)
  await page.goto(url)
  const loaded = page.waitForResponse('**/decisions?view=edit')
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[data-owner=permanent]')
  const cost = await editor.locator('[data-group-cost]').first().getAttribute('title')
  const sizes = (await loaded).url().replace('decisions?view=edit', 'sizes?id=main')
  const tree = await page.evaluate(async path => (await fetch(path)).json(), sizes)
  const owner = tree.included[0].children.find(item => item.target === 'decisions')
  assert.equal(Number(cost.match(/main (\d+)/)[1]), owner.children[0].tokens)
  const rule = editor.locator('li p').first()
  const panel = page.locator('[data-decision-editor=permanent]')
  const { promise: pending, resolve } = Promise.withResolvers()
  await page.route('**/decisions?view=edit', resolve, { times: 1 })
  await page.locator('[data-page=temporary]').click()
  const route = await pending
  assert.ok(await panel.evaluate(node => node.inert))
  await route.fulfill({ status: 500, json: { error: 'Offline' } })
  await page.locator('#error', { hasText: 'Offline' }).waitFor()
  assert.equal(await panel.evaluate(node => node.inert), false)
  await rule.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' draft')
  let requests = 0
  await page.route('**/decisions?view=edit', async route => {
    requests++
    await route.continue()
  })
  await page.locator('[data-page=temporary]').click()
  await page.locator('#error', { hasText: 'Сохраните' }).waitFor()
  assert.equal(requests, 0)
  assert.equal(await rule.textContent(), 'One draft')
  assert.equal(run('decisions'), source)
  await saveRecord(page)
  await page.locator('[data-page=temporary]').click()
  await page.locator('[data-owner=temporary]').waitFor()
  assert.equal(requests, 1)
  assert.match(run('decisions'), /One draft/)
})

test('OWNER budgets measure both roles and editing a mixed group preserves each recipient', async t => {
  const { cwd, page, url, run } = await workspace(t)
  const source = [
    '# Rules',
    '## Mixed',
    '- Only for main',
    '  Permanent main',
    '- For helpers',
    '  Permanent worker',
    '- Temporary',
    '  Until ready',
    '## Others',
    ...Array.from({ length: 80 }, (_, i) => `- Rule ${i} ${' keep'.repeat(36)}\n  Permanent main`),
  ].join('\n')
  await writeFile(join(cwd, '.shift/USER.md'), source)
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[name=record]')
  const totals = page.locator('[data-owner-budget] strong')
  await totals.first().waitFor()
  const values = (await totals.allTextContents()).map(Number)
  assert.ok(values[0] >= 3000 && values[1] < 100)
  const first = editor.locator('[aria-haspopup=listbox]').first()
  assert.equal(await first.textContent(), 'mixed')
  assert.deepEqual(await editor.locator('[data-rule-role]').evaluateAll(items => items.map(el => el.dataset.ruleRole)), ['main', 'worker'])
  const costs = editor.locator('[data-group-cost]')
  assert.equal(await costs.count(), 2)
  await editor.locator('li').first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  assert.match(
    run('decisions'),
    /Only for main updated\n {2}Permanent main\n- For helpers\n {2}Permanent worker\n- Temporary\n {2}Until ready/,
  )
  assert.equal(await first.textContent(), 'mixed')
  await page.locator('[data-page=temporary]').click()
  await editor.locator('li', { hasText: 'Temporary' }).waitFor()
  await costs.first().waitFor()
  assert.equal(await costs.count(), 1)
  const cost = await costs.first().getAttribute('title')
  assert.match(cost, /main \d+ · worker \d+/)
  await page.locator('[data-page=decisions]').click()
  await first.click()
  await page.getByRole('option', { name: 'worker' }).click()
  await saveRecord(page)
  assert.match(run('decisions'), /Only for main updated\n {2}Permanent worker\n- For helpers\n {2}Permanent worker/)
  const saved = (await totals.allTextContents()).map(Number)
  await page.setViewportSize({ width: 320, height: 720 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1280, height: 850 })
  const result = page.waitForResponse(r => r.url().endsWith('/sizes?id=main'))
  await page.locator('[data-page=sizes]').click()
  const tree = await (await result).json()
  const owner = tree.included[0].children.find(item => item.target === 'decisions')
  assert.equal(owner.tokens, saved[0])
  assert.deepEqual(
    owner.children.filter(item => item.kind === 'ownerGroup').map(item => item.path),
    ['Mixed', 'Others'],
  )
  await page.getByRole('button', { name: 'USER.md', exact: true }).click()
  await page.locator('[data-size=ownerGroup]').first().waitFor()
})

test('memory versions show local status and open an individual commit as plain text', async t => {
  const { page, run, cwd, url } = await workspace(t)
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 3\n')
  await archiveCall(join(cwd, '.shift/history.db'), {
    action: 'working-write',
    changes: { 'board.md': { text: '## Goal\n\n- Verify\n\n## Current focus\n\nTest' } },
  })
  assert.equal(run('backup', 'enable').state, 'local')
  run('idea', 'create', '<b>Versioned idea</b>')
  run('backup', 'sync')
  await page.goto(url)
  await page
    .getByText(/Memory versions|Версии памяти/)
    .first()
    .click()
  await page.getByText(/Local Git only|Только локальный Git/).waitFor()
  await page.getByText('Update ideas').click()
  await page.locator('pre').filter({ hasText: '<b>Versioned idea</b>' }).waitFor()
  assert.equal(await page.locator('pre b').count(), 0)
})

test('nested notes share a heading and keep keyboard navigation across branches', async t => {
  const { page, cwd, url } = await workspace(t)
  const file = 'guide.md'
  await writeFile(join(cwd, file), '# Guide\n## Settings\n### Read\nOpen\n### Save\nWrite\n## Other\n### Read\nInspect')
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit = true\n[docs]\ndirs = []\nshadow = ["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = await call({ action: 'shadow-inspect' })
  await call({
    action: 'shadow-annotate',
    revision,
    hints: [
      { section: 'Guide → Settings', text: 'Start here' },
      { section: 'Guide → Settings → Read', text: 'Read details' },
      { section: 'Guide → Settings → Save', text: 'Save details' },
      { section: 'Guide → Other → Read', text: 'Inspect details' },
    ],
  })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const panel = page.locator('[data-shadow-hints]')
  const cards = panel.locator('button[aria-pressed]')
  const titles = cards.locator('strong')
  await titles.last().waitFor()
  assert.deepEqual(await titles.allTextContents(), ['Settings', 'Read', 'Save', 'Read'])
  const settings = await titles.first().boundingBox()
  const child = await titles.nth(1).boundingBox()
  assert.ok(child.x > settings.x)
  assert.equal((await titles.nth(2).boundingBox()).x, child.x)
  assert.equal(await panel.getByText('Settings', { exact: true }).count(), 1)
  await panel.getByText('Other', { exact: true }).waitFor()
  await panel.getByRole('button', { name: /Settings Read/ }).click()
  await page.locator('article button[aria-pressed=true][aria-label*="Settings / Read"]').waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  assert.ok(await cards.last().evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await page.locator('article button[aria-pressed=true][aria-label*="Other / Read"]').waitFor()
  assert.equal(await panel.locator('button[tabindex="0"]').count(), 1)
  await page.keyboard.press('ArrowUp')
  assert.ok(await cards.nth(2).evaluate(el => el === document.activeElement))
})

test('Shadow Docs opens a unique heading path and keeps private hints outside the document', async t => {
  const { page, cwd, url } = await workspace(t)
  const file = 'manual.md'
  const source = '# Auth\n## Users\n### Refresh\nUser guide\n## Devices\n### Refresh\nDevice guide\n\n# Next\n'
  await writeFile(join(cwd, file), source)
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit = true\n[docs]\ndirs = []\nshadow = ["manual.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), request)
  const { revision } = await call({ action: 'shadow-inspect', file })
  await call({ action: 'shadow-write', file, revision, section: 'Auth → Users → Refresh', text: 'Check rotation' })
  await call({
    action: 'shadow-write',
    file,
    revision: (await call({ action: 'shadow-inspect', file })).revision,
    section: 'Virtual range',
    lines: '7-8',
    text: 'Device help',
  })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true })
  await refresh.first().waitFor()
  assert.equal(await refresh.count(), 2)
  await page
    .locator('li')
    .filter({ has: page.getByRole('button', { name: 'Users', exact: true }) })
    .last()
    .getByRole('button', { name: 'Refresh', exact: true })
    .click()
  await page.locator('article').getByText('User guide').waitFor()
  assert.equal(await page.locator('article').getByText('Device guide').count(), 0)
  await page
    .locator('[data-shadow-hints]')
    .getByText(/Check rotation/)
    .waitFor()
  const hints = page.locator('[data-shadow-hints]')
  assert.equal(await hints.locator('button strong').innerText(), 'Refresh')
  assert.match(await hints.innerText(), /Users/)
  assert.doesNotMatch(await hints.innerText(), /Device help/)
  assert.ok((await hints.boundingBox()).x > (await page.locator('article').boundingBox()).x)
  await hints.getByText('Check rotation').click()
  await page.locator('article button[aria-pressed="true"]').waitFor()
  assert.ok(await page.getByRole('button', { name: /^(Save|Сохранить)$/ }).isDisabled())
  assert.doesNotMatch(await hints.innerText(), /Auth →|Users →/)
  assert.doesNotMatch(await page.locator('article').innerText(), /Check rotation/)
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.getByRole('button', { name: 'Virtual range', exact: true }).click()
  await page.locator('article').getByText('Device guide').waitFor()
  await hints.getByText('Device help').click()
  await page.locator('article button[aria-pressed="true"]').waitFor()
  assert.equal(await page.locator('article').getByText('User guide').count(), 0)
  assert.doesNotMatch(await page.locator('article').innerText(), /Refresh|Device help/)
  assert.equal(await readFile(join(cwd, file), 'utf8'), source)
})

test('Shadow Docs edits MDX source and TXT ranges without interpreting syntax', async t => {
  const { page, cwd, url } = await workspace(t)
  const mdx = 'import Card from "./card.jsx"\r\n\r\n## Example\r\n<Card label={1 + 2} />\n<Card label={1 + 2} />\r\n## Next\r\nKeep\r\n'
  const txt = '# Literal\rMore\r\n  Body  \r\nEnd\r\n'
  await writeFile(join(cwd, 'page.mdx'), mdx)
  await writeFile(join(cwd, 'manual.txt'), txt)
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit = true\n[docs]\ndirs = []\nshadow = ["page.mdx", "manual.txt"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file: 'manual.txt', ...request })
  const { revision } = await call({ action: 'shadow-inspect' })
  const note = 'See body and compare the literal text in the second line with the original manual.'
  await call({ action: 'shadow-write', revision, section: 'Instructions', lines: '2', text: note })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: 'manual.txt', exact: true }).click()
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('[data-annotated][data-narrow] [aria-expanded=false]').click()
  const preview = page.locator('[data-shadow-hints]').getByText(note)
  await preview.waitFor()
  assert.ok(
    await preview.evaluate(el => el.scrollWidth === el.clientWidth && el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight)),
  )
  await preview.click()
  assert.equal(await page.locator('article textarea').evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '  Body  ')
  await page.setViewportSize({ width: 1280, height: 720 })
  for (const [file, title, expected, before, after] of [
    ['page.mdx', 'Example', mdx, '1 + 2', '2 + 3'],
    ['manual.txt', 'Instructions', txt, 'Body', 'Details'],
  ]) {
    await page.goto(url)
    await page.locator('[data-page=map]').click()
    await page.getByRole('button', { name: title, exact: true }).click()
    const field = page.locator('article textarea')
    const value = await field.inputValue()
    if (file.endsWith('.txt')) {
      await page.locator('[data-shadow-hints]').getByText(note).click()
      assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), value)
    }
    assert.ok(value.includes(before))
    assert.doesNotMatch(value, /Next|Literal|import Card/)
    await field.fill(value.replace(before, after))
    await field.fill(value)
    const save = page.getByRole('button', { name: /^(Save|Сохранить)$/ })
    assert.ok(await save.isDisabled())
    await field.fill(value.replace(before, after))
    const response = page.waitForResponse(r => r.url().includes('/document?') && r.request().method() !== 'GET')
    await field.press('Control+Enter')
    assert.ok((await response).ok())
    assert.equal(await readFile(join(cwd, file), 'utf8'), expected.replace(before, after))
    if (file.endsWith('.txt')) {
      await page.locator('[data-shadow-hints] [data-review]').waitFor()
      await page
        .locator('[data-shadow-hints]')
        .getByText(/(review|проверк)/)
        .waitFor()
    }
  }
})

test('Always opens in the sidebar and Shadow warnings filter only mapped sources', async t => {
  const { page, cwd, url } = await workspace(t)
  await writeFile(join(cwd, 'extra.txt'), '# Plain\nDo not parse')
  await writeFile(join(cwd, 'data.xml'), '<Card>Private text</Card>')
  await writeFile(join(cwd, 'source.mdx'), '<Card>Visible text</Card>')
  await writeFile(
    join(cwd, 'page.md'),
    '# Title\n<!-- toc -->\n- Old\n<!-- /toc -->\n## Current\n[secret](#doc/extra.txt) [source](#doc/source.mdx)',
  )
  await writeFile(
    join(cwd, '.shift/settings.toml'),
    'commit=true\n[files]\nalways=["extra.txt","data.xml"]\n[docs]\ndirs=[]\nshadow=["extra.txt","page.md","source.mdx"]\ntoc=true\nmax_lines=4',
  )
  await page.goto(url)
  const root = new URL(url)
  const api = root.origin + '/api/project/' + root.searchParams.get('project') + '/'
  assert.equal((await fetch(api + 'document?id=extra.txt&view=worker')).status, 400)
  for (const endpoint of ['map?view=worker', 'sizes?id=worker'])
    assert.doesNotMatch(await (await fetch(api + endpoint)).text(), /extra.txt|Do not parse/)
  await page.locator('#project-topics').getByRole('button', { name: 'data.xml', exact: true }).click({ timeout: 5000 })
  assert.equal(await page.locator('article pre').textContent({ timeout: 5000 }), '<Card>Private text</Card>')
  const item = page.locator('#project-topics').getByRole('button', { name: 'extra.txt', exact: true })
  await item.click({ timeout: 5000 })
  const field = page.locator('article textarea')
  assert.equal(await field.inputValue({ timeout: 5000 }), '# Plain\nDo not parse')
  await field.fill('Keep me')
  const response = page.waitForResponse(r => r.url().includes('/document?') && r.request().method() !== 'GET')
  await field.press('Control+Enter')
  assert.ok((await response).ok())
  assert.equal(await readFile(join(cwd, 'extra.txt'), 'utf8'), 'Keep me')
  await page.locator('[data-page=sizes]').click()
  for (const key of ['sizeOver', 'sizeToc', 'sizeMissingDescription']) {
    await page.locator('[data-filter=' + key + ']').click()
    const list = await page.locator('[data-budget] ul').innerText()
    assert.match(list, /page.md/)
    assert.doesNotMatch(list, /extra.txt/)
  }
  const view = page.locator('#content')
  await view.getByText('Worker', { exact: true }).click()
  await view.locator('[data-filter=sizeToc]').click()
  await view.locator('[data-budget] ul').getByText('page.md', { exact: true }).click()
  const denied = page.waitForResponse(r => r.url().includes('document?id=extra.txt&view=worker'), { timeout: 5000 })
  await view.getByText('secret', { exact: true }).click({ timeout: 5000 })
  assert.equal((await denied).status(), 400)
  assert.doesNotMatch(await view.textContent(), /Keep me/)
  await view.getByText('source', { exact: true }).click({ timeout: 5000 })
  assert.equal(await view.locator('article pre').textContent({ timeout: 5000 }), '<Card>Visible text</Card>')
  assert.equal(await view.locator('textarea,[contenteditable=true]').count(), 0)
})

test('the section picker saves the full Shadow path even when a hint looks like a pin', async t => {
  const { page, run, url, cwd } = await workspace(t)
  const file = 'guide.md'
  await writeFile(join(cwd, file), '# Guide\n## Setup\nStart here.')
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit = true\n[docs]\ndirs = []\nshadow = ["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = await call({ action: 'shadow-inspect' })
  await call({ action: 'shadow-write', revision, section: 'Guide → Setup', text: 'pinned:' })
  const row = run('case', 'create', 'Setup link')
  await page.goto(url)
  await page.locator('.card').click()
  await page.locator('[contenteditable=true][name=description]').click()
  await page.keyboard.type('/section')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Guide → Setup · guide.md', exact: true }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(run('case', 'show', row.id).description.includes('#doc/guide.md/' + encodeURIComponent('Guide → Setup') + ')'))
})

test('Shadow Docs margin follows source blocks both ways, pauses for drafts and adapts to a phone', async t => {
  const { page, cwd, url } = await workspace(t)
  const file = 'notes.md'
  const original = '# A\n## Repeat\n\nFirst\n\n# B\n## Repeat\n\nSecond\n\n'
  await writeFile(join(cwd, file), original)
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["notes.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = await call({ action: 'shadow-inspect' })
  await call({
    action: 'shadow-annotate',
    revision,
    hints: [
      { section: '', text: 'File note' },
      { section: 'A → Repeat', text: 'First note' },
      { section: 'B → Repeat', text: 'Second note' },
      { section: 'Excerpt', text: 'Passage note', lines: '9' },
    ],
  })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const notes = page.locator('[data-shadow-hints]')
  const toggle = page.locator('[data-annotated] [aria-expanded]')
  const markers = page.locator('article button[aria-pressed]')
  const text = page.locator('article [name=record]')
  const save = page.getByRole('button', { name: /^(Save|Сохранить)$/ })
  const trailing = text.locator('p').last()
  await trailing.hover()
  assert.equal((await trailing.innerText()).trim(), '')
  await page.locator('article .md-rail button').last().click()
  await page.locator('.md-popup:visible').getByRole('button', { name: 'Удалить блок' }).click()
  assert.equal(await text.locator('p').last().innerText(), 'Second')
  assert.ok(await save.isDisabled())
  assert.equal(await notes.locator('[role=status]').count(), 0)
  await notes.getByText('Second note').click()
  await page.locator('article button[aria-pressed=true]').waitFor()
  assert.equal(await markers.count(), 3)
  const mark = await markers.nth(1).boundingBox()
  const heading = await text.locator('h2').last().boundingBox()
  assert.ok(Math.abs(mark.y - heading.y) < 2)
  assert.equal(await markers.nth(1).getAttribute('aria-pressed'), 'true')
  const firstMarker = await markers.first().elementHandle()
  await toggle.click()
  await notes.waitFor({ state: 'hidden' })
  assert.ok(await firstMarker.evaluate(el => el.isConnected))
  await markers.first().click()
  await notes.waitFor()
  await notes.locator('[aria-pressed=true]').getByText('First note').waitFor()
  await text.getByText('Second').click()
  await notes.locator('[aria-pressed=true]').getByText('Passage note').waitFor()
  assert.ok(await save.isDisabled())
  await page.keyboard.press('End')
  await page.keyboard.insertText(' other')
  await notes.locator('[role=status]').waitFor()
  assert.equal(await markers.count(), 0)
  assert.ok(await notes.locator('button', { hasText: 'Passage note' }).isDisabled())
  await page.keyboard.press('Control+z')
  await markers.first().waitFor()
  assert.ok(await save.isDisabled())
  await page.setViewportSize({ width: 1024, height: 700 })
  await notes.waitFor({ state: 'hidden' })
  await toggle.click()
  await notes.waitFor()
  const sidebar = page.locator('#sidebar')
  assert.ok((await notes.boundingBox()).x >= (await sidebar.boundingBox()).width)
  await page.mouse.click(120, 120)
  await notes.waitFor({ state: 'hidden' })
  await page.locator('#collapse button').click()
  await toggle.click()
  await notes.waitFor()
  assert.ok(await notes.evaluate(node => node.matches(':modal')))
  assert.ok((await notes.boundingBox()).x >= (await sidebar.boundingBox()).width)
  await page.keyboard.press('Escape')
  await notes.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1440, height: 700 })
  await page.locator('[data-annotated]:not([data-narrow])').waitFor()
  await notes.waitFor()
  assert.ok(
    (await notes.boundingBox()).x >= (await page.locator('article').boundingBox()).x + (await page.locator('article').boundingBox()).width,
  )
  await page.setViewportSize({ width: 375, height: 700 })
  await notes.waitFor({ state: 'hidden' })
  await markers.first().click()
  await notes.waitFor()
  await notes.getByText('Second note').click()
  await notes.waitFor({ state: 'hidden' })
  assert.equal(await markers.nth(1).getAttribute('aria-pressed'), 'true')
  await toggle.click()
  await notes.waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.keyboard.press('Escape')
  await notes.waitFor({ state: 'hidden' })
  await toggle.click()
  await notes.waitFor()
  const sheet = await notes.boundingBox()
  await page.mouse.move(sheet.x + sheet.width / 2, sheet.y + 10)
  await page.mouse.down()
  await page.mouse.move(sheet.x + sheet.width / 2, sheet.y + 96, { steps: 4 })
  await page.mouse.up()
  await notes.waitFor({ state: 'hidden' })
  await text.getByText('Second').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' update')
  await save.click()
  await page.locator('[data-shadow-hints] [data-review]').first().waitFor({ state: 'attached' })
  await page.locator('article [data-candidate]').first().waitFor()
  assert.equal(await markers.count(), 1)
  assert.equal(await page.locator('article button[data-candidate]').count(), 0)
  await toggle.click()
  await notes.locator('[data-review]').first().waitFor()
  assert.equal(await notes.evaluate(el => el.style.translate), '')
  assert.ok(await notes.locator('button[data-review]').first().isDisabled())
  assert.doesNotMatch(await notes.innerText(), /Second note|Passage note/)
  assert.equal(await readFile(join(cwd, file), 'utf8'), original.replace('Second', 'Second update'))
})

test('annotation lists and markers each take one Tab stop and restore keyboard focus', async t => {
  const { page, cwd, url } = await workspace(t)
  const file = 'notes.md'
  const summary = 'Long guidance including ' + 'an/unbroken/path/'.repeat(12)
  const source = '## Start\n\nFirst paragraph\n\n## Old\n\nWas here\n\n## Last\n\nRemember this line'
  await writeFile(join(cwd, file), source)
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["notes.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = await call({ action: 'shadow-inspect' })
  await call({
    action: 'shadow-annotate',
    revision,
    hints: [
      { section: 'Start', text: summary },
      { section: 'Old', text: 'Check this' },
    ],
  })
  await writeFile(join(cwd, file), source.replace('Was here', 'Updated'))
  const updated = await call({ action: 'shadow-inspect' })
  await call({ action: 'shadow-pin', section: 'Remember', lines: '11', text: '', revision: updated.revision })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const notes = page.locator('[data-shadow-hints]')
  const cards = notes.locator('button[aria-pressed]')
  const markers = page.locator('article button[aria-pressed]')
  const focused = locator => locator.evaluate(el => el === document.activeElement && el.tabIndex === 0)
  const stops = async () => {
    for (const group of [cards, markers]) assert.equal(await group.evaluateAll(nodes => nodes.filter(el => el.tabIndex === 0).length), 1)
  }
  const preview = notes.getByText(summary)
  await preview.waitFor()
  assert.ok(await preview.evaluate(el => el.scrollWidth > el.clientWidth))
  assert.ok(await cards.nth(1).isDisabled())
  assert.match(await cards.last().innerText(), /Закреплено/)
  await stops()
  await markers.first().press('Enter')
  await notes.locator('[aria-pressed=true]:focus').waitFor()
  assert.ok(await preview.evaluate(el => el.scrollWidth === el.clientWidth && el.offsetHeight > 40))
  await page.keyboard.press('ArrowDown')
  assert.ok(await focused(cards.nth(1)))
  await page.keyboard.press('Enter')
  assert.equal(await markers.first().getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('ArrowDown')
  assert.ok(await focused(cards.last()))
  await page.keyboard.press('Escape')
  await notes.waitFor({ state: 'hidden' })
  assert.ok(await focused(markers.first()))
  await page.keyboard.press('ArrowDown')
  assert.ok(await focused(markers.last()))
  await page.keyboard.press('Enter')
  await notes.locator('[data-pin]:focus').waitFor()
  await stops()
  await page.keyboard.press('Home')
  assert.ok(await focused(cards.first()))
  await page.keyboard.press('Enter')
  await cards.first().getByText(summary).waitFor()
  assert.equal(await markers.first().getAttribute('aria-pressed'), 'true')
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('[data-annotated][data-narrow]').waitFor()
  await notes.waitFor({ state: 'hidden' })
  const toggle = page.locator('[data-annotated] [aria-expanded]')
  assert.ok(await toggle.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await notes.locator('button[aria-pressed]:focus').waitFor()
  await page.keyboard.press('End')
  assert.ok(await focused(cards.last()))
  assert.ok(await notes.evaluate(el => el.scrollWidth === el.clientWidth))
  await page.keyboard.press('Escape')
  assert.ok(await toggle.evaluate(el => el === document.activeElement))
  await markers.last().press('Enter')
  await notes.locator('[data-pin]:focus').waitFor()
  const sheet = await notes.boundingBox()
  const last = await cards.last().boundingBox()
  // The focused card must stay above the sheet's bottom fade.
  assert.ok(Math.round(sheet.y + sheet.height - last.y - last.height) >= 24)
  const mark = await markers.last().boundingBox()
  assert.ok(mark.y + mark.height < sheet.y)
  assert.ok(mark.y > (await toggle.boundingBox()).y + (await toggle.boundingBox()).height)
  await page.keyboard.press('Escape')
  assert.ok(await focused(markers.last()))
})

test('Escape and reopening a note keep the focused marker and long paragraphs in place', async t => {
  const { page, cwd, url } = await workspace(t)
  const file = 'guide.md'
  const paragraph = 'A paragraph of text that wraps as the page width changes. '.repeat(120)
  await writeFile(join(cwd, file), paragraph + '\n\n## Middle\n\n' + paragraph)
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["guide.md"]')
  const db = join(cwd, '.shift/history.db')
  const { revision } = await archiveCall(db, { action: 'shadow-inspect', file })
  await archiveCall(db, { action: 'shadow-write', file, revision, section: 'Middle', text: 'Check the passage' })
  await page.setViewportSize({ width: 1190, height: 640 })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const marker = page.locator('article button[aria-pressed]')
  await page.locator('[data-shadow-hints]').waitFor()
  await marker.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const start = await marker.boundingBox()
  await marker.press('Enter')
  await page.locator('[data-shadow-hints] button[aria-pressed=true]:focus').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-shadow-hints]').waitFor({ state: 'hidden' })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.ok(await marker.evaluate(el => el === document.activeElement))
  const visible = async () => {
    const box = await marker.boundingBox()
    assert.ok(box.y >= 48 && box.y + box.height <= 640, JSON.stringify(box))
    assert.deepEqual(box, start)
  }
  await visible()
  await page.keyboard.press('Enter')
  await page.locator('[data-shadow-hints] button[aria-pressed=true]:focus').waitFor()
  await visible()
})

test('a long margin follows the reading position and both kinds of table scroll on a phone', async t => {
  const { page, cwd, url } = await workspace(t)
  const file = 'guide.md'
  const hints = Array.from({ length: 40 }, (_, i) => ({ section: 'Part ' + i, text: 'Advice ' + i }))
  const table = '| Action | Source | Consumer | Test |\n|---|---|---|---|\n| Change | Code | Reader | Check |'
  const source =
    hints.map(item => '## ' + item.section + '\n\nText').join('\n\n') + '\n\n' + table + '\n\n' + table.replace('Code', '<kbd>Code</kbd>')
  await writeFile(join(cwd, file), source)
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = await call({ action: 'shadow-inspect' })
  await call({ action: 'shadow-annotate', revision, hints })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const markers = page.locator('article button[aria-pressed]')
  const marker = markers.nth(20)
  const leading = markers.first()
  await leading.click()
  const top = await page.locator('[data-shadow-hints] button[aria-pressed=true]').boundingBox()
  assert.ok(Math.abs(top.y + top.height / 2 - (await leading.boundingBox()).y - 12) < 70)
  await marker.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await marker.click()
  const selected = page.locator('[data-shadow-hints] button[aria-pressed=true]')
  await selected.getByText('Advice 20').waitFor()
  await page.waitForFunction(() => {
    const center = el => el.getBoundingClientRect().top + el.offsetHeight / 2
    return (
      Math.abs(
        center(document.querySelector('article button[aria-pressed=true]')) -
          center(document.querySelector('[data-shadow-hints] button[aria-pressed=true]')),
      ) < 2
    )
  })
  await page.mouse.move(0, 0)
  await page.evaluate(() => scrollTo(0, 0))
  await page.waitForFunction(() => {
    const first = document.querySelector('[data-shadow-hints] button[aria-pressed]')
    return first.getBoundingClientRect().top >= first.parentElement.getBoundingClientRect().top
  })
  assert.match(await selected.innerText(), /Advice 20/)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 })
    await page.locator('[data-annotated][data-narrow]').waitFor()
    for (const selector of ['.tableWrapper', '[data-source-block]']) {
      const table = page.locator('article ' + selector + ' table')
      assert.ok(
        await table.evaluate(el => {
          const wrapper = el.parentElement
          wrapper.scrollLeft = 100
          return wrapper.scrollLeft > 0 && Array.from(el.rows[0].cells).every(cell => cell.offsetWidth >= 120)
        }),
      )
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
})

test('Shadow Code opens only the verified selection with its explanation and checks old links again', async t => {
  const { page, cwd, url, run } = await workspace(t)
  await writeFile(join(cwd, '.shift/settings.toml'), 'commit=true\n[docs]\ndirs=[]\nshadow=["guide.md"]')
  await writeFile(join(cwd, 'guide.md'), '# Delivery\n\n## Retries\n\nStop retrying after a receipt.\n\n## Storage\nUnrelated topic')
  const source = join(cwd, 'deliver.ts')
  const declaration = 'export function shouldRetry(received: boolean) {\n  return !received\n}'
  const code = 'const adjacent = 1; ' + declaration + '; const hidden = 42'
  await writeFile(source, code)
  const target = { path: 'deliver.ts', symbol: 'shouldRetry', focus: true }
  const binding = { path: 'guide.md', section: 'Delivery → Retries', reason: 'Verified retry behavior.', sources: [target] }
  await writeFile(join(cwd, 'binding.json'), JSON.stringify(binding))
  const args = ['source', '--from', 'binding.json']
  run(...args, '--revision', run(...args).revision)
  const endpoint = new URL('/api/project/' + new URL(url).searchParams.get('project') + '/code', url)
  const get = async key => (await page.request.get(endpoint.href + (key ? '?id=' + key : ''))).json()
  const [link] = await get()
  assert.equal(link.excerpt, undefined)
  assert.equal(await get('deliver.ts'), null)
  assert.equal((await get(link.point)).excerpt.snippet, declaration)
  await page.goto(url)
  await page.locator('[data-page=code]').click()
  const row = page.getByRole('button', { name: /deliver.ts/ })
  const dialog = page.getByRole('dialog')
  await row.press('Enter')
  await dialog.waitFor()
  assert.equal(await dialog.locator('code').first().textContent(), declaration)
  assert.match(await dialog.innerText(), /Stop retrying after a receipt/)
  assert.doesNotMatch(await dialog.innerText(), /Unrelated topic|adjacent|hidden/)
  assert.equal(await dialog.locator('[contenteditable],textarea').count(), 0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await row.evaluate(node => node === document.activeElement), true)
  await page.setViewportSize({ width: 320, height: 568 })
  await writeFile(source, '\n' + code)
  await row.click()
  await dialog.getByText(/Строки сместились/).waitFor()
  assert.match(await dialog.innerText(), /L2-4/)
  await dialog.getByText('Открыть запись').click()
  await page.locator('#content [contenteditable=true]').first().waitFor()
  await dialog.waitFor({ state: 'hidden' })
  await row.waitFor()
  await row.click()
  await dialog.waitFor()
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth))
  const close = dialog.getByRole('button', { name: 'Закрыть' })
  assert.ok(await close.evaluate(node => node.offsetHeight >= 44 && node.offsetWidth >= 44))
  assert.equal(await dialog.getByText('Открыть запись').count(), 0)
  await dialog.locator('pre').focus()
  assert.ok(await dialog.locator('pre').evaluate(node => node.scrollWidth > node.clientWidth))
  await close.click()
  await writeFile(source, code.replace('!received', 'received'))
  assert.equal(await get(link.point), null)
  await row.click()
  await row.getByText(/Проверьте привязку/).waitFor()
  assert.equal(await row.isDisabled(), true)
  assert.doesNotMatch(await row.innerText(), /L1/)
  assert.equal(await dialog.count(), 0)
})
