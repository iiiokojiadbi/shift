import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test, workspace } from './fixture.mjs'

function visibility(page, state) {
  return page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
}

async function pauseClock(page) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'))
}

for (const elapsed of [30000, 420000]) {
  test(`a reply delayed by ${elapsed} ms in a suspended tab does not postpone the return check`, async () => {
    const { page, url } = await workspace({ section: 'builtins' })
    await pauseClock(page)
    await page.goto(url)
    await page.locator('[data-page=instructions]').click()
    await page.locator('[data-page=instructions][aria-current=true]').waitFor()
    const received = Promise.withResolvers()
    const release = Promise.withResolvers()
    await page.route('**/builtins', async route => {
      const response = await route.fetch()
      received.resolve()
      await release.promise
      await route.fulfill({ response })
    })
    try {
      await page.locator('[data-page=builtins]').click()
      await received.promise
      await visibility(page, 'hidden')
      await page.clock.fastForward(elapsed)
      await visibility(page, 'visible')
    } finally {
      release.resolve()
    }
    await page.locator('[data-page=builtins][aria-current=true]').waitFor()
    const [health] = await Promise.all([page.waitForResponse('**/api/health'), page.clock.fastForward(1000)])
    assert.equal(health.status(), 200)
  })
}

test('visible polls keep the server alive, drafts only ping and hidden tabs pause both', async () => {
  const { page, url } = await workspace()
  await pauseClock(page)
  await page.goto(url)
  await page.locator('.board').waitFor()
  const requests = []
  page.on('request', req => requests.push(req.url().split('/').at(-1)))
  const tick = async (ms, suffix) => {
    const [res] = await Promise.all([page.waitForResponse(r => r.url().endsWith(suffix)), page.clock.fastForward(ms)])
    await res.finished()
    return res.status()
  }
  const board = 'cases?view=board'
  for (let i = 0; i < 17; i++) assert.equal(await tick(15000, board), 304)
  assert.deepEqual(requests, Array(17).fill(board))
  await page.getByRole('button', { name: 'Новое дело' }).click()
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  await title.fill('Draft')
  requests.length = 0
  for (let i = 0; i < 2; i++) assert.equal(await tick(240000, 'health'), 200)
  assert.deepEqual(requests, ['health', 'health'])
  await visibility(page, 'hidden')
  await page.clock.fastForward(600000)
  assert.deepEqual(requests, ['health', 'health'])
  await visibility(page, 'visible')
  assert.equal(await title.inputValue(), 'Draft')
  assert.equal(await tick(1000, 'health'), 200)
  assert.deepEqual(requests, ['health', 'health', 'health'])
})

test('a successful health check cannot hide a failed initial board load', async () => {
  const { page, run, url } = await workspace()
  run('case', 'create', 'From the first view')
  await pauseClock(page)
  await page.route('**/cases?view=board', route => route.abort(), { times: 1 })
  await page.goto(url)
  const retry = page.getByRole('button', { name: 'Проверить снова' })
  await retry.waitFor()
  await visibility(page, 'hidden')
  await visibility(page, 'visible')
  await Promise.all([page.waitForResponse('**/api/health'), page.clock.fastForward(1000)])
  await page.getByText('Shift доступен. Повторите загрузку данных.').waitFor()
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByRole('button', { name: 'Check again' }).click()
  await page.getByText('From the first view').waitFor()
  assert.ok(await page.locator('#connection button').isHidden())
})

test('reconnecting refreshes the visible board without replacing it', async () => {
  const { page, run, url } = await workspace()
  run('case', 'create', 'Already here')
  await page.goto(url)
  const board = await page.waitForSelector('.board')
  await visibility(page, 'hidden')
  await page.context().setOffline(true)
  await visibility(page, 'visible')
  const warning = page.locator('#connection')
  await warning.getByText('sft web --no-open').waitFor()
  assert.ok(await page.getByText('Already here').isVisible())
  const retry = warning.getByRole('button', { name: 'Проверить снова' })
  await retry.click()
  await retry.waitFor()
  const added = run('case', 'create', 'Added offline')
  await page.context().setOffline(false)
  await retry.click()
  await page.getByText(added.title).waitFor()
  assert.ok(await board.isVisible())
  assert.ok(await warning.getByRole('button').isHidden())
})

test('a draft survives an offline return and reconnect never replays a save', async () => {
  const { page, run, url } = await workspace()
  await pauseClock(page)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(url)
  await page.getByRole('button', { name: 'Новое дело' }).click()
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  await title.fill('Draft on this tab')
  const edits = []
  page.on('request', req => {
    if (req.method() === 'POST') edits.push(req.url())
  })
  await visibility(page, 'hidden')
  await page.context().setOffline(true)
  await visibility(page, 'visible')
  await page.clock.fastForward(1000)
  const dialog = page.getByRole('dialog')
  const retry = dialog.getByRole('button', { name: 'Проверить снова' })
  await retry.waitFor()
  assert.ok(await title.evaluate(field => field === document.activeElement))
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth))
  const save = dialog.getByRole('button', { name: 'Создать', exact: true })
  await save.click()
  const error = dialog.getByRole('alert').filter({ hasText: 'Сохранение не подтверждено' })
  await error.waitFor()
  await page.context().setOffline(false)
  await retry.click()
  await retry.waitFor({ state: 'hidden' })
  await dialog.getByText('Связь с Shift восстановлена.').waitFor()
  assert.ok(await error.isVisible())
  assert.equal(await title.inputValue(), 'Draft on this tab')
  assert.equal(edits.length, 1)
  await save.click()
  await page.locator('.board').getByText('Draft on this tab', { exact: true }).waitFor()
  assert.equal(run('case', 'show', 'CASE-1').title, 'Draft on this tab')
  assert.equal(edits.length, 2)
})

test('returning to a board replaces a suspended poll and picks up external changes immediately', async () => {
  const { page, run, url } = await workspace()
  await page.goto(url)
  await page.locator('.board').waitFor()
  const requests = []
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route('**/cases?view=board', async route => {
    requests.push(route.request())
    if (requests.length !== 1) return route.continue()
    started.resolve()
    await release.promise
    await route.abort()
  })
  try {
    await visibility(page, 'visible')
    await started.promise
    await visibility(page, 'hidden')
    const row = run('case', 'create', 'Added while away')
    await visibility(page, 'visible')
    await page.getByText(row.title).waitFor()
    assert.equal(requests.length, 2)
  } finally {
    release.resolve()
  }
})

test('moving a case and refreshing external edits keep the board, filters and unchanged cards mounted', async () => {
  const { page, run, url } = await workspace()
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

test('moving a case with the keyboard updates both columns after save', async () => {
  const { page, run, url } = await workspace()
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

test('a drag tints the destination without a frame and clears it on cancel', async () => {
  const { page, url, run } = await workspace()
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

test('board columns fill the available height and scroll cards independently', async () => {
  const { page, url } = await workspace()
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
    [1024, 640],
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

test('case validation focuses the title and saving prevents lost edits', async () => {
  const { page, run, url } = await workspace()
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

test('a missing shift linked in Markdown leaves the case board and a visible error', async () => {
  const { page, run, url } = await workspace()
  const row = run('case', 'create', 'Linked', '--description', '[Old snapshot](#shift/s-0000000000000001)')
  await page.goto(url)
  await page.getByText(row.title).click()
  assert.equal(await page.locator('[name=shiftId]').count(), 0)
  assert.equal(await page.getByLabel('Связь со сдвигом').count(), 0)
  await page.getByRole('link', { name: 'Old snapshot' }).click()
  await page.locator('#error').waitFor()
  assert.ok(await page.locator('.board').isVisible())
})

test('only epics show a bar and count all linked cases independently of checklist counts', async () => {
  const { page, url, run } = await workspace()
  const plan = run('case', 'create', 'Plan', '--kind', 'epic')
  run('case', 'create', 'Empty plan', '--kind', 'epic')
  run('case', 'create', 'Partial', '--parent', plan.id, '--criteria', '- [x] One\n- [ ] Two')
  const done = run('case', 'create', 'Complete', '--parent', plan.id, '--status', 'Done')
  run('case', 'archive', done.id, '--revision', String(done.revision))
  await page.goto(url)
  const card = title => page.locator('.card', { has: page.getByText(title, { exact: true }) })
  await card('Partial').waitFor()
  assert.equal(await card('Partial').locator('.progress').textContent(), '1/2')
  assert.equal(await card('Plan').locator('.progress').textContent(), '1/2')
  assert.equal(await page.locator('.criteria-track').count(), 1)
  assert.equal(
    await card('Plan')
      .locator('.criteria-track span')
      .evaluate(node => node.style.width),
    '50%',
  )
  assert.equal(await card('Empty plan').locator('.progress').count(), 0)
})

test('epic progress follows moves and external edits without a revision change on the epic', async () => {
  const { page, url, run } = await workspace()
  const plan = run('case', 'create', 'Plan', '--kind', 'epic')
  const child = run('case', 'create', 'Child', '--parent', plan.id)
  await page.goto(url)
  const epic = page.locator('.card[title="Plan"]')
  const progress = async (label, width) => {
    await epic.getByText(label, { exact: true }).waitFor({ timeout: 4000 })
    assert.equal(await epic.locator('.criteria-track span').evaluate(node => node.style.width), width)
  }
  await progress('0/1', '0%')
  await page.locator('.card[title="Child"]').dragTo(page.locator('[data-status=Done]'))
  await progress('1/1', '100%')
  const moved = run('case', 'show', child.id)
  run('case', 'edit', child.id, '--revision', String(moved.revision), '--status', 'Hold')
  await visibility(page, 'visible')
  await progress('0/1', '0%')
  run('case', 'create', 'Second', '--parent', plan.id)
  await visibility(page, 'visible')
  await progress('0/2', '0%')
})

test('all cases nests visible children with their epic across sorting, filters and archiving', async () => {
  const { page, run, url } = await workspace()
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

test(
  'a late move acknowledgement does not discard a concurrent create or roll back a move',
  {
    timeout: 20000,
  },
  async () => {
    const { page, run, url } = await workspace()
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

test('project prefixes, multiple sources and epic membership work from either side of the board', async () => {
  const { page, run, url } = await workspace()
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

test('dirty cards guard reload and older servers cannot corrupt multiple sources', async () => {
  const { page, url, run } = await workspace()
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

test('board filters reflow at 320px with larger browser fonts in both languages', async () => {
  const { page, run, url } = await workspace()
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

test('a child and its filtered parent fit the case list at large text sizes', async () => {
  const { page, run, url } = await workspace({ section: 'list' })
  run('case', 'prefix', 'PROJECTTASK')
  const parent = run('case', 'create', 'Plan', '--kind', 'epic', '--status', 'Done')
  const child = run('case', 'create', 'Work', '--parent', parent.id)
  await page.setViewportSize({ width: 320, height: 720 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32 } })
  await page.goto(url)
  await page.locator('.filters').getByText('Незавершенные').click()
  const reference = page.locator('.case-row small', { hasText: child.id + ' · ' + parent.id })
  assert.ok(await reference.evaluate(node => node.scrollWidth <= node.clientWidth))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('filters can use the right margin while new case starts next to the first row', async () => {
  const { page, url, run } = await workspace()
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
