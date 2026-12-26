import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { test, textOrigin, workspace } from './fixture.mjs'

test('case views, decisions and document editors align their toolbars and content', async () => {
  const { page, cwd, url, run } = await workspace()
  run('case', 'create', 'Example')
  await writeFixture(join(cwd, '.shift/decisions'), '## Access\n\n- One rule\n  Permanent')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  await writeFixture(join(cwd, 'guide.md'), '# Guide\n\n' + 'Paragraph\n\n'.repeat(70))
  const db = join(cwd, '.shift/history.db')
  const { revision } = (await archiveCall(db, { action: 'shadow-inspect', file: 'guide.md', prepare: true })).prepared
  await archiveCall(db, { action: 'shadow-write', file: 'guide.md', revision, section: 'Introduction', lines: '1', text: 'Note' })
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto(url)
  const top = async selector => (await page.locator(selector).first().boundingBox()).y
  const canvas = await top('.board')
  const action = await top('.new-case')
  await page.locator('[data-page=list]').click()
  assert.equal(await top('.case-row'), canvas)
  await page.locator('[data-page=decisions]').click()
  const save = '#content button[data-variant=solid]'
  await page.locator('[data-decision-budget]').waitFor()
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

test('classic scrollbars keep the notes mode and the reading column stable beside a short page', async () => {
  // The usual headless browser hides scrollbars even for overflowing pages.
  const { page, cwd, url } = await workspace({ ignoreDefaultArgs: ['--hide-scrollbars'] })
  await page.setViewportSize({ width: 1440, height: 800 })
  const file = 'guide.md'
  const hints = Array.from({ length: 12 }, (_, i) => ({ section: 'Note ' + i, text: 'Read here', lines: String(i + 1) }))
  await writeFixture(join(cwd, file), hints.map(hint => hint.section).join('\n'))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({ action: 'shadow-annotate', revision, hints })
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

test('ideas, shifts, context, journal and documents share a viewport-centered reading column', async () => {
  const { page, url, cwd } = await workspace()
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, 'docs/guide.md'), `## Guide\n\n${'long'.repeat(80)}`)
  await writeFixture(join(cwd, '.shift/map'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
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
  await page.locator('article button', { hasText: 'guide.md' }).first().click()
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

test('empty editors keep block controls beside the first line and reachable before any pointer move', async () => {
  const { page, url } = await workspace()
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

test('editor hints leave the caret clear even when the task checkbox changes width', async () => {
  const { page, url } = await workspace()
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

test('block actions align with the first line of headings, nested content and the continuation hint', async () => {
  const { page, run, url } = await workspace()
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
      `${selector} offsets ${offsets.join(', ')}`,
    )
  }
  await controls.first().click()
  await page.getByRole('button', { name: 'Заголовок 2', exact: true }).click()
  await page.keyboard.insertText('At the end')
  await editor.locator('h2:last-child', { hasText: 'At the end' }).waitFor()
})

test('idea references align block actions with the underlined first line', async () => {
  const { page, run, url } = await workspace()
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

test('idea, point and comment stay under the pointer on entry', async () => {
  const { page, url, run } = await workspace()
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

test('long titles and multiline source tags keep their bounds on click', async () => {
  const { page, url, run } = await workspace()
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

test('capital letters and icons share the vertical center of toolbar buttons', async () => {
  const { page, url } = await workspace()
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
