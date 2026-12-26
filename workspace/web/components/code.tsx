import { render } from '@solidjs/web'
import { Input } from '@ui-sdk/solid/input'
import { createSignal, For, Show } from 'solid-js'
import type { codePoints } from '../../../core/src/records/sources'
import { t } from '../i18n'
import { fragment } from '../markdown'
import { recordLabel } from '../record-labels'
import { api, icon, run } from '../ui'
import { Action, Modal } from './controls'
import styles from './code.module.css'

export type CodePoint = ReturnType<typeof codePoints>[number]
type OpenRecord = (path: string) => Promise<void>
const location = (row: CodePoint) =>
  [row.file, row.selection, (row.lines || row.routeLines) && 'L' + (row.lines || row.routeLines)].filter(Boolean).join(' · ')

function explanation(text: string) {
  const body = document.createElement('div')
  body.append(fragment(text))
  // Navigation belongs to the live record, outside the read-only preview.
  for (const link of body.querySelectorAll('a')) link.removeAttribute('href')
  return body
}

export function CodeLinks(props: { rows: CodePoint[]; endpoint: string; paused?: boolean; open?: OpenRecord }) {
  const [preview, show] = createSignal<CodePoint>()
  const [pending, load] = createSignal('')
  const [stale, recheck] = createSignal(new Set<string>())
  async function inspect(row: CodePoint) {
    if (!row.point || pending() || props.paused) return
    load(row.point)
    try {
      const current = await api(props.endpoint + '?id=' + encodeURIComponent(row.point))
      if (props.paused) return
      if (current?.point === row.point && current.excerpt) show(current)
      else recheck(old => new Set([...old, row.point!]))
    } finally {
      load('')
    }
  }
  return (
    <Show when={props.rows.length > 0}>
      <section class={styles.links} aria-label={t('codeLinks')} aria-busy={pending() ? 'true' : 'false'}>
        {!props.open && <strong>{t('codeLinks')}</strong>}
        <For each={props.rows}>
          {row => {
            if (row.routeOnly)
              return (
                <div class={styles.point}>
                  {icon(row.routeState === 'route' ? 'code' : 'alert')}
                  <span>
                    <strong>
                      {location(row)}
                      {row.previousLines && ' · ' + t('codePrevious') + ' L' + row.previousLines}
                    </strong>
                    <small>
                      {[
                        props.open && recordLabel(row.path),
                        row.section,
                        row.note,
                        t(row.routeState === 'route' ? 'codeRoute' : 'codeRouteLost'),
                      ]
                        .filter(Boolean)
                        .join(' → ')}
                    </small>
                  </span>
                </div>
              )
            const blocked = () => !row.point || stale().has(row.point)
            return (
              <button class={styles.point} disabled={props.paused || blocked()} onClick={() => run(() => inspect(row))}>
                {icon('code')}
                <span>
                  <strong>{blocked() ? row.file : location(row)}</strong>
                  <small>
                    {[props.open && recordLabel(row.path), row.section, row.note, blocked() && t('codeReview')].filter(Boolean).join(' → ')}
                  </small>
                </span>
                {pending() === row.point && row.point ? '…' : icon(blocked() ? 'alert' : 'right')}
              </button>
            )
          }}
        </For>
      </section>
      <Show keyed when={preview()}>
        {row => {
          const first = Number(row.lines?.split('-')[0])
          const close = () => show(undefined)
          const lines = row.excerpt!.snippet.split('\n')
          return (
            <Modal
              title={
                <>
                  {row.file}
                  <small class={styles.place}>
                    {[row.selection, 'L' + row.lines, row.moved && t('codeMoved')].filter(Boolean).join(' · ')}
                  </small>
                </>
              }
              class={styles.dialog!}
              close={close}
              initialFocus=".heading button"
              actions={<Action class={styles.close} compact label={t('close')} symbol="close" action={close} />}
            >
              <div class={styles.pair}>
                <pre tabindex={0} aria-label={location(row)}>
                  <span aria-hidden="true">{lines.map((_, i) => first + i).join('\n')}</span>
                  <code>{row.excerpt!.snippet}</code>
                </pre>
                <section class={styles.note}>
                  <small>{recordLabel(row.path)}</small>
                  {explanation(row.excerpt!.explanation)}
                  {props.open && (
                    <Action
                      label={t('codeRecord')}
                      symbol="right"
                      action={() => {
                        close()
                        return props.open?.(row.path)
                      }}
                    />
                  )}
                </section>
              </div>
            </Modal>
          )
        }}
      </Show>
    </Show>
  )
}

export function renderCodeMap(content: HTMLElement, data: CodePoint[], endpoint: string, open: OpenRecord) {
  const [query, search] = createSignal('')
  const ordered = data.toSorted(
    (a, b) => a.file.localeCompare(b.file) || Number(a.lines?.split('-')[0] ?? Infinity) - Number(b.lines?.split('-')[0] ?? Infinity),
  )
  const rows = () =>
    ordered.filter(row =>
      [recordLabel(row.path), row.path, row.section, row.file, row.selection, row.note].join(' ').toLowerCase().includes(query()),
    )
  return render(
    () => (
      <>
        <Input
          class={styles.search}
          aria-label={t('codeSearch')}
          placeholder={t('codeSearch')}
          onValueChange={value => search(value.toLowerCase().trim())}
        />
        <CodeLinks rows={rows()} open={open} endpoint={endpoint} />
        <Show when={!rows().length}>
          <p class="empty">{t('codeEmpty')}</p>
        </Show>
      </>
    ),
    content,
  )
}
