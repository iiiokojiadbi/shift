import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFixture, writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { test, textOrigin, workspace } from './fixture.mjs'

test('SHIFT lists current records, keeps the map interactive and leaves DECISIONS in Decisions', async () => {
  const { page, cwd, url, run } = await workspace({ section: 'map' })
  const put = (name, text) => writeFixture(join(cwd, '.shift', name), text)
  await put('decisions', '## Rules\n\n- Ours\n  Permanent')
  await writeFixture(join(cwd, 'README.md'), '# Intro')
  await put('settings.toml', 'schema_version = 4\n[docs]\nsources=["README.md"]\n')
  const glossary = '# Terms\n\n## Device\nVariants: devices\nMeans: The **current** term.'
  await writeFixture(join(cwd, 'terms.md'), glossary)
  await put('glossary', glossary)
  await put('map', '# Map\n<!-- shift:docs — generated -->\n- `terms.md` — Terms\n- `README.md` — Intro\n<!-- /shift:docs -->\n')
  await page.goto(url)
  const items = page.locator('#view-actions [data-record]')
  await items.first().waitFor()
  assert.deepEqual(await items.evaluateAll(nodes => nodes.map(n => n.dataset.record)), ['map', 'glossary', 'board'])
  const terms = page.locator('[data-record="glossary"]')
  await terms.click()
  await page.locator('article strong', { hasText: 'current' }).waitFor()
  assert.equal(await page.locator('article [contenteditable=true]').count(), 0)
  assert.equal(await terms.getAttribute('title'), 'Глоссарий проекта')
  await page.getByRole('button', { name: 'English' }).click()
  assert.equal(await terms.getAttribute('title'), 'Project glossary')
  assert.equal(run('glossary'), glossary)
  assert.equal(run('records', 'glossary'), glossary)
  assert.equal(run('records', 'board'), '# Project')
  assert.throws(() => run('records', 'BOARD.md'), /Unknown Shift record/)
  await page.reload()
  await page.locator('article h2', { hasText: 'Device' }).waitFor()
  await page.locator('[data-record="board"]').click()
  await page.locator('article h1', { hasText: 'Project' }).waitFor()
  await put('letter', '## Next\n\nResume here')
  await page.locator('[data-page=map]').click()
  await page.locator('article button', { hasText: 'README.md' }).waitFor()
  assert.deepEqual(await items.evaluateAll(nodes => nodes.map(n => n.dataset.record)), ['map', 'glossary', 'board'])
  assert.throws(() => run('records', 'letter'), /Unknown Shift record/)
  assert.deepEqual(
    run('records').map(row => row.name),
    await items.evaluateAll(nodes => nodes.map(n => n.dataset.record)),
  )
  const root = new URL(url)
  const api = `${root.origin}/api/project/${root.searchParams.get('project')}/records`
  for (const name of ['USER.md', 'letter', '../terms.md', 'annotations/1.md', 'settings.toml']) {
    assert.equal((await fetch(`${api}?id=${encodeURIComponent(name)}`)).status, 400)
  }
  assert.equal((await fetch(`${api}?id=BOARD.md`, { method: 'POST' })).status, 405)
  await page.evaluate(id => sessionStorage.setItem('open-projects', JSON.stringify([[id, 'letter']])), root.searchParams.get('project'))
  await page.reload()
  await page.locator('[data-canvas]').waitFor()
  assert.equal(await page.locator('[data-record="letter"]').count(), 0)
  assert.equal(await readFixture(join(cwd, '.shift/letter')), '## Next\n\nResume here')
})

test('built-in instructions separate startup profiles from the main guide without opening a project record', async () => {
  const { page, url, cwd } = await workspace({ section: 'decisions' })
  await writeFixture(join(cwd, '.shift/decisions'), 'Private decision')
  await writeFixture(join(cwd, '.shift/letter'), 'Private letter')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\nknowledge = "split"\n[docs]\nsources = ["docs"]\n')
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
  assert.equal(await source.textContent(), preview.main[2])
  assert.match(await source.textContent(), /## Current focus/)
  assert.match(await source.textContent(), /Where I am/)
  await choose(0, 'Основной · Full')
  assert.match(await source.textContent(), /Shift Full\. Maintain/)
  await choose(0, 'Worker · чтение')
  assert.equal(await source.textContent(), preview.worker.read)
  assert.doesNotMatch(await source.textContent(), /shift_guide|call shift with/)
  await page.setViewportSize({ width: 320, height: 620 })
  await view.getByText('По запросу', { exact: true }).click()
  assert.match(await view.innerText(), /только основному агенту/)
  assert.equal(await choices.first().innerText(), 'Основной · Full')
  assert.equal(await choices.last().innerText(), 'shift_guide()')
  assert.equal(await source.textContent(), preview.main[1].split('\n').slice(1, -1).join('\n'))
  await choose(0, 'Основной · Full + Exp')
  assert.deepEqual(
    preview.guides.map(row => row.section),
    ['docs', 'editing', 'flow', 'migration'],
  )
  for (const format of ['Until <observable outcome>', 'Means:', 'Free Markdown', 'A working route alone'])
    assert.ok((await source.textContent()).includes(format))
  await choices.last().click()
  assert.deepEqual(await page.getByRole('option').allInnerTexts(), [
    'shift_guide()',
    'Документация',
    'Правка записей',
    'Восстановление и история',
    'Обновление проекта',
  ])
  await page.getByRole('option', { name: 'Восстановление и история', exact: true }).click()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  assert.match(await source.textContent(), /shift_history/)
  assert.doesNotMatch(await source.textContent(), /Where I am/)
  await choose(1, 'Правка записей')
  assert.match(await source.textContent(), /targets=/)
  const raw = view.getByRole('button', { name: 'Исходный текст' })
  await raw.click()
  const article = view.locator('article')
  assert.match(await article.innerText(), /targets=/)
  await choose(1, 'shift_guide()')
  assert.match(await article.innerText(), /Until <observable outcome>/)
  await page.evaluate(() => (document.documentElement.style.fontSize = '32px'))
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
  await choose(1, 'Правка записей')
  await raw.click()
  assert.match(await source.textContent(), /targets=/)
  await page.getByRole('button', { name: 'English' }).click()
  assert.equal(await choices.last().innerText(), 'Editing records')
  await choose(1, 'Recovery and history')
  assert.match(await source.textContent(), /Recovery and saved shifts/)
  assert.equal(await nav.innerText(), 'Instructions')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await view.getByText('At startup', { exact: true }).click()
  assert.equal(await source.textContent(), preview.worker.read)
  await choose(0, 'Worker · shared edits')
  assert.equal(await source.textContent(), preview.worker.edit)
  assert.match(preview.worker.edit, /\bshift_record\b/)
  assert.doesNotMatch(preview.worker.read, /\bshift_record\b/)
  await page.reload()
  await view.locator('article h2', { hasText: 'Shift terms' }).waitFor()
  assert.equal(await nav.getAttribute('aria-current'), 'true')
  await page.route('**/instructions', route => route.fulfill({ status: 404, json: { error: 'Unknown project' } }))
  await page.reload()
  await view.getByText('Restart the Shift server for the new features.').waitFor()
})

test('context polls reuse unchanged lists and accept a new tag even when only the other view changed', async () => {
  const { page, cwd, url } = await workspace({ section: 'home' })
  const write = event =>
    archiveCall(join(cwd, '.shift/history.db'), {
      action: 'context-put',
      host: 'pi',
      role: 'main',
      session: 'test',
      ...event,
    })
  await write({ kind: 'read', source: 'shift-read', path: 'one.md', text: 'First' })
  await page.goto(url)
  await page.locator('[data-report=journal]').click()
  const entries = page.locator('.entry.context')
  await entries.filter({ hasText: 'one.md' }).waitFor()
  const original = await entries.elementHandle()
  const refresh = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/contexts')),
      page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    ])
    await response.finished()
    return response.status()
  }
  assert.equal(await refresh(), 304)
  await write({ source: 'startup', doctrine: 'Start', files: null })
  assert.equal(await refresh(), 200)
  assert.equal(await refresh(), 304)
  assert.ok(await original.evaluate(node => node.isConnected))
  await write({ kind: 'read', source: 'shift-read', path: 'two.md', text: 'Second' })
  assert.equal(await refresh(), 200)
  await entries.filter({ hasText: 'two.md' }).waitFor()
  assert.equal(await entries.count(), 2)
})

test('the journal separates reads from prepared context on open, back and refresh', async () => {
  const { page, url } = await workspace({ section: 'home' })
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
  await page.locator('[data-mode=overview]').waitFor()
  const go = async key => {
    if (!(await page.locator('[data-mode=overview]').count())) await page.locator('#back-to-canvas').click()
    if (key === 'contexts') {
      await page.locator('[data-page=history]').click()
      await page.locator('[data-page=contexts]').click()
      await page.locator('[data-page=contexts][aria-current=true]').waitFor()
    } else {
      await page.locator('[data-report=journal]').click()
      await page.locator('[data-report=journal][aria-current=page]').waitFor()
    }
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
  assert.equal(await page.locator('[data-report=journal]').getAttribute('aria-current'), 'page')
  rows.push({ ...meta, id: 'c-4', kind: 'read', path: 'docs/new.md' })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await events.filter({ hasText: 'docs/new.md' }).waitFor()
  assert.equal(await events.count(), 2)
  await go('contexts')
  await events.first().click()
  await page.locator('article', { hasText: 'Legacy snapshot' }).waitFor()
})

test('a native snapshot shows its saved letter without claiming prompt delivery', async () => {
  const { page, cwd, url } = await workspace({ section: 'history' })
  const call = request => archiveCall(join(cwd, '.shift/history.db'), request)
  const id = await call({
    action: 'begin',
    key: 'native',
    about: '---\ndescription: Before\nafter: native\n---',
    files: { board: 'Private board', letter: 'Saved native text' },
  })
  await call({
    action: 'finish',
    id,
    state: 'complete',
    about: '---\ndescription: Fixture\nafter: native\nresult: shifted by the host\n---',
    limit: 10,
  })
  await page.goto(url)
  const row = page.locator('.entry.shift')
  await row.getByText(/Сдвиг клиента/).waitFor()
  await row.click()
  const view = page.locator('#content')
  await view.getByText('Saved native text').waitFor()
  assert.doesNotMatch(await view.innerText(), /Нет подтверждения|недоступен|Private board/)
})

test('shift details expose the observed start only and keep references in the delivered letter', async () => {
  const { page, cwd, run, url } = await workspace({ section: 'history' })
  const { id: card } = run('case', 'create', 'From the delivered letter')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), request)
  const files = {
    letter: 'Old letter',
    board: 'Old board',
    '#1': 'Only in archive',
    settings: 'private settings',
  }
  const id = await call({ action: 'begin', key: 'one', about: '---\ndescription: Before\nafter: wait\n---', files })
  await call({
    action: 'finish',
    id,
    state: 'complete',
    about: '---\ndescription: After\nafter: wait\n---',
    limit: 10,
    session: 'reader',
    wait: true,
  })
  assert.equal(run('history', 's-1').id, id)
  assert.equal(run('history', id).id, id)
  const continuation = [
    '<shift id="s-1">',
    'Work continues.',
    '',
    '<shift-record name="board">',
    '## Fresh board',
    '</shift-record>',
    '',
    '<shifts>',
    '- Earlier description',
    '</shifts>',
    '',
    '<letter shift="s-1">',
    '## Next',
    '',
    '```',
    '<shift id="s-7">',
    '<letter shift="s-7">',
    '</letter>',
    '</shift>',
    '```',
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
    files: '<file path=".shift/map">\n- #1 An archived note\n</file>',
    continuation,
  })
  await page.goto(url)
  const row = page.locator('.entry.shift')
  assert.match(await row.innerText(), /\bs-1\b/)
  const pending = page.waitForResponse(r => r.url().endsWith('/history?id=' + id))
  await page.locator('.entry.shift').click()
  const data = await (await pending).json()
  assert.equal(data.id, id)
  assert.equal(data.start.continuation, continuation)
  assert.doesNotMatch(JSON.stringify(data), /Only in archive|Old board|Old letter|private settings/)
  const content = page.locator('#content')
  await content.getByText('Fresh board', { exact: true }).waitFor()
  assert.doesNotMatch(await content.innerText(), /<shift id="s-1">|s-0000000000000001/)
  assert.match(await content.innerText(), /<shift id="s-7">\n<letter shift="s-7">\n<\/letter>\n<\/shift>/)
  assert.match(await content.innerText(), /Prepared instructions[\s\S]*#1 An archived note[\s\S]*Earlier description/)
  await content.getByText('Что подготовил Shift').waitFor()
  await content.getByText('Нет подтверждения доставки письма.').waitFor()
  await content.getByRole('button', { name: 'К продолжению' }).click()
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Продолжение после сдвига')
  await call({ action: 'received', id, session: 'reader', limit: 10 })
  await page.locator('.back').click()
  await page.locator('.entry.shift').click()
  await content.getByText(/Адаптер подтвердил получение письма · reader/).waitFor()
  await content.getByText('Open case').click()
  await page.getByRole('dialog').getByText('From the delivered letter', { exact: true }).waitFor()
  assert.deepEqual((await call({ action: 'read', id })).files, files)
})

async function copyArticle(page, article) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await article.evaluate(node => {
    getSelection().selectAllChildren(node)
    if (node.scrollWidth > node.clientWidth || document.documentElement.scrollWidth > innerWidth) throw Error('Reader overflow')
  })
  await page.keyboard.press('Control+c')
  return page.evaluate(() => navigator.clipboard.readText())
}

test('long inline commands wrap between arguments and copy with their punctuation', async () => {
  const { page, url } = await workspace({ section: 'instructions' })
  const command = 'shift_guide(section="editing")'
  const path = 'shift_read(path="docs/workspace/long-file-name.md", section="Details")'
  await page.route('**/instructions', async route => {
    const data = await (await route.fetch()).json()
    data.main[2] = 'Run `' + command + '`, then `' + path + '`.'
    await route.fulfill({ json: data })
  })
  await page.goto(url)
  const article = page.locator('#content article')
  for (const width of [320, 1180]) {
    await page.setViewportSize({ width, height: 880 })
    assert.equal(await copyArticle(page, article), `Run ${command}, then ${path}.`)
    const rows = await article
      .locator('code')
      .first()
      .evaluate(node => {
        const lines = new Map()
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        while (walker.nextNode()) {
          const text = walker.currentNode
          for (let i = 0; i < text.length; i++) {
            range.setStart(text, i)
            range.setEnd(text, i + 1)
            const y = range.getBoundingClientRect().y
            lines.set(y, (lines.get(y) || '') + text.data[i])
          }
        }
        return [...lines.values()]
      })
    assert.equal(rows.join(''), command)
    if (width === 320) {
      assert.ok(rows.length > 1)
      assert.ok(rows.slice(0, -1).every(row => /[(=]$/.test(row)))
    } else assert.equal(rows.length, 1)
  }
})

test('glossary fields look the same in SHIFT, session files, reads and retained shifts', async () => {
  const { page, url, cwd, run } = await workspace({ section: 'map' })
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
    .concat(['Means: see **Hello**', '', '~~~', '## Literal', '~~~'])
    .map((line, i) => `${i + 1} | ${line}`)
    .join('\r\n')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n')
  await writeFixture(join(cwd, '.shift/glossary'), glossary)
  const at = new Date().toISOString()
  const rows = [
    { id: 'c-1', role: 'main', files: `<shift-record name="glossary">\n${glossary}\n</shift-record>` },
    { id: 'c-8', role: 'main', files: `<file path=".shift/glossary">\n${glossary}\n</file>` },
    { id: 'c-9', role: 'main', kind: 'read', path: '.shift/glossary', text: `r-0000000000000001\n${numbered}` },
    { id: 'c-12', role: 'main', kind: 'read', path: '.shift/glossary', text: `File-backed record: .shift/glossary\n${numbered}` },
    {
      id: 'c-10',
      role: 'main',
      kind: 'read',
      path: '.shift/glossary',
      text: `File-backed record: .shift/glossary\n--- [1/2] First ---\n${numbered}\n--- [2/2] Last ---\n22 | ## Last\n23 | Means: end`,
    },
    {
      id: 'c-11',
      role: 'main',
      kind: 'read',
      path: '.shift/glossary',
      text: `r-0000000000000002\n--- [1/2] First ---\n${numbered}\n--- [2/2] Last ---\n22 | ## Last\n23 | Means: end`,
    },
    { id: 'c-2', role: 'worker', files: `<file path=".shift/glossary">\n${glossary}\n</file>` },
    { id: 'c-3', role: 'main', kind: 'read', path: '.shift/glossary', text: glossary },
    { id: 'c-4', role: 'worker', kind: 'read', path: 'old.md', glossaryPath: 'old.md', text: numbered },
    { id: 'c-5', role: 'main', kind: 'read', path: 'GLOSSARY.md', text: glossary },
    { id: 'c-7', role: 'main', kind: 'read', path: '.shift/glossary', text: `d-828e5463-5316-4223-b7e0-07d680d35884\n${numbered}` },
    { id: 'c-6', role: 'main', glossaryPath: 'other.md', files: `<file path=".shift/glossary">\n${glossary}\n</file>` },
  ].map(row => ({ at, host: 'pi', session: row.id, ...row }))
  await page.route('**/contexts*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({ json: id ? rows.find(row => row.id === id) : rows })
  })
  const shift = { id: 's-1', about: 'Saved shift', start: { ...rows[0], doctrine: 'Instructions', continuation: 'Means: plain text' } }
  await page.route('**/history*', route => route.fulfill({ json: route.request().url().includes('?') ? shift : [shift] }))
  await page.goto(url)
  await page.locator('[data-record="glossary"]').click()
  const fields = page.locator('#content article p > strong:first-child')
  await fields.first().waitFor()
  assert.deepEqual(await fields.allTextContents(), labels)
  assert.equal(run('glossary'), glossary)
  assert.equal((await page.locator('#content article pre').textContent()).trim(), 'Means: literal')
  await page.locator('#back-to-canvas').click()
  await page.locator('[data-page=history]').click()
  await page.locator('[data-page=contexts]').click()
  await page.locator('.entry.context', { hasText: 'c-1' }).waitFor()

  await page.goto(url)
  for (const row of rows) {
    if (row.kind === 'read') {
      if (!(await page.locator('body.on-report').count())) await page.locator('#back-to-canvas').click()
      await page.locator('[data-report=journal]').click()
    } else {
      if (await page.locator('.back').count()) await page.locator('.back').click()
      if (await page.locator('body.on-report').count()) {
        await page.locator('#back-to-canvas').click()
        await page.locator('[data-page=history]').click()
      }
      await page.locator('[data-page=contexts]').click()
    }
    await page.locator('.entry.context', { hasText: row.id }).click()
    await page.locator('#content article', { hasText: 'Stretch' }).waitFor()
    if (row.text?.includes(numbered)) {
      const article = page.locator('#content article')
      const source = article.locator('[data-numbered]')
      const batch = row.text.includes('--- [1/2]')
      const numberedFields = source.locator('strong')
      assert.deepEqual(await numberedFields.allTextContents(), [...labels, 'Means:', ...(batch ? ['Means:'] : [])])
      assert.deepEqual(await source.locator('b').allTextContents(), batch ? ['Stretch', 'Last'] : ['Stretch'])
      assert.deepEqual(await source.locator('samp').allTextContents(), ['~~~', 'Means: literal', '~~~', '~~~', '## Literal', '~~~'])
      const literal = row.text.replaceAll('\r\n', '\n')
      assert.equal(await source.textContent(), literal)
      if (row.id === 'c-10') {
        for (const width of [320, 1180]) {
          await page.setViewportSize({ width, height: 880 })
          assert.equal(await copyArticle(page, article), literal)
          const [nine] = await textOrigin(numberedFields.nth(4))
          const [ten] = await textOrigin(numberedFields.nth(5))
          assert.equal(nine, ten)
        }
      }
    } else assert.deepEqual(await fields.allTextContents(), ['c-5', 'c-6'].includes(row.id) ? [] : labels)
  }
  await page.locator('#back-to-canvas').click()
  await page.locator('[data-page=history]').click()
  await page.locator('.entry.shift').click()
  await page.locator('#content article', { hasText: 'Means: plain text' }).waitFor()
  assert.equal(await page.locator('#content h3', { hasText: /^glossary$/ }).count(), 1)
  assert.deepEqual(await fields.allTextContents(), labels)
})

test('workspace Markdown shows immutable context and saved files without source controls', async () => {
  const { page, url } = await workspace({ section: 'history' })
  const context = '<file path=".shift/decisions">\n## Inside\n\n**Text**\n</file>'
  const snap = {
    id: 'c-1',
    at: new Date().toISOString(),
    host: 'pi',
    role: 'worker',
    source: 'prompt',
    session: 'session',
    doctrine: '<shift note="worker instructions">\nFollow the project rules.\n</shift>',
    map: 'Unexpected second map',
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
  assert.deepEqual(await controls.locator(':scope > h3').allTextContents(), ['Инструкция', 'decisions', 'docs/terms.md'])
  assert.equal(await controls.locator('article').count(), 3)
  assert.equal(await button('Изменить').count(), 0)
  assert.equal(await button('Исходник').count(), 0)
  await page.locator('.back').click()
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

test('an explicit Markdown case link in a retained letter opens the matching card', async () => {
  const { page, url, run } = await workspace({ section: 'history' })
  const { id } = run('case', 'create', 'From letter')
  const snap = {
    id: 's-1',
    about: 'Snapshot',
    caseIds: [id],
    start: { host: 'pi', session: 's', at: new Date().toISOString(), continuation: '[Open card](#case/' + id + ')' },
  }
  await page.route('**/history*', route => route.fulfill({ json: route.request().url().includes('?') ? snap : [snap] }))
  await page.goto(url)
  await page.locator('.entry.shift').click()
  await page.getByText('Open card').click()
  await page.getByRole('dialog').getByText('From letter', { exact: true }).waitFor()
})

test('ambiguous history metadata cannot hide the cleanup action behind a native letter', async () => {
  const { page, url } = await workspace({ section: 'history' })
  const snap = { id: 's-1', state: 'pending', about: '---\nafter: wait\nafter: native\n---\n', cleanup: 'token' }
  await page.route('**/history*', route => route.fulfill({ json: route.request().url().includes('?') ? snap : [snap] }))
  await page.goto(url)
  await page.locator('.entry.shift', { hasText: snap.id }).click()
  await page.locator('#content').getByRole('button', { name: 'Удалить снимок' }).waitFor()
})

test('history cleanup requires confirmation and only removes an interrupted snapshot', async () => {
  const { page, cwd, url } = await workspace({ section: 'history' })
  const path = join(cwd, '.shift/history.db')
  const add = key =>
    archiveCall(path, { action: 'begin', key, about: `---\ndescription: ${key}\nafter: wait\n---`, files: { board: 'BOARD', letter: key } })
  const id = await add('Interrupted example')
  const other = await add('Another shift')
  await archiveCall(path, {
    action: 'finish',
    id: other,
    state: 'complete',
    about: '---\ndescription: Completed example\nafter: wait\n---',
    limit: 10,
  })
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  await page.getByText('Completed example', { exact: true }).click()
  await page.getByText('Точный снимок старта для этого сдвига недоступен.').waitFor()
  assert.equal(await page.getByText('Another shift', { exact: true }).count(), 0)
  assert.equal(await button('Удалить снимок').count(), 0)
  await page.locator('.back').click()
  await page.getByText('Interrupted example', { exact: true }).click()
  await page.locator('#project-name button').click()
  await page.getByRole('option', { selected: true }).waitFor()
  await page.keyboard.press('Escape')
  await button('Удалить снимок').click()
  await button('Отмена').click()
  assert.equal((await archiveCall(path, { action: 'read', id })).state, 'pending')
  await button('Удалить снимок').click()
  const pending = Promise.withResolvers()
  await page.route('**/history?id=' + id, pending.resolve, { times: 1 })
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить снимок' }).click()
  const request = await pending.promise
  await page.locator('#project-name button').click()
  await page.getByRole('option', { selected: true }).waitFor()
  await page.keyboard.press('Escape')
  await request.continue()
  await page.getByText('Completed example', { exact: true }).waitFor()
  assert.equal(await page.getByText('Interrupted example', { exact: true }).count(), 0)
  assert.deepEqual(
    (await archiveCall(path, { action: 'list' })).entries.map(row => row.id),
    [other],
  )
})

test('memory versions show local status and open an individual commit as plain text', async () => {
  const { page, run, cwd, url } = await workspace({ section: 'history' })
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n')
  await writeFixture(join(cwd, '.shift/board'), '## Goal\n\n- Verify\n\n## Current focus\n\nTest')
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
