import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { dragWithGuide, saveRecord, test, workspace } from './fixture.mjs'

test('owner navigation hides groups and keeps both directions of a legacy footnote', async () => {
  const { page, cwd, url } = await workspace()
  const owner = join(cwd, '.shift/decisions')
  await writeFixture(owner, '## [Other](docs/guide.md)\n\nText[^1]\n\n[^1]: Source')
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  await page.locator('article h2', { hasText: 'Other' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Other', exact: true }).count(), 0)
  await page.locator('article sup a').click()
  await page.locator('article li[data-focus]').waitFor()
  await page.locator('article li a').click()
  await page.locator('article sup a[data-focus]').waitFor()
  await writeFixture(owner, '')
  await page.locator('[data-page=decisions]').click()
  await page.locator('article [name=record] p:has(br)').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Исходник', exact: true }).count(), 0)
  assert.equal(await page.locator('#content pre').count(), 0)
})

test('a new DECISIONS bullet with a hard break keeps the duration of both decisions', async () => {
  const { page, run, cwd, url } = await workspace()
  const initial = '# Owner\n\n## Policy\n\n- Existing rule\n  Until merged'
  await writeFixture(join(cwd, '.shift/decisions'), initial)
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

test('erasing decision text never demotes a group or merges its rules', async () => {
  const { page, run, cwd, url } = await workspace()
  const source = '# Owner\n\n## Language\n\n- One\n  Permanent main\n- Two\n  Permanent main\n\n## Deploy\n\n- Verify\n  Until done'
  await writeFixture(join(cwd, '.shift/decisions'), source)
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
    const title = page.locator(`[data-decisions=${section === 'temporary' ? 'temporary' : 'permanent'}] h2`)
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

test('built-in rules are first, read-only, role-specific and independent of the editable draft', async () => {
  const { page, cwd, url, run } = await workspace()
  const initial = '- Project choice\n  Permanent main'
  await writeFixture(join(cwd, '.shift/decisions'), initial)
  await page.goto(url)
  const builtins = page.locator('[data-page=builtins]')
  const content = page.locator('#content')
  const response = page.waitForResponse(r => r.url().endsWith('/builtins'))
  await builtins.click()
  const result = await response
  assert.equal((await fetch(result.url(), { method: 'POST' })).status, 405)
  const profiles = await result.json()
  assert.doesNotMatch(JSON.stringify(profiles), /Project choice/)
  await content.getByRole('button', { name: 'Исходный текст' }).click()
  const raw = content.locator('pre')
  assert.equal(await raw.textContent(), profiles.main[3])
  assert.equal(await content.locator('[data-decision-editor],[name=record],[contenteditable=true]').count(), 0)
  assert.equal(await content.getByRole('button', { name: 'Сохранить' }).count(), 0)
  const tabs = content.locator('[data-slot=segmented-control-item]')
  const select = content.locator('[data-slot=select-trigger]')
  assert.equal(await select.isVisible(), false)
  for (const [label, text] of [
    ['Main · уровень 1', profiles.main[1]],
    ['Main · уровень 2', profiles.main[2]],
    ['Main · уровень 3', profiles.main[3]],
    ['Worker · чтение', profiles.worker.read],
    ['Worker · правка знаний', profiles.worker.edit],
    ['Worker · без инструментов', profiles.worker.context],
  ]) {
    await tabs.filter({ hasText: label }).click()
    assert.equal(await raw.textContent(), text)
  }
  await page.setViewportSize({ width: 320, height: 680 })
  assert.equal(await tabs.first().isVisible(), false)
  assert.equal(await select.innerText(), 'Worker · без инструментов')
  await select.click()
  await page.getByRole('option', { name: 'Worker · чтение', exact: true }).click()
  assert.equal(await raw.textContent(), profiles.worker.read)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await page.setViewportSize({ width: 1280, height: 800 })
  assert.equal(await content.locator('[data-slot=segmented-control-item][data-checked]').innerText(), 'Worker · чтение')
  await page.locator('[data-page=decisions]').click()
  const row = content.locator('[name=record] li').first()
  await row.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' revised')
  await builtins.click()
  await row.getByText(/revised/).waitFor()
  await saveRecord(page)
  await builtins.click()
  await content
    .locator('article')
    .getByText(/Keeping Shift records current is your responsibility/)
    .waitFor()
  assert.equal(run('decisions'), initial.replace('choice', 'choice revised'))
  await page.reload()
  await content
    .locator('article')
    .getByText(/Keeping Shift records current is your responsibility/)
    .waitFor()
})

test('both decision editors offer only group and rule beside the read-only page', async () => {
  const { page, run, cwd, url } = await workspace()
  const initial = '# Решения\n\n## Работа с делами\n\n- Сохранить итог.\n  Permanent'
  await writeFixture(join(cwd, '.shift/decisions'), initial)
  await page.goto(url)
  const permanent = page.locator('[data-page=decisions]')
  await permanent.click()
  assert.deepEqual(await permanent.locator('..').locator('button').allTextContents(), ['Встроенные', 'Постоянные', 'Временные'])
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

test('user decisions infer the duration, edit a condition and preserve a concurrent CLI change', async () => {
  const { page, run, cwd, url } = await workspace()
  await writeFixture(join(cwd, '.shift/decisions'), 'none')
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

test('a grouped owner edit keeps linked tasks, formatted conditions and the other category', async () => {
  const { page, cwd, url, run } = await workspace()
  const initial =
    '# Owner\r\n\r\n## [Deploy](docs/deploy.md)\r\n\r\n- First\r\n  [tasks CASE-5] · Permanent\r\n- **Second**\r\n  [tasks CASE-2, CASE-3] · Until `done`\r\n'
  await writeFixture(join(cwd, '.shift/decisions'), initial)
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

test('owner headings and rules keep their positions when editing starts', async () => {
  const { page, cwd, url } = await workspace()
  await writeFixture(join(cwd, '.shift/decisions'), '## First\n\n- First rule\n  Permanent\n\n## Second\n\n- Second rule\n  Permanent')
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

test('a CLI issue number in an expiry condition keeps its whole group editable', async () => {
  const { page, url, run } = await workspace()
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

test('narrow decision headings use the full line and keep the saved costs and recipient below the text', async () => {
  const { page, cwd, url, run } = await workspace()
  const title = 'Документация'
  await writeFixture(join(cwd, '.shift/decisions'), `## ${title}\n\n- Version\n  Permanent main\n- Review\n  Until approved`)
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const heading = page.locator('[name=record] h2')
  const cost = heading.locator('[data-group-cost]')
  const recipient = heading.locator('[aria-haspopup=listbox]')
  await cost.waitFor()
  await page.setViewportSize({ width: 320, height: 640 })
  const lines = (start = 0) =>
    heading.evaluate((node, offset) => {
      const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()
      const range = document.createRange()
      range.setStart(text, offset)
      range.setEnd(text, text.length)
      return [...new Set(Array.from(range.getClientRects(), rect => rect.bottom))]
    }, start)
  assert.equal((await lines()).length, 1)
  await heading.click({ position: { x: 10, y: 10 } })
  await page.keyboard.press('End')
  await page.keyboard.insertText(' приложения')
  const wrapped = await lines()
  assert.equal(wrapped.length, 2)
  assert.deepEqual(await lines(title.length + 1), [wrapped[1]])
  const label = await cost.boundingBox()
  const button = await recipient.boundingBox()
  assert.ok(Math.min(label.y, button.y) >= wrapped.at(-1))
  assert.ok(label.width > 0 && label.x >= 0 && label.x + label.width <= button.x)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await recipient.click()
  await page.getByRole('option', { name: 'worker' }).click()
  await saveRecord(page)
  assert.match(run('decisions'), /## Документация приложения\n\n- Version\n  Permanent worker/)
})

test('permanent group recipients expand around the current choice and cover new rules', async () => {
  const { page, url, run } = await workspace()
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

test('the user gutter stays in place between a group heading and an empty view', async () => {
  const { page, url, run } = await workspace()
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

test('owner headings move whole groups with their recipient, conditions and ungrouped prefix intact', async () => {
  const { page, cwd, url, run } = await workspace()
  const prefix = '- Ungrouped\n  Permanent'
  const a = '## Alpha\n\n- One\n  Permanent main\n- Two\n  Permanent main'
  const b = '## Beta\n\n- Three\n  Permanent worker\n- Four\n  Permanent worker'
  const c = '## Gamma\n\n- Five\n  Until ready\n- Six\n  Until deployed'
  const d = '## Delta\n\n- Seven\n  Until reviewed'
  const source = [prefix, a, b, c, d].join('\n\n')
  await writeFixture(join(cwd, '.shift/decisions'), source)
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

test('literal tags and repeated owner headings keep the original recipients and matching temporary rules', async () => {
  const { page, cwd, url, run } = await workspace()
  const a = '## Alpha\n\n- First <path>\n  Permanent worker\n- Wait A\n  Until ready'
  const b = '## Beta <kbd>Tab</kbd>\n\n- Private <src>\n  Permanent main\n- Next\n  Permanent main\n- Wait B\n  Until ready'
  const c = '## Alpha\n\n- Last\n  Permanent\n- Wait C\n  Until checked'
  await writeFixture(join(cwd, '.shift/decisions'), [a, b, c].join('\n\n'))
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

test('owner list controls follow a single rule for insert, drag, duplicate and delete', async () => {
  const { page, cwd, url, run } = await workspace()
  const long = 'A long decision '.repeat(13).trim()
  const source = `## Group\n\n- ${long}\n  Permanent main\n- Second\n  Permanent main\n- Third\n  Permanent main`
  await writeFixture(join(cwd, '.shift/decisions'), source)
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

test('temporary owner list controls move the condition with its rule', async () => {
  const { page, cwd, url, run } = await workspace()
  const first = '- First\n  Until reviewed'
  const second = '- Second\n  Until #123 closes'
  const third = '- Third\n  Until ready'
  await writeFixture(join(cwd, '.shift/decisions'), `## Group\n\n${first}\n${second}\n${third}`)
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

test('unnamed and migrated permanent groups start shared and a moved rule adopts its destination', async () => {
  const { page, cwd, run, url } = await workspace()
  await writeFixture(
    join(cwd, '.shift/decisions'),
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

test('decision tabs guard drafts before fetching and restore editing on a failed switch', async () => {
  const { cwd, page, url, run } = await workspace()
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
  await writeFixture(join(cwd, '.shift/decisions'), source)
  await page.goto(url)
  const loaded = page.waitForResponse('**/decisions?view=edit')
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[data-decisions=permanent]')
  const cost = await editor.locator('[data-group-cost]').first().getAttribute('title')
  const sizes = (await loaded).url().replace('decisions?view=edit', 'sizes?id=main')
  const tree = await page.evaluate(async path => (await fetch(path)).json(), sizes)
  const owner = tree.included[0].children.find(item => item.target === 'decisions')
  assert.equal(Number(cost.match(/main (\d+)/)[1]), owner.children.find(row => row.kind === 'decisionGroup').tokens)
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
  await page.locator('[data-decisions=temporary]').waitFor()
  assert.equal(requests, 1)
  assert.match(run('decisions'), /One draft/)
})

test('DECISIONS budgets measure both roles and editing a mixed group preserves each recipient', async () => {
  const { cwd, page, url, run } = await workspace()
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
  await writeFixture(join(cwd, '.shift/decisions'), source)
  await page.goto(url)
  await page.locator('[data-page=decisions]').click()
  const editor = page.locator('[name=record]')
  const totals = page.locator('[data-decision-budget] strong')
  await totals.first().waitFor()
  const values = (await totals.allTextContents()).map(Number)
  assert.ok(values[0] >= 3000 && values[1] < 3000)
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
  assert.ok(owner.children.every(row => row.kind !== 'builtins'))
  const workerTree = await (await fetch((await result).url().replace('id=main', 'id=worker'))).json()
  assert.equal(workerTree.included[0].children.find(item => item.target === 'decisions').tokens, saved[1])
  assert.deepEqual(
    owner.children.filter(item => item.kind === 'decisionGroup').map(item => item.path),
    ['Mixed', 'Others'],
  )
  await page.getByRole('button', { name: 'decisions', exact: true }).click()
  await page.locator('[data-size=decisionGroup]').first().waitFor()
})
