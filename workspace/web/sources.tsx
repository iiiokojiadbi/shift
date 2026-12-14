import { createSignal, flush, For, Show } from 'solid-js'
import { Action, TextField } from './components/controls'
import { type EditFocus, InlineText } from './composer/inline'
import { t } from './i18n'
import styles from './editor.module.css'

function link(text: string) {
  if (!/^https?:\/\/\S+$/i.test(text)) return
  return URL.canParse(text) ? text : undefined
}

export function Sources(props: { initial: string[]; multiple: boolean; change: (values: string[]) => void }) {
  const readOnly = !props.multiple && props.initial.length > 1
  const [tags, setTags] = createSignal(props.initial)
  const [entry, setEntry] = createSignal<number>()
  const [text, setText] = createSignal('')
  function edit(index: number, caret?: EditFocus) {
    setEntry(index)
    setText(tags()[index] || '')
    flush()
    const input = document.querySelector<HTMLTextAreaElement>('#overlay textarea[name=source]')
    input?.focus()
    if (caret && caret !== true) input?.setSelectionRange(caret.offset, caret.offset)
  }
  function withText(value: string) {
    const index = entry()
    const next = tags().slice()
    if (index !== undefined && value.trim()) next[index] = value
    return next
  }
  function finish(cancel = false) {
    const next = cancel ? tags() : withText(text())
    setTags(next)
    setEntry(undefined)
    props.change(next)
  }
  function remove(index: number) {
    const next = tags().filter((_, i) => index !== i)
    setTags(next)
    props.change(next)
  }
  function editor() {
    return (
      <div class={styles.source}>
        <TextField
          name="source"
          bare
          label={t('source')}
          rows={1}
          value={text()}
          placeholder={t('sourceHint')}
          change={value => {
            setText(value)
            props.change(withText(value))
          }}
          onKeyDown={e => {
            if (e.isComposing || (e.key !== 'Escape' && (e.key !== 'Enter' || e.shiftKey))) return
            e.preventDefault()
            e.stopPropagation()
            finish(e.key === 'Escape')
          }}
        />
        <Action compact label={t('finishItem')} symbol="check" action={() => finish()} />
        <Action compact label={t('cancel')} symbol="close" action={() => finish(true)} />
      </div>
    )
  }
  return (
    <div class={styles.status}>
      <div class={styles.line}>
        <h3>{t('source')}</h3>
        <Show when={entry() === undefined && (props.multiple || !tags().length)}>
          <Action compact label={t('addSource')} symbol="plus" action={() => edit(tags().length)} />
        </Show>
      </div>
      {readOnly && <small>{t('oldServer')}</small>}
      <For each={tags()}>
        {(value, index) => (
          <Show when={index() !== entry()} fallback={editor()}>
            <div class={styles.source}>
              <InlineText label={t('editSource')} disabled={readOnly || entry() !== undefined} edit={caret => edit(index(), caret)}>
                {value}
              </InlineText>
              <Show when={link(value)}>
                {url => (
                  <a href={url()} aria-label={value} title={value} target="_blank" rel="noopener noreferrer">
                    ↗
                  </a>
                )}
              </Show>
              {!readOnly && (
                <Action compact label={t('removeSource')} symbol="close" disabled={entry() !== undefined} action={() => remove(index())} />
              )}
            </div>
          </Show>
        )}
      </For>
      <Show when={entry() === tags().length}>{editor()}</Show>
    </div>
  )
}
