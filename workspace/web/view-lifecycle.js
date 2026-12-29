// Keep the mounted view usable until its replacement succeeds. A dialog and
// a page selection compete for the same latest user action.
export function viewLifecycle({ editor, hidden, editing, dragging, fetchView, publish }) {
  let generation = 0
  let guard, locked, loading, active, pending, timer

  function current() {
    const id = generation
    return () => id === generation
  }

  // Local navigation (such as selecting another preview) can also
  // supersede a pending transition without loading a new view.
  function cancel() {
    generation++
    loading = false
    if (locked) {
      locked.inert = false
      locked = null
    }
  }

  async function load(start, replace = true) {
    cancel()
    if (replace && guard && !guard()) return
    const accepted = current()
    loading = true
    locked = replace && editor()
    if (locked) locked.inert = true
    try {
      const result = await start()
      if (accepted() && (!replace || !guard || guard())) return result
    } catch (error) {
      if (accepted()) throw error
    } finally {
      if (accepted()) {
        loading = false
        if (locked) locked.inert = false
        locked = null
      }
    }
  }

  function watch(view = active) {
    clearInterval(timer)
    const paused = editing() || hidden()
    if (view !== active || (paused && pending?.poll)) {
      pending?.poll?.abort()
      pending = null
    }
    active = view
    if (view && !paused) timer = setInterval(() => refresh().catch(() => {}), 15000)
  }

  // Only background polls can be cancelled when the tab is hidden.
  // A reload after a save still belongs to the view that requested it.
  async function refresh(force = false) {
    const view = active
    if (!view || editing() || dragging() || (!force && (hidden() || pending))) return
    const job = { poll: force ? null : new AbortController() }
    if (force) pending?.poll?.abort()
    pending = job
    try {
      const signal = job.poll && AbortSignal.any([job.poll.signal, AbortSignal.timeout(15000)])
      const result = await fetchView(view.section, { etag: view.etag, signal })
      if (!result || pending !== job || editing() || dragging()) return
      publish(view, result)
    } catch (error) {
      if (pending === job && !job.poll?.signal.aborted) throw error
    } finally {
      if (pending === job) pending = null
    }
  }

  return {
    get active() {
      return active
    },
    guard: check => {
      guard = check
    },
    load,
    overlay: start => load(start, false),
    current,
    cancel,
    cancelPending() {
      if (loading) cancel()
    },
    watch,
    refresh,
  }
}
