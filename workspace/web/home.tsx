import { render } from '@solidjs/web'
import { createSignal, Show } from 'solid-js'
import { SearchField } from './components/controls'
import { WindowedList } from './components/windowed-list'
import { SectionLabel, ShiftTime } from './home-art'
import { browser } from './home-browser'
import { fullViews, type Home, labels, type Section, sections, sectionSources, type Sources } from './home-sections'
import { createViewport } from './home-viewport'
import { t } from './i18n'
import { ScopeFilters, Skill, SkillWarning, Totals } from './retro'
import { icon, run } from './ui'
import styles from './home.module.css'

type Choose = (section: Section, key?: string) => void

function Column(props: { section: Section; home: Home; source: Sources[Section]; select: Choose; query: string; zoom: number }) {
  const { section, home, source } = props
  const sizes = (home.position.sizes ??= {})
  const memory = (sizes[section] ??= {})

  const title = () => t(labels[section])
  const filtered = () => source.read() ?? []
  const [target, caption] = fullViews[section]
  const empty = () =>
    t(
      props.query
        ? 'homeEmpty'
        : section === 'shifts'
          ? 'homeNoShifts'
          : section === 'files'
            ? 'homeNoFiles'
            : section === 'notes'
              ? source.scope?.only()
                ? 'homeNoSkills'
                : 'homeNoNotes'
              : 'empty',
    )
  return (
    <section class={styles.index} data-column={section} aria-label={title()}>
      <div class={styles.heading}>
        <h2>
          <button onClick={() => props.select(section)}>
            <SectionLabel section={section} />
          </button>
        </h2>
        <span>{filtered().length}</span>
        <button data-page={target} title={t(caption)} aria-label={t(caption)} onClick={() => run(() => home.show(target))}>
          {icon('openFile')}
        </button>
        {source.scope && (
          <div class="skill-rail">
            <ScopeFilters scope={source.scope} compact />
          </div>
        )}
      </div>
      {source.scope && <SkillWarning scope={source.scope} />}
      <Show when={!filtered().length && !source.scope?.failed()}>
        <p>{source.read() === undefined ? t('loadingLinks') : source.read() === null ? t('homeUnavailable') : empty()}</p>
      </Show>
      <WindowedList memory={memory} each={filtered()} key={row => row.key} estimate={section === 'shifts' ? 184 : 106} zoom={props.zoom}>
        {row => (
          <button
            class={section === 'shifts' ? styles.message : styles.row}
            onClick={() => (section === 'cases' ? run(() => home.edit(row.key)) : props.select(section, row.key))}
          >
            {section === 'shifts' ? (
              <span class={styles.messageBody}>
                <span>
                  <strong>{row.label}</strong>
                  {row.at && <ShiftTime at={row.at} />}
                </span>
                {row.title}
                {row.status && <small class={styles.status}>{row.status}</small>}
                <Totals stats={row.stats} />
              </span>
            ) : (
              <>
                {row.label ? <b>{row.label}</b> : icon(section === 'files' ? 'file' : section === 'ideas' ? 'ideas' : 'shield')}
                <span>
                  <strong>{row.title}</strong>
                  {row.review && <span class={styles.review}>{t('sizeReview')}</span>}
                  {row.skill && <Skill row={row.skill} />}
                  {row.description && <small>{row.description}</small>}
                </span>
              </>
            )}
          </button>
        )}
      </WindowedList>
    </section>
  )
}

export function renderHome(content: HTMLElement, home: Home) {
  return render(() => {
    const [query, changeQuery] = createSignal(home.position.query)
    const { Viewport, zoom, resetSearch } = createViewport(home.position, home.history)
    function setQuery(value: string) {
      home.cancel()
      resetSearch(tabs.overview())
      home.position.query = value
      changeQuery(value)
    }
    const search = () => query().trim().toLowerCase()
    const sources = sectionSources(home, search, () => resetSearch(tabs.overview()))
    const tabs = browser(home, search, sources)
    return (
      <div
        class={styles.canvas}
        data-canvas=""
        data-mode={tabs.overview() ? 'overview' : 'section'}
        onKeyDown={event => {
          if (event.key === 'Escape' && !tabs.overview() && !event.defaultPrevented) {
            event.preventDefault()
            tabs.back()
          }
        }}
      >
        <div class={styles.controlBar}>
          <SearchField class={styles.find} label={t('homeSearch')} value={query()} change={setQuery} clear={t('homeClear')} />
        </div>
        {tabs.bar()}
        <Show when={home.unavailable}>
          <button class={styles.retry} onClick={() => run(() => home.show('home'))}>
            {t('homeNoIndex')} {t('homeRetry')}
          </button>
        </Show>
        <Viewport overview={tabs.overview()} panels={tabs.panels()}>
          {sections.map(section => (
            <Column section={section} select={tabs.select} zoom={zoom()} home={home} source={sources[section]} query={search()} />
          ))}
        </Viewport>
      </div>
    )
  }, content)
}
