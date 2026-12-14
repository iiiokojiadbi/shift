import { render } from '@solidjs/web'
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { Action, Confirmation, TextField } from './components/controls'
import type { EditFocus } from './composer/inline'
import { t } from './i18n'
import { CompactField, InlineMarkup } from './markup'
import { run } from './ui'
import styles from './ideas.module.css'

interface Idea {
  id: number
  revision: number
  text: string
  points: string[]
}
interface Change {
  action: 'create' | 'update' | 'delete'
  input: Partial<Idea>
}
interface Collection {
  follow: (href: string) => Promise<void>
  items: Idea[]
  guard: (canLeave: () => boolean) => void
  write: (changes: Change[]) => Promise<Idea[]>
}

function line(initial = '') {
  const [text, setText] = createSignal(initial)
  const [removed, setRemoved] = createSignal(false)
  return { text, setText, removed, toggle: () => setRemoved(value => !value) }
}
type Line = ReturnType<typeof line>
function group(text: string, original?: Idea) {
  const heading = line(text)
  const [points, setPoints] = createSignal((original?.points ?? []).map(line))
  const change = createMemo((): Change | undefined => {
    if (heading.removed()) {
      if (original) return { action: 'delete', input: { id: original.id, revision: original.revision } }
      return
    }
    const text = heading.text().trim()
    const values = points()
      .filter(p => !p.removed())
      .map(p => p.text().trim())
      .filter(Boolean)
    if (!original) return { action: 'create', input: { text, points: values } }
    if (text !== original.text || values.length !== original.points.length || values.some((p, i) => original.points[i] !== p))
      return { action: 'update', input: { ...original, text, points: values } }
  })
  return { original, heading, points, setPoints, change }
}
type Group = ReturnType<typeof group>
const drafts = (items: Idea[]) => items.toReversed().map(item => group(item.text, item))

function Ideas(props: Collection) {
  let saved = props.items
  let container!: HTMLDivElement
  const [groups, setGroups] = createSignal(drafts(saved))
  const [query, setQuery] = createSignal('')
  const [capture, setCapture] = createSignal('')
  const [sequence, reset] = createSignal(1)
  const [active, setActive] = createSignal<Line>()
  const [busy, setBusy] = createSignal(false)
  const [discard, setDiscard] = createSignal(false)
  const changes = createMemo(() => {
    const edits = groups().flatMap(item => item.change() ?? [])
    const text = capture().trim()
    if (text) edits.push({ action: 'create', input: { text } })
    return edits
  })
  const dirty = () => changes().length > 0
  const missing = () => changes().some(edit => edit.action !== 'delete' && !edit.input.text)
  const visible = createMemo(() => {
    const key = query().trim().toLowerCase()
    if (!key) return groups()
    return groups().filter(item => [item.heading, ...item.points()].some(row => row === active() || row.text().toLowerCase().includes(key)))
  })
  props.guard(() => {
    if (busy()) return false
    if (dirty()) throw Error(t('saveBeforeLink'))
    return true
  })
  function clearDraft() {
    setDiscard(false)
    setActive(undefined)
    setCapture('')
    reset(n => n + 1)
    setGroups(drafts(saved))
  }
  async function save() {
    if (busy() || !dirty() || missing()) return
    setBusy(true)
    try {
      saved = await props.write(changes())
      clearDraft()
    } finally {
      setBusy(false)
    }
  }
  let focus: EditFocus = true
  function edit(row: Line, caret: EditFocus = true) {
    focus = caret
    setActive(row)
  }
  function addPoint(item: Group, after?: Line) {
    const rows = [...item.points()]
    const index = after ? rows.indexOf(after) + 1 : rows.length
    const adjacent = rows[after ? index : index - 1]
    if (adjacent && !adjacent.text().trim() && !adjacent.removed()) return edit(adjacent)
    const point = line()
    rows.splice(index, 0, point)
    item.setPoints(rows)
    edit(point)
  }
  function enter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.defaultPrevented) return false
    event.preventDefault()
    if (event.ctrlKey || event.metaKey) {
      void run(save)
      return false
    }
    return true
  }
  function startGroup() {
    if (!capture().trim()) return
    const item = group(capture().trim())
    setGroups(list => [...list, item])
    setCapture('')
    reset(n => n + 1)
    setQuery('')
    addPoint(item)
  }
  function next(item: Group, row: Line, event: KeyboardEvent) {
    if (!enter(event)) return
    if (row === item.heading) {
      if (row.text().trim()) addPoint(item)
    } else if (row.text().trim()) addPoint(item, row)
    else {
      item.setPoints(list => list.filter(point => point !== row))
      setActive(undefined)
      setQuery('')
      container.querySelector<HTMLElement>('[name=idea]')?.focus()
    }
  }
  function field(item: Group, row: Line) {
    const title = row === item.heading
    const label = () => t(title ? 'ideaHeading' : 'point')
    const placeholder = () => t(title ? 'ideaPlaceholder' : 'addPoint')
    return (
      <div class={styles.line} data-removed={row.removed() || undefined}>
        <Show
          when={active() === row && !row.removed()}
          fallback={
            <Show
              when={row.text().trim()}
              fallback={
                <button type="button" class={styles.hint} onClick={() => edit(row)}>
                  {placeholder()}
                </button>
              }
            >
              <InlineMarkup text={row.text()} label={label()} disabled={row.removed()} edit={caret => edit(row, caret)} />
            </Show>
          }
        >
          <CompactField
            name={title ? 'ideaText' : 'point'}
            focus={focus}
            label={label()}
            placeholder={placeholder()}
            value={row.text()}
            change={row.setText}
            onKeyDown={event => next(item, row, event)}
          />
        </Show>
        <Action
          compact
          class={styles.remove}
          label={title ? t(row.removed() ? 'restoreIdea' : 'deleteIdea') : t(row.removed() ? 'restorePoint' : 'deletePoint')}
          symbol={row.removed() ? 'undo' : 'trash'}
          action={() => {
            setActive(undefined)
            if (!title && !row.text().trim()) item.setPoints(list => list.filter(p => p !== row))
            else row.toggle()
          }}
        />
      </div>
    )
  }
  onSettled(() => {
    function leave(event: BeforeUnloadEvent) {
      if (dirty()) event.preventDefault()
    }
    function link(event: MouseEvent) {
      const href = (event.target as Element).closest('a')?.getAttribute('href')
      if (!href?.startsWith('#')) return
      event.preventDefault()
      void run(() => props.follow(href))
    }
    container.addEventListener('click', link)
    window.addEventListener('beforeunload', leave)
    return () => {
      container.removeEventListener('click', link)
      window.removeEventListener('beforeunload', leave)
    }
  })
  return (
    <div
      ref={element => {
        container = element
      }}
      class={styles.ideas}
    >
      <div class={styles.tools}>
        <TextField
          label={t('searchIdeas')}
          bare
          name="ideaSearch"
          value={query()}
          placeholder={t('searchIdeas')}
          change={value => {
            setActive(undefined)
            setQuery(value)
          }}
        />
        <div class={styles.actions} hidden={!dirty()}>
          <Action label={t('cancel')} disabled={busy()} action={() => setDiscard(true)} />
          <Action label={t('save')} primary disabled={busy() || missing()} action={save} />
        </div>
      </div>
      <article class={styles.page} inert={busy()}>
        <For
          each={visible()}
          fallback={
            <Show when={query().trim()}>
              <p class="empty">{t('noIdeasFound')}</p>
            </Show>
          }
        >
          {item => (
            <section class={styles.group} data-idea={item.original?.id} tabindex="-1">
              <h2 class={styles.heading}>{field(item, item.heading)}</h2>
              <Show when={!item.heading.removed()}>
                <Show when={!item.heading.text().trim()}>
                  <small role="alert">{t('ideaMissing')}</small>
                </Show>
                <ul>
                  <For each={item.points()}>{row => <li>{field(item, row)}</li>}</For>
                  <Show when={!item.points().some(p => !p.removed() && !p.text().trim())}>
                    <li class={styles.more}>
                      <button type="button" class={styles.hint} onClick={() => addPoint(item)}>
                        {t('addPoint')}
                      </button>
                    </li>
                  </Show>
                </ul>
              </Show>
            </section>
          )}
        </For>
        <div class={styles.heading} onFocusIn={() => setActive(undefined)}>
          <Show keyed when={sequence()}>
            {_id => (
              <CompactField
                label={t('ideaHeading')}
                name="idea"
                placeholder={t('ideaPlaceholder')}
                value={capture()}
                change={setCapture}
                onKeyDown={event => {
                  if (enter(event)) startGroup()
                }}
              />
            )}
          </Show>
        </div>
        <Show
          when={capture().trim()}
          fallback={
            <Show when={!groups().length && !query().trim()}>
              <small>{t('ideaHint')}</small>
            </Show>
          }
        >
          <div class={styles.group}>
            <ul>
              <li class={styles.more}>
                <button type="button" class={styles.hint} onClick={startGroup}>
                  {t('addPoint')}
                </button>
              </li>
            </ul>
          </div>
        </Show>
      </article>
      <Show when={discard()}>
        <Confirmation
          title={t('discardTitle')}
          message={t('discardRecord')}
          cancelLabel={t('stay')}
          acceptLabel={t('discard')}
          cancel={() => setDiscard(false)}
          accept={clearDraft}
        />
      </Show>
    </div>
  )
}
export function renderIdeas(root: HTMLElement, props: Collection) {
  return render(() => <Ideas {...props} />, root)
}
