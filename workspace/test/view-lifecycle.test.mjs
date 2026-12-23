import { onTestFinished, test } from 'bun:test'
import assert from 'node:assert/strict'
import { viewLifecycle } from '../web/view-lifecycle'

function fixture() {
  const editor = { inert: false }
  const polls = [],
    shown = []
  const state = { hidden: false, editing: false }
  const views = viewLifecycle({
    editor: () => editor,
    hidden: () => state.hidden,
    editing: () => state.editing,
    dragging: () => false,
    fetchView(section, options) {
      const task = Promise.withResolvers()
      polls.push({ section, ...options, ...task })
      return task.promise
    },
    publish: (_view, result) => shown.push(result),
  })
  onTestFinished(() => views.watch(null))
  return { views, editor, state, polls, shown }
}

test('only the latest transition can release an editor or replace its draft', async () => {
  const { views, editor } = fixture()
  const slow = Promise.withResolvers()
  const fast = Promise.withResolvers()
  const first = views.load(() => slow.promise)
  const second = views.load(() => fast.promise)
  slow.reject(Error('old project'))
  assert.equal(await first, undefined)
  assert.equal(editor.inert, true)
  views.guard(() => false)
  fast.resolve('second')
  assert.equal(await second, undefined)
  assert.equal(editor.inert, false)
  let requested = false
  await views.load(() => {
    requested = true
  })
  assert.equal(requested, false)
  views.guard(undefined)
  await assert.rejects(
    views.load(() => {
      throw Error('load failed')
    }),
    /load failed/,
  )
  assert.equal(editor.inert, false)
})

test('hidden tabs pause polls but retain an explicit reload until the view changes', async () => {
  const { views, state, polls, shown } = fixture()
  views.watch({ section: 'cases', etag: 'original' })
  const first = views.refresh()
  await views.refresh()
  assert.equal(polls.length, 1)
  assert.equal(polls[0].etag, 'original')
  state.hidden = true
  views.watch()
  assert.equal(polls[0].signal.aborted, true)
  polls[0].resolve('stale')
  await first
  await views.refresh()
  assert.equal(polls.length, 1)
  state.hidden = false
  views.watch()
  const saved = views.refresh(true)
  state.hidden = true
  views.watch()
  polls[1].resolve('saved')
  await saved
  const outdated = views.refresh(true)
  views.watch({ section: 'other' })
  polls[2].resolve('late')
  await outdated
  assert.deepEqual(shown, ['saved'])
})

test('a blocked choice still supersedes an older response even after the user saves', async () => {
  const { views, editor } = fixture()
  for (const success of [true, false]) {
    const old = Promise.withResolvers()
    const first = views.load(() => old.promise)
    views.guard(() => {
      throw Error('save first')
    })
    await assert.rejects(
      views.load(() => assert.fail('unexpected request')),
      /save first/,
    )
    assert.equal(editor.inert, false)
    views.guard(() => true)
    if (success) old.resolve('outdated list')
    else old.reject(Error('outdated error'))
    assert.equal(await first, undefined)
  }
})
