import { createSignal, For, Show } from 'solid-js'
import { Action } from './components/controls'
import type { EditFocus } from './composer/inline'
import type { Case } from './draft'
import { date, t } from './i18n'
import { CompactField, InlineMarkup, MarkupField } from './markup'
import { run } from './ui'
import styles from './editor.module.css'

export type CommentRequest = (
  action: 'comment' | 'editComment' | 'deleteComment',
  input: { text?: string; index?: number },
) => Promise<Case>

interface CommentProps {
  row: Case
  modify: CommentRequest
  pending: (dirty: boolean) => void
  lock: (busy: boolean) => void
  legacy: boolean
}

export function Comments(props: CommentProps) {
  const { row } = props
  const [comments, setComments] = createSignal(row.comments)
  const [text, setText] = createSignal('')
  const [target, setTarget] = createSignal<number | null>(null)
  const [composer, setComposer] = createSignal(0)
  function changed(value: string, index: number | null) {
    return index === null ? !!value.trim() : value !== comments()[index]?.text
  }
  const dirty = () => changed(text(), target())
  const composing = () => dirty() || target() !== null
  function change(value: string) {
    setText(value)
    props.pending(changed(value, target()))
  }
  let draft!: HTMLDivElement
  function compose(value = '', index: number | null = null) {
    if (target() === null && index !== null) draft.style.minHeight = `${draft.getBoundingClientRect().height}px`
    if (index === null) draft.style.removeProperty('min-height')
    setTarget(index)
    setText(value)
    props.pending(changed(value, index))
    setComposer(n => n + 1)
  }
  async function send(remove?: number) {
    const index = remove ?? target()
    const deleting = remove !== undefined
    if (!deleting && !dirty()) return compose()
    if (deleting && !confirm(t('confirmComment'))) return
    if (!deleting && !text().trim()) throw Error(t('emptyComment'))
    props.lock(true)
    try {
      const fresh = await props.modify(deleting ? 'deleteComment' : index === null ? 'comment' : 'editComment', {
        index: index ?? undefined,
        text: deleting ? undefined : text(),
      })
      // Appending commutes with a concurrent edit. Never adopt a revision that would let stale fields overwrite it.
      if (fresh.revision === row.revision + 1) row.revision = fresh.revision
      row.comments = fresh.comments
      setComments(row.comments)
      compose()
    } finally {
      props.lock(false)
    }
  }
  let focus: EditFocus = true
  function shortcut(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault()
      void run(() => send())
    }
  }
  return (
    <section class={styles.section}>
      <h3>
        {t('comments')} · {comments().length}
      </h3>
      <For each={comments()}>
        {(item, index) => (
          <div class={styles.comment}>
            <div class={styles.line}>
              <small>
                {date(item.at)} {item.editedAt && ` · ${t('edited')}`}
              </small>
              <Show
                when={target() === index()}
                fallback={
                  <>
                    <Action
                      compact
                      label={t('reply')}
                      symbol="reply"
                      disabled={composing()}
                      action={() =>
                        compose(
                          `${item.text
                            .split(/\r?\n/)
                            .map(line => `> ${line}`)
                            .join('\n')}\n\n`,
                        )
                      }
                    />
                    {!props.legacy && (
                      <Action compact label={t('deleteComment')} symbol="trash" disabled={composing()} action={() => send(index())} />
                    )}
                  </>
                }
              >
                <Action compact label={t('cancel')} symbol="close" action={() => compose()} />
                <Action compact label={t('saveComment')} symbol="check" action={() => send()} disabled={!text().trim()} />
              </Show>
            </div>
            <Show
              when={target() === index()}
              fallback={
                <InlineMarkup
                  label={t('editComment')}
                  disabled={props.legacy || dirty()}
                  edit={caret => {
                    focus = caret
                    compose(item.text, index())
                  }}
                  text={item.text}
                />
              }
            >
              <CompactField name="comment" focus={focus} label={t('editComment')} onKeyDown={shortcut} value={text()} change={change} />
            </Show>
          </div>
        )}
      </For>
      <div
        ref={element => {
          draft = element
        }}
      >
        <Show when={target() === null}>
          <Show keyed when={composer() + 1}>
            {_key => <MarkupField name="comment" label={t('comment')} onKeyDown={shortcut} value={text()} change={change} />}
          </Show>
          <div class={styles.actions}>
            <Action label={t('addComment')} symbol="plus" action={() => send()} disabled={!text().trim()} />
            <Show when={composing()}>
              <Action label={t('cancel')} action={() => compose()} />
            </Show>
          </div>
        </Show>
      </div>
    </section>
  )
}
