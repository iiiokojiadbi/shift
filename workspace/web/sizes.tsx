import { render } from '@solidjs/web'
import { Button } from '@ui-sdk/solid/button'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import type { SizeRow, SizeTree } from '../../core/src/context/sizes'
import { shiftLabel } from '../../core/src/layout'
import { Action, Segments } from './components/controls'
import { locale, t } from './i18n'
import { recordLabel } from './record-labels'
import { icon, run } from './ui'
import styles from './sizes.module.css'

interface Navigation {
  glossaryPath?: string
  role: (role: string) => Promise<void>
  open: (row: SizeRow) => Promise<void>
  canOpen: (row: SizeRow) => boolean
}

// Keep one report per role in the active project. A return visit can reuse
// an unfinished calculation. External edits mean a finished one needs checking.
export function sizeReport(role: SizeTree['role'], writes: () => number, load: () => Promise<SizeTree>) {
  const [tree, setTree] = createSignal<SizeTree>()
  const [status, setStatus] = createSignal<'loading' | 'ready' | 'failed' | 'unsupported'>('loading')
  let pending: number | undefined
  async function refresh() {
    const version = writes()
    if (pending === version) return
    pending = version
    setStatus('loading')
    try {
      const next = await load()
      if (version !== writes()) return
      if (next.role !== role) throw Error('Unexpected report role')
      // Preserve focus and filters when the displayed tree is still current.
      if (JSON.stringify(next) !== JSON.stringify(tree())) setTree(next)
      setStatus('ready')
    } catch (error) {
      if (version !== writes()) return
      setTree(undefined)
      setStatus(error instanceof Error && 'status' in error && error.status === 404 ? 'unsupported' : 'failed')
    } finally {
      if (pending === version) pending = undefined
    }
  }
  return { role, tree, status, writes, refresh, branches: new Map<string, boolean>() }
}

const labels = {
  session: 'sizeSession',
  doctrine: 'sizeDoctrine',
  continuation: 'sizeContinuation',
  recent: 'sizeRecent',
  activeCases: 'sizeActiveCases',
  remarks: 'sizeRemarks',
  draft: 'sizeDraft',
  estimate: 'sizeEstimate',
  missing: 'sizeMissing',
  framing: 'sizeFraming',
  map: 'sizeMap',
  rules: 'sizeRules',
  decisionGroup: 'decisionUngrouped',
  saved: 'sizeSaved',
  available: 'sizeAvailable',
  documentation: 'documentation',
  annotations: 'annotations',
  unavailable: 'sizeUnavailable',
  file: 'files',
} as const
const number = (value: number) => value.toLocaleString(locale())

const pair = ({ characters, tokens }: { characters: number; tokens: number }) =>
  t('sizePair', { chars: number(characters), tokens: number(tokens) })

function documentBudget(report: NonNullable<SizeTree['documents']>, navigation: Navigation) {
  const { rows, startup, full, limit, reserveUsed, reserve, overflow } = report
  const filters = {
    sizeAll: rows,
    sizeOverflow: rows.filter(row => row.overflow),
    sizeFolded: rows.filter(row => row.folded),
    sizeDescribed: rows.filter(row => row.description),
    sizeSummarized: rows.filter(row => row.summaries),
    sizeOver: rows.filter(row => row.longFile || row.longDescription),
    sizeToc: rows.filter(row => row.toc),
    sizeMissingDescription: rows.filter(row => row.missingDescription),
    sizeReview: rows.filter(row => row.reviews),
    sizeUnavailable: rows.filter(row => !row.available),
    sizeEmpty: rows.filter(row => row.available && !row.description && !row.headings && !row.virtual),
  }
  const [active, setActive] = createSignal<keyof typeof filters | null>(null)
  const matches = createMemo(() => filters[active() ?? 'sizeAll'])
  return (
    <section class={styles.budget} data-budget="">
      <h3>{t('sizeDocs')}</h3>
      <div class={styles.stats}>
        <div>
          <span>{t('sizeStart')}</span>
          <strong>{pair(startup)}</strong>
          {limit > 0 && <meter class={styles.usage} aria-label={t('sizeDocs')} min={0} max={limit} value={startup.tokens - reserveUsed} />}
          <span>{t('sizeLimit', { used: number(startup.tokens - reserveUsed), limit: number(limit) })}</span>
          <span>{t('sizeReserve', { n: number(overflow), used: number(reserveUsed), limit: number(reserve) })}</span>
          <Show when={report.omittedRows > 0}>
            <span>{t('sizeOmittedRows', { n: number(report.omittedRows) })}</span>
          </Show>
        </div>
        <div>
          <span>{t('sizeFull')}</span>
          <strong>{pair(full)}</strong>
        </div>
      </div>
      <p>
        {report.estimated ? t('sizeByteEstimate') + ' ' : ''}
        {t('sizeNext')}
      </p>
      <div class={styles.filters}>
        <For each={Object.keys(filters) as (keyof typeof filters)[]}>
          {key => (
            <Button
              data-filter={key}
              aria-pressed={active() === key ? 'true' : 'false'}
              onClick={() => setActive(active() === key ? null : key)}
            >
              <span class="control-label">
                {t(key)} <span>{number(filters[key].length)}</span>
              </span>
            </Button>
          )}
        </For>
      </div>
      <Show when={active()}>
        <ul class={styles.matches}>
          <For each={matches()} fallback={<li>{t('sizeNone')}</li>}>
            {row => (
              <li>
                <Show
                  when={row.available}
                  fallback={
                    <span>
                      {row.path} · {t('sizeUnavailable')}
                    </span>
                  }
                >
                  <Button
                    class={styles.path}
                    onClick={() =>
                      run(() =>
                        navigation.open({
                          kind: 'file',
                          target: 'document',
                          path: row.path,
                          ...(row.sizes?.file ?? { characters: 0, tokens: 0 }),
                        }),
                      )
                    }
                  >
                    {row.path}
                  </Button>
                  <div>
                    {t('sizeLines', { lines: row.lines, chars: row.descriptionLength })}{' '}
                    {row.longFile || row.longDescription ? t('sizeOver') : ''} {row.toc ? t('sizeToc') : ''}
                  </div>
                  <div>
                    {t('sizeTopics', { headings: row.headings, virtual: row.virtual, summaries: row.summaries, reviews: row.reviews })}
                  </div>
                  {row.sizes && (
                    <div>
                      {t('sizeFile')} {pair(row.sizes.file)} · {t('sizeOutline')} {pair(row.sizes.outline)}
                    </div>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  )
}

export function renderSizes(root: HTMLElement, view: ReturnType<typeof sizeReport>, navigation: Navigation) {
  const { role, tree, status, refresh, branches } = view
  function total() {
    const report = tree()
    return report ? `≈ ${number(report.total)}` : ''
  }
  function message() {
    const report = tree()
    if (status() === 'unsupported') return t('oldServer')
    if (status() === 'failed') return t('sizeFailed')
    if (!report) return t('sizeLoading')
    if (status() === 'loading') return t('sizeUpdating')
    return t('sizeMethod', { method: report.method === 'estimate' ? t('sizeFallback') : report.method })
  }
  function branch(row: SizeRow, parent: string, total: number, depth = 0) {
    const key = `${parent}/${row.path ?? row.kind}`
    const [expanded, setExpanded] = createSignal(branches.get(key) ?? (row.kind === 'session' || row.kind === 'continuation'))
    function toggle() {
      const value = !expanded()
      branches.set(key, value)
      setExpanded(value)
    }
    const group = !!row.children?.length
    const label = () => {
      if (row.kind === 'estimate') return t('sizeEstimate')
      if (!row.path) return t(labels[row.kind])
      if (row.target === 'letter' || row.target === 'history') return shiftLabel(row.path)
      if (row.target === 'decisions') return 'decisions'
      return row.kind === 'decisionGroup' ? row.path : recordLabel(row.path, navigation.glossaryPath)
    }
    const share = total ? Math.min(100, (row.tokens * 100) / total) : 0
    return (
      <li>
        <div class={styles.row} data-size={row.kind} style={{ '--depth': depth }}>
          <div class={styles.name}>
            {group ? (
              <Button class={styles.toggle} aria-expanded={expanded() ? 'true' : 'false'} onClick={toggle}>
                {icon('right')}
                <span>{label()}</span>
              </Button>
            ) : (
              <span class={styles.leaf}>{label()}</span>
            )}
            {navigation.canOpen(row) && (
              <Action
                compact
                symbol="openFile"
                class={styles.open}
                label={t('sizeOpen', { file: label() })}
                action={() => navigation.open(row)}
              />
            )}
          </div>
          <span class={styles.track} aria-hidden="true">
            <span style={{ width: `${share}%` }} />
          </span>
          <span class={styles.count}>
            {row.kind === 'unavailable' ? t('sizeUnavailable') : row.characters === undefined ? number(row.tokens) : pair(row)}
          </span>
        </div>
        <Show when={group && expanded()}>
          <ul>
            <For each={row.children}>{child => branch(child, key, total, depth + 1)}</For>
          </ul>
        </Show>
      </li>
    )
  }
  return render(() => {
    createEffect(view.writes, () => {
      void refresh()
    })
    return (
      <section class={styles.sizes}>
        <div class={styles.head}>
          <h2>
            {t('sizeTotal')}
            <strong>{total()}</strong>
          </h2>
          <Segments
            label={t('sizeRole')}
            value={role}
            options={{ main: 'Main', worker: 'Worker' }}
            change={role => run(() => navigation.role(role))}
          />
        </div>
        <p role="status" data-calculating={status() === 'loading' || undefined}>
          {message()}
        </p>
        {status() === 'failed' && <Action label={t('sizeRetry')} action={refresh} />}
        <Show keyed when={tree()}>
          {report => (
            <>
              {report.documents && documentBudget(report.documents, navigation)}
              <div class={styles.breakdown}>
                <ul>
                  <For each={report.included}>{row => branch(row, role, report.total)}</For>
                </ul>
                {role === 'worker' && <p>{t('sizeWorkerNote')}</p>}
                {report.included.some(group => group.children?.some(row => row.kind === 'estimate')) && <p>{t('sizeLetterNote')}</p>}
                {!!report.outside.length && (
                  <div class={styles.outside}>
                    <h3>{t('sizeOutside')}</h3>
                    <p>{t('sizeOnDemand')}</p>
                    <ul>
                      <For each={report.outside}>{row => branch(row, role, row.tokens)}</For>
                    </ul>
                  </div>
                )}
              </div>
            </>
          )}
        </Show>
      </section>
    )
  }, root)
}
