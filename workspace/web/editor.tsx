import { render } from '@solidjs/web'
import { createSignal, flush, onSettled, Show } from 'solid-js'
import { CaseList } from './case-list-editor'
import { type CommentRequest, Comments } from './comments'
import { Action, Confirmation, Modal, Segments, TextField } from './components/controls'
import { type Case, changedFields, type Draft, type FieldName, type Values } from './draft'
import { type configure, t } from './i18n'
import { MarkupField } from './markup'
import { Properties } from './properties'
import { run } from './ui'
import styles from './editor.module.css'

export interface Relation {
  id: string
  revision: number
  linked: boolean
}
interface Patch extends Partial<Values> {
  archived?: boolean
  sources?: string[]
  relations?: Relation[]
}

export interface EditorProps {
  draft: Draft
  back?: 'cases' | 'back'
  preferences: ReturnType<typeof configure>
  close: () => void
  links?: Pick<Case, 'kind' | 'id' | 'title' | 'status' | 'archived'>[]
  candidates?: Pick<Case, 'id' | 'title' | 'revision' | 'status' | 'parent' | 'archived'>[]
  openCase: (id: string) => Promise<void>
  openReference: (href: string) => Promise<void>
  save: (changes: Patch) => Promise<void>
  comment: CommentRequest
}

function Editor(props: EditorProps) {
  const { draft } = props
  const { row } = draft
  const [values, setValues] = createSignal(draft.values)
  const [panel, setPanel] = createSignal('content')
  const [confirmClose, setConfirmClose] = createSignal(false)
  const original = row?.sources ?? (row?.source ? [row.source] : [])
  const [sources, setSources] = createSignal(original)
  const [relations, setRelations] = createSignal<Relation[]>([])
  const sourcesChanged = () => JSON.stringify(original) !== JSON.stringify(sources())
  const epic = () => values().kind === 'epic'
  const [renaming, setRenaming] = createSignal(!row)
  const [unsent, setUnsent] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const changed = () =>
    unsent() ||
    sourcesChanged() ||
    relations().length > 0 ||
    Object.keys(values()).some(key => values()[key as FieldName] !== draft.initial[key as FieldName])
  function change(key: FieldName, value: string) {
    draft.values = { ...draft.values, [key]: value }
    setValues(draft.values)
  }
  let oldTitle = draft.values.title
  function rename(event?: MouseEvent) {
    if (busy()) return
    const prefix = document.querySelector<HTMLElement>('#overlay [data-case-id]')
    prefix?.closest<HTMLElement>('[data-title]')?.style.setProperty('--id-width', `${prefix.getBoundingClientRect().width + 9}px`)
    const hit = event && document.caretPositionFromPoint?.(event.clientX, event.clientY)
    const caret = hit?.offsetNode.parentElement === prefix?.nextElementSibling && hit ? hit.offset : 0
    if (!renaming()) oldTitle = draft.values.title
    setRenaming(true)
    flush()
    const field = document.querySelector<HTMLTextAreaElement>('#overlay textarea[name=title]')
    field?.focus()
    field?.setSelectionRange(caret, caret)
  }
  function close() {
    if (busy() || confirmClose()) return
    if (changed()) setConfirmClose(true)
    else props.close()
  }
  function section(key: 'description' | 'summary', label: string) {
    return (
      <section class={styles.section}>
        <MarkupField name={key} label={label} value={values()[key]} change={value => change(key, value)} />
      </section>
    )
  }
  async function persist(changes: Parameters<EditorProps['save']>[0]) {
    setBusy(true)
    try {
      await props.save(changes)
    } finally {
      setBusy(false)
    }
  }
  async function follow(id: string) {
    if (busy() || changed()) return
    setBusy(true)
    try {
      await props.openCase(id)
    } finally {
      setBusy(false)
    }
  }
  function save() {
    if (!draft.values.title.trim()) {
      rename()
      throw Error(t('titleError'))
    }
    if (unsent()) throw Error(t('unsent'))
    const changes: Patch = changedFields(draft)
    if (props.candidates) {
      delete changes.source
      if (sourcesChanged()) changes.sources = sources()
      if (relations().length) changes.relations = relations()
    } else if (sourcesChanged()) changes.source = sources()[0] || ''
    if (epic()) delete changes.criteria
    if (!props.links) {
      delete changes.kind
      delete changes.parent
    }
    if (row && !Object.keys(changes).length) return props.close()
    return persist(changes)
  }
  let container!: HTMLDivElement
  function followLink(e: MouseEvent) {
    const anchor = (e.target as Element).closest('a[href]')
    const href = anchor?.getAttribute('href')
    if (!href) return
    e.preventDefault()
    if (/^https?:\/\//i.test(href)) return void window.open(href, '_blank', 'noopener,noreferrer')
    if (!/^#(case|doc|idea|shift)\//.test(href)) return
    void run(async () => {
      if (changed() || busy()) throw Error(t('saveBeforeLink'))
      setBusy(true)
      try {
        await props.openReference(href)
      } finally {
        setBusy(false)
      }
    })
  }
  onSettled(() => {
    function leave(event: BeforeUnloadEvent) {
      if (changed()) event.preventDefault()
    }
    window.addEventListener('beforeunload', leave)
    container.addEventListener('click', followLink)
    return () => {
      window.removeEventListener('beforeunload', leave)
      container.removeEventListener('click', followLink)
    }
  })
  return (
    <>
      <Modal
        title={
          <span class={styles.title} data-title="" data-writing={renaming() || undefined}>
            <Show
              when={renaming()}
              fallback={
                <button
                  type="button"
                  title={t('rename')}
                  disabled={busy()}
                  onClick={rename}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      e.stopPropagation()
                      rename()
                    }
                  }}
                >
                  {row && <small data-case-id="">{row.id}</small>}
                  <span>{values().title}</span>
                </button>
              }
            >
              {row && <small data-case-id="">{row.id}</small>}
              <TextField
                name="title"
                rows={1}
                onKeyDown={e => {
                  if (!renaming() || e.isComposing) return
                  if (e.key === 'Enter' && row && draft.values.title.trim()) {
                    e.preventDefault()
                    setRenaming(false)
                  } else if (e.key === 'Escape' && row) {
                    e.preventDefault()
                    e.stopPropagation()
                    change('title', oldTitle)
                    setRenaming(false)
                  }
                }}
                bare
                label={t('title')}
                placeholder={t('title')}
                value={values().title}
                disabled={busy()}
                change={value => change('title', value)}
              />
            </Show>
          </span>
        }
        close={close}
        class={props.back ? styles.dialog + ' ' + styles.sheet : styles.dialog || ''}
        initialFocus={row ? 'content' : 'textarea[name=title]'}
        actions={
          <>
            {props.back && <Action class={styles.back} symbol="left" label={t(props.back)} action={close} disabled={busy()} />}
            {row ? (
              <Action
                class={styles.secondary}
                symbol="archive"
                label={t(row.archived ? 'restore' : 'moveArchive')}
                disabled={busy() || changed()}
                action={() => persist({ archived: !row.archived })}
              />
            ) : (
              !props.back && <Action label={t('cancel')} action={close} disabled={busy()} />
            )}
            <Action primary symbol="check" label={t(row ? 'save' : 'create')} action={save} disabled={busy()} />
            {!props.back && <Action compact symbol="close" label={t('close')} action={close} disabled={busy()} />}
          </>
        }
      >
        {props.back && (
          <div class={styles.panelSwitch}>
            <Segments
              label={t('tasks')}
              options={{ content: t('caseContent'), properties: t('caseProperties') }}
              value={panel()}
              change={setPanel}
            />
          </div>
        )}
        <div
          ref={element => {
            container = element
          }}
          inert={busy()}
          class={styles.columns}
          data-panel={props.back ? panel() : undefined}
        >
          <fieldset class={styles.fields} disabled={busy()}>
            {section('description', t('description'))}
            <Show when={!epic()}>
              <CaseList field="criteria" source={draft.values.criteria} change={change} />
            </Show>
            <CaseList field="decision" epic={epic()} source={draft.values.decision} change={change} />
            {section('summary', t('summary'))}
            {row && (
              <Show when={!epic() && row.kind !== 'epic'}>
                <Comments row={row} modify={props.comment} legacy={!props.links} pending={setUnsent} lock={setBusy} />
              </Show>
            )}
          </fieldset>
          <fieldset class={styles.fields} disabled={busy()} aria-label={t('caseProperties')}>
            <Properties
              {...props}
              sources={original}
              changeSources={setSources}
              relations={relations()}
              setRelations={setRelations}
              unsent={unsent()}
              openCase={follow}
              values={values()}
              change={change}
              dirty={changed()}
            />
          </fieldset>
        </div>
      </Modal>
      <Show when={confirmClose()}>
        <Confirmation
          title={t('discardTitle')}
          message={t('discardChanges')}
          cancelLabel={t('stay')}
          acceptLabel={t('discard')}
          cancel={() => setConfirmClose(false)}
          accept={props.close}
        />
      </Show>
    </>
  )
}
export function mountEditor(root: HTMLElement, props: EditorProps) {
  return render(() => <Editor {...props} />, root)
}
