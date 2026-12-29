import assert from 'node:assert/strict'
import { mkdir, readFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { readFixture, writeFixture } from '../../../core/test/project-fixture.ts'
import { dragWithGuide, saveRecord, test, textOrigin, workspace } from './fixture.mjs'

test('visual Markdown preserves unsupported blocks and their original source when another paragraph changes', async () => {
  const { page, run, url } = await workspace()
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

test('visual Markdown adds blocks from the gutter and slash menu, reorders and undoes without editing source', async () => {
  const { page, run, url } = await workspace()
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

test('visual Markdown selection formats text and links to another case using its stable ID', async () => {
  const { page, run, url } = await workspace()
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

test('document and list editors respect the same form locks and dispose their menus', async () => {
  const { page, run, url } = await workspace()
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

test('visual Markdown pastes a table, edits a cell and keeps raw HTML inert', async () => {
  const { page, run, url } = await workspace()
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

test('visual Markdown formats short items and sends a formatted reply from the block editor', async () => {
  const { page, run, url } = await workspace()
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
  await page.locator('#back-to-canvas').click()
  await page.locator('[data-page=ideas]').click()
  const capture = page.locator('[name=idea]')
  await capture.fill('Idea')
  await capture.getByText('Idea', { exact: true }).dblclick()
  await button('Курсив').click()
  await capture.press('Control+Enter')
  await page.locator('[data-idea] em').waitFor()
})

test('visual Markdown uses English shortcuts in Russian, with a mapped section picker and literal code', async () => {
  const { page, run, url, cwd } = await workspace()
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, 'docs/guide.md'), '## Rules\n\nSection body')
  await writeFixture(
    join(cwd, '.shift/map'),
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

test('workspace Markdown saves mapped files conditionally and validates the archived user record', async () => {
  const { cwd, url, run } = await workspace()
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
  await writeFixture(path, '## Original')
  const file = 'document?id=docs/guide.md'
  const first = await (await begin(file)).json()
  assert.equal(first.text, '## Original')
  await writeFixture(path, '## External')
  assert.equal((await save(file, first.revision, '## Revised')).status, 409)
  assert.equal(await readFile(path, 'utf8'), '## External')
  const { revision } = await (await begin(file)).json()
  const results = await Promise.all(['One', 'Two'].map(name => save(file, revision, `## ${name}`)))
  assert.deepEqual(
    results.map(r => r.status).sort((a, b) => a - b),
    [200, 409],
  )
  if (process.platform !== 'win32') {
    await symlink(join(cwd, '.shift/board'), join(cwd, 'docs/link.md'))
    assert.equal((await begin('document?id=docs/link.md')).status, 400)
  }
  for (const id of ['.shift/board', '.shift/map', 'docs/../README.md', 'docs/missing.md']) {
    assert.equal((await begin(`document?id=${id}`)).status, 400)
  }
  const owner = await (await begin('decisions')).json()
  assert.equal((await save('decisions', owner.revision, '- Bad')).status, 400)
  const rule = '## Rules\n\n- Check before saving.\n  Permanent'
  assert.equal((await save('decisions', owner.revision, rule)).status, 200)
  assert.equal(run('decisions'), rule)
  await assert.rejects(readFile(join(cwd, '.shift/decisions')), { code: 'ENOENT' })
  assert.equal((await save('decisions', owner.revision, 'none')).status, 409)
  assert.equal((await save('history', owner.revision, 'none')).status, 405)
})

test('workspace Markdown edits a section in place, keeps drafts on conflict and saves user rules', async () => {
  const { page, url, cwd, run } = await workspace()
  const file = join(cwd, 'docs/guide.md')
  await mkdir(join(cwd, 'docs'))
  const map =
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n\n  - Rules\\\n    When to use them.\n<!-- /shift:docs -->\n'
  const original = '---\ndescription: Project\n---\n\n## Rules\n<!-- shift:summary Keep this. -->\n\nStart\n\n## Elsewhere\n\nKeep.'
  await writeFixture(file, original)
  await writeFixture(join(cwd, '.shift/map'), map)
  await writeFixture(join(cwd, '.shift/decisions'), '## Rules\n\n- First rule\n  Permanent\n- Next rule\n  Until tested')
  await page.goto(url)
  const button = name => page.locator('#content').getByRole('button', { name, exact: true })
  await page.locator('#back-to-canvas').click()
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
  assert.equal(await readFixture(file), saved)
  await page.locator('article').getByText('Start updated').click()
  await editor.waitFor()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' Draft')
  await writeFixture(file, 'External change')
  await button('Сохранить').click()
  await page.locator('[role=alert]:visible').waitFor()
  await editor.getByText('Start updated Draft').waitFor()
  assert.equal(await readFixture(file), 'External change')
  await button('Отмена').click()
  await page.getByRole('button', { name: 'Не сохранять', exact: true }).click()
  await page.locator('#back-to-canvas').click()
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

test('workspace Markdown offers blocks in ideas and points, with fixed rows and no command menu in case lists', async () => {
  const { page, run, url } = await workspace()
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
  await page.locator('#back-to-canvas').click()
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
  await page.locator('#back-to-canvas').click()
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

test('continue after a code block without Enter and send a task list comment with the button', async () => {
  const { page, run, url } = await workspace()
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

test('command lists scroll inside the frame and stop at the last command', async () => {
  const { page, url } = await workspace()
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

test('the visual document keeps text in place and follows protected footnotes both ways', async () => {
  const { page, cwd, url } = await workspace({ section: 'map' })
  await mkdir(join(cwd, 'docs'))
  const file = join(cwd, 'docs/guide.md')
  const source = '## Guide\n\nOpening\n\nText[^1]\n\n[^1]: Source'
  await writeFixture(file, source)
  await writeFixture(join(cwd, '.shift/map'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
  await page.goto(url)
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
  assert.equal(await readFixture(file), source.replace('Opening', 'Opening edit'))
})

test('protected source stays locked and editing headings leaves the authored contents alone', async () => {
  const { page, url, cwd } = await workspace({ section: 'map' })
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\ntoc = true\n')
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
  await writeFixture(file, source)
  await writeFixture(join(cwd, '.shift/map'), '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->\n')
  await page.goto(url)
  await page.locator('#content button', { hasText: 'docs/guide.md' }).click()
  const doc = page.locator('[name=record]')
  await doc.locator('li', { hasText: 'Slots' }).waitFor()
  const controls = page.locator('.md-rail button:visible')
  const locked = doc.locator('[data-source-block]')
  assert.equal(await locked.count(), 4)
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
  const row = await doc.locator('li').boundingBox()
  await page.mouse.move(row.x + 1, row.y + 8)
  await page.mouse.down()
  await page.mouse.move(row.x + 60, row.y + 8, { steps: 5 })
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.getSelection()?.toString().trim()), 'Slots')
  for (const level of ['h1', 'h2']) {
    const heading = doc.locator(level)
    await heading.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' revised')
    assert.equal(await heading.textContent(), level === 'h1' ? 'Guide revised' : 'Slots revised')
  }
  await saveRecord(page)
  await doc.locator('li', { hasText: 'Slots' }).waitFor()
  assert.equal(await readFixture(file), source.replace('Guide', 'Guide revised').replace('## Slots', '## Slots revised'))
})

test('a live map replaces a stale heading and Backspace preserves the protected comment', async () => {
  const { page, url, cwd } = await workspace({ section: 'map' })
  await mkdir(join(cwd, 'docs'))
  const file = join(cwd, 'docs/guide.md')
  const source = '---\ndescription: Example\n---\n\n## New\n<!-- shift:summary Keep this. -->\n\nText\n'
  await writeFixture(file, source)
  await writeFixture(
    join(cwd, '.shift/map'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n\n  - Old\n<!-- /shift:docs -->\n',
  )
  // Deliver Home before deferred focus work, then let that work run before Backspace.
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'))
  await page.goto(url)
  await page.locator('#content').getByRole('button', { name: 'New', exact: true }).waitFor()
  await page.locator('#content button', { hasText: 'docs/guide.md' }).click()
  const doc = page.locator('[name=record]')
  const paragraph = doc.getByText('Text', { exact: true })
  const caret = () =>
    paragraph.evaluate(el => {
      const selection = window.getSelection()
      return selection?.isCollapsed && el.contains(selection.anchorNode) ? selection.anchorOffset : null
    })
  await paragraph.click()
  assert.equal(await caret(), 'Text'.length)
  await page.keyboard.press('Home')
  await page.clock.runFor(50)
  assert.equal(await caret(), 0)
  await page.keyboard.press('Backspace')
  assert.equal(await caret(), 0)
  await page.clock.resume()
  assert.equal(await doc.locator('[data-source-block]').count(), 2)
  await doc.locator('[data-source-block]').last().hover()
  assert.equal(await page.locator('.md-rail button:visible').count(), 0)
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  assert.equal(await readFixture(file), source.replace('Text', 'Text updated'))
})
