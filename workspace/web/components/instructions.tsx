import { render } from '@solidjs/web'
import { createMemo, createSignal, Show } from 'solid-js'
import type { instructionPreview } from '../../project'
import { t } from '../i18n'
import { unwrap } from '../records'
import { icon } from '../ui'
import { Choice, Segments } from './controls'
import { article } from './reader'
import styles from './instructions.module.css'

type Preview = ReturnType<typeof instructionPreview>
type Profiles = Pick<Preview, 'main' | 'worker'>
const topics = {
  terms: 'guideTerms',
  board: 'guideBoard',
  user: 'guideUser',
  glossary: 'guideGlossary',
  knowledge: 'guideKnowledge',
  mechanism: 'guideMechanism',
  docs: 'guideDocs',
  editing: 'guideEditing',
  letter: 'guideLetter',
  flow: 'guideFlow',
  records: 'guideRecords',
  migration: 'guideMigration',
} as const

export function renderInstructions(content: HTMLElement, data: Preview | Profiles) {
  const guides = 'guides' in data ? data.guides : undefined
  return render(() => {
    const [mode, setMode] = createSignal('startup')
    const [level, setLevel] = createSignal<keyof Preview['main']>(3)
    const [worker, setWorker] = createSignal<keyof Preview['worker']>()
    const [topic, setTopic] = createSignal('intro')
    const [raw, setRaw] = createSignal(false)
    const guide = () => mode() === 'guide'
    const profiles = () => ({
      1: t('mainLevel', { level: 1 }),
      2: t('mainLevel', { level: 2 }),
      3: t('mainLevel', { level: 3 }),
      ...(!guide() && { read: t('workerRead'), edit: t('workerEdit'), context: t('workerContext') }),
    })
    function choose(value: string) {
      if (value === 'read' || value === 'edit' || value === 'context') setWorker(value)
      else {
        if (!guide()) setWorker(undefined)
        setLevel(Number(value) as keyof Preview['main'])
      }
    }
    const profile = () => (!guide() && worker()) || String(level())
    const source = () => (
      <button class={styles.source} aria-pressed={raw() ? 'true' : 'false'} onClick={() => setRaw(value => !value)}>
        {icon('code')}
        <span class="control-label">{t('rawText')}</span>
      </button>
    )
    const text = createMemo(() => {
      if (guide() && guides) {
        if (topic() === 'intro') return unwrap(data.main[level()])
        const entry = guides.find(row => row.section === topic())!
        return typeof entry.text === 'string' ? entry.text : entry.text[level()]
      }
      const access = worker()
      return access ? data.worker[access] : data.main[level()]
    })
    return (
      <section class={styles.instructions}>
        <div class={styles.heading}>
          <h2>{t(guides ? 'shiftInstructions' : 'ownerBuiltIn')}</h2>
          <Show when={guides} fallback={source()}>
            <Segments
              label={t('instructionMode')}
              value={mode()}
              options={{ startup: t('startup'), guide: t('onRequest') }}
              change={setMode}
            />
          </Show>
        </div>
        <p>{t(!guides ? 'builtInPreview' : guide() ? 'guidePreview' : 'startupPreview')}</p>
        <div class={styles.controls}>
          <div class={styles.field} data-profiles={guides ? undefined : ''}>
            <small>{t(guide() ? 'guideLevel' : 'sizeRole')}</small>
            <Show when={!guides}>
              <Segments label={t('sizeRole')} value={profile()} options={profiles()} change={choose} />
            </Show>
            <Choice label={t(guide() ? 'guideLevel' : 'sizeRole')} value={profile()} options={profiles()} change={choose} />
          </div>
          <Show when={guide() && guides}>
            <div class={styles.field}>
              <small>{t('guideSection')}</small>
              <Choice
                label={t('guideSection')}
                value={topic()}
                options={{ intro: 'shift_guide()', ...Object.fromEntries(guides!.map(({ section }) => [section, t(topics[section])])) }}
                change={setTopic}
              />
            </div>
          </Show>
          <Show when={guides}>{source()}</Show>
        </div>
        <div lang="en">
          <Show when={raw()} fallback={article({ text: unwrap(text()) }, 'instructions')}>
            <pre>{text()}</pre>
          </Show>
        </div>
      </section>
    )
  }, content)
}
