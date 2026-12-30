import { For, Show } from 'solid-js'
import type { WindowTotals } from '../../core/src/project/archive'
import type { Item, Preview, Scope } from './home-sections'
import { t } from './i18n'
import { icon } from './ui'
import './retro.css'

type SkillRow = NonNullable<Item['skill']>
type Detail = NonNullable<Preview['activity']>

function actions(row: Detail['notes'][number] | WindowTotals) {
  return [
    row.created && t('windowCreated', { count: row.created }),
    row.edited && t('windowEdited', { count: row.edited }),
    row.confirmed && t('windowConfirmed', { count: row.confirmed }),
  ].filter((value): value is string => !!value)
}

function totals(row: WindowTotals) {
  return [t('windowTouched', { count: row.touched }), t('windowFiles', { count: row.files })]
}

export function Totals({ stats }: { stats?: WindowTotals }) {
  if (!stats) return <small class="retro-old">{t('windowUnknown')}</small>
  return (
    <small class="retro-stats">
      {stats.partial && <span>{t('windowPartial')}</span>}
      {stats.touched > 0 && (
        <span class="retro-kinds">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m4 16 13-13 4 4-13 13-5 1zm10-10 4 4M4 16l4 4" />
          </svg>
          <For each={actions(stats)}>{action => <span>{action}</span>}</For>
        </span>
      )}
      <span class="retro-total">
        <For each={totals(stats)}>{value => <span>{value}</span>}</For>
      </span>
    </small>
  )
}

export function Review({ stats }: { stats?: Detail }) {
  if (!stats) return <p class="retro-unavailable">{t('windowUnknown')}</p>
  const count = stats.created + stats.edited + stats.confirmed
  return (
    <div class="retro-log">
      <details open={!matchMedia('(max-width: 800px), (max-height: 690px)').matches}>
        <summary>
          <span>{t('windowSummary')}</span>
          <span>{[stats.partial && t('windowPartial'), ...totals(stats)].filter(Boolean).join(' · ')}</span>
          {icon('down')}
        </summary>
        {!stats.files && !stats.touched && !stats.partial && <p>{t('windowEmpty')}</p>}
        {stats.touched > 0 && (
          <div class="retro-head">
            {t('annotations')} · {t('windowActions', { count })}
          </div>
        )}
        <For each={stats.notes}>
          {note => (
            <div class="retro-line">
              <b>{note.id}</b>
              <span>{note.title}</span>
              <span>{actions(note).join(' · ')}</span>
            </div>
          )}
        </For>
        {stats.files > 0 && <div class="retro-head">{t('windowDescriptions')}</div>}
        <For each={stats.paths}>
          {file => (
            <div class="retro-line">
              {icon('file')}
              <span>{file.path}</span>
              <span>{t(file.updated ? 'windowUpdated' : 'windowNew')}</span>
            </div>
          )}
        </For>
        {(stats.touched > stats.notes.length || stats.files > stats.paths.length) && <p>{t('windowHidden')}</p>}
      </details>
    </div>
  )
}

export function ScopeFilters({ scope, compact }: { scope: Scope; compact?: boolean }) {
  return (
    <div class="skill-selector" role="group" aria-label={t('skillScope')}>
      <button aria-pressed={scope.only() ? 'false' : 'true'} onClick={() => scope.change(false)}>
        {t('skillAll')}
      </button>
      <button
        aria-label={t('skillFilter')}
        aria-pressed={scope.only() ? 'true' : 'false'}
        title={compact ? t(scope.only() ? 'skillReset' : 'skillFilter') : undefined}
        onClick={() => scope.change(!compact || !scope.only())}
      >
        {icon('book')}
        <span>{t('skillFilter')}</span>
      </button>
    </div>
  )
}

export function SkillWarning({ scope }: { scope: Scope }) {
  return (
    <Show when={scope.failed()}>
      <div class="skill-warning" role="status">
        {t('skillFailed')} <button onClick={scope.retry}>{t('homeRetry')}</button>
      </div>
    </Show>
  )
}

export function Scopes({ scope }: { scope: Scope }) {
  return (
    <>
      <ScopeFilters scope={scope} />
      <SkillWarning scope={scope} />
    </>
  )
}

export function Skill({ row }: { row: SkillRow }) {
  return (
    <small class="skill-meta" data-shared={row.id.startsWith('G#') ? '' : undefined}>
      <span>
        {icon('book')}
        {row.skill}
      </span>
      <span>{t(row.id.startsWith('G#') ? 'skillShared' : 'skillLocal')}</span>
    </small>
  )
}

export function Origin({ row }: { row: SkillRow }) {
  return (
    <div class="skill-origin">
      <Skill row={row} />
      <For each={row.targets}>{place => <div>{place.skill === row.skill ? place.target : place.skill + ' · ' + place.target}</div>}</For>
      {row.review && <p>{t('skillReview')}</p>}
    </div>
  )
}
