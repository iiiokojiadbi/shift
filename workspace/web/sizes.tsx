import { render } from '@solidjs/web'
import { Button } from '@ui-sdk/solid/button'
import { createSignal, For, Show } from 'solid-js'
import type { SizeRow, SizeTree } from '../../core/src/sizes'
import { Action, Segments } from './components/controls'
import { locale, t } from './i18n'
import styles from './sizes.module.css'
import { icon, run } from './ui'

interface Navigation {
  branches: Map<string, boolean>
  role: (role: string) => Promise<void>
  open: (row: SizeRow) => Promise<void>
  canOpen: (row: SizeRow) => boolean
}

const labels = {
  session: 'sizeSession',
  doctrine: 'sizeDoctrine',
  continuation: 'sizeContinuation',
  recent: 'sizeRecent',
  remarks: 'sizeRemarks',
  draft: 'sizeDraft',
  estimate: 'sizeEstimate',
  missing: 'sizeMissing',
  framing: 'sizeFraming',
  map: 'sizeMap',
  rules: 'sizeRules',
  ownerGroup: 'ownerUngrouped',
  saved: 'sizeSaved',
  available: 'sizeAvailable',
  documentation: 'documentation',
  runbook: 'runbook',
  experience: 'experience',
  mechanism: 'mechanism',
  unavailable: 'sizeUnavailable',
  file: 'files',
} as const
const number = (value: number) => value.toLocaleString(locale())

export function renderSizes(root: HTMLElement, report: SizeTree, navigation: Navigation) {
  const worker = report.role === 'worker'
  const estimate = report.included.some(group => group.children?.some(row => row.kind === 'estimate'))
  function branch(row: SizeRow, parent: string, total: number) {
    const key = `${parent}/${row.path ?? row.kind}`
    const [expanded, setExpanded] = createSignal(navigation.branches.get(key) ?? (row.kind === 'session' || row.kind === 'continuation'))
    function toggle() {
      const value = !expanded()
      navigation.branches.set(key, value)
      setExpanded(value)
    }
    const group = !!row.children?.length
    const label = () =>
      row.kind === 'estimate'
        ? t('sizeEstimate')
        : ((row.kind === 'ownerGroup' ? row.path : row.path?.replace(/^\.shift\//, '')) ?? t(labels[row.kind]))
    const share = total ? Math.min(100, (row.tokens * 100) / total) : 0
    return (
      <li>
        <div class={styles.row} data-size={row.kind}>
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
          <span class={styles.count}>{row.kind === 'unavailable' ? t('sizeUnavailable') : number(row.tokens)}</span>
        </div>
        <Show when={group && expanded()}>
          <ul>
            <For each={row.children}>{child => branch(child, key, total)}</For>
          </ul>
        </Show>
      </li>
    )
  }
  return render(
    () => (
      <section class={styles.sizes}>
        <div class={styles.head}>
          <h2>
            {t('sizeTotal')} <strong>≈ {number(report.total)}</strong>
          </h2>
          <Segments
            label={t('sizeRole')}
            value={report.role}
            options={{ main: 'Main', worker: 'Worker' }}
            change={role => run(() => navigation.role(role))}
          />
        </div>
        <p>{t('sizeMethod', { method: report.method === 'estimate' ? t('sizeFallback') : report.method })}</p>
        <ul>
          <For each={report.included}>{row => branch(row, report.role, report.total)}</For>
        </ul>
        {worker && <p>{t('sizeWorkerNote')}</p>}
        {estimate && <p>{t('sizeLetterNote')}</p>}
        {!!report.outside.length && (
          <div class={styles.outside}>
            <h3>{t('sizeOutside')}</h3>
            <p>{t('sizeOnDemand')}</p>
            <ul>
              <For each={report.outside}>{row => branch(row, report.role, row.tokens)}</For>
            </ul>
          </div>
        )}
      </section>
    ),
    root,
  )
}
