import { Button } from '@ui-sdk/solid/button'
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { type KnowledgeLink, linkSource, type LinkTarget } from '../../../core/src/documents/links'
import { KNOWLEDGE } from '../../../core/src/layout'
import { t } from '../i18n'
import { recordLabel as label } from '../record-labels'
import { api, run } from '../ui'
import { Action, Choice } from './controls'
import styles from './related.module.css'

export interface RelatedView {
  path: string
  section?: string | undefined
  endpoint: string
  open: (path: string, section?: string) => Promise<void>
}

const local = (path: string) => path.startsWith(`${KNOWLEDGE}/`)
const options = (items: string[], display = (name: string) => name) => Object.fromEntries(items.map(name => [name, display(name)]))

// A document and a topic edit the same edge. Markdown revisions never change here.
export function Related(props: { view: RelatedView; ready: () => boolean }) {
  const { path, section, endpoint, open } = props.view
  const knowledge = local(path)
  const [rows, setRows] = createSignal<(KnowledgeLink & { problem: string })[]>()
  const [targets, setTargets] = createSignal<LinkTarget[]>()
  const [busy, setBusy] = createSignal(false)
  const [topic, setTopic] = createSignal('')
  const [heading, setHeading] = createSignal('')
  const [other, setOther] = createSignal('')
  const filtered = createMemo(() =>
    (rows() ?? []).filter(row =>
      row.file === path
        ? !section || row.topic === section
        : row.document === path && (!section || !row.section || row.section === section),
    ),
  )
  // When a runbook is open it can be on either end of the link.
  function candidates(items: LinkTarget[]) {
    const here = items.find(item => item.path === path)
    if (!here) return []
    return items.filter(item => {
      const source = linkSource(path, item.path)
      return source && (source === path ? here : item).sections.length
    })
  }
  const choices = createMemo(() => candidates(targets() ?? []))
  const available = () => choices().length > 0
  const sourceHere = () => linkSource(path, other()) === path
  const file = () => (sourceHere() ? path : other())
  const document = () => (sourceHere() ? other() : path)
  const headings = (target: string) => targets()?.find(item => item.path === target)?.sections ?? []
  function choose(value: string, initial?: LinkTarget[]) {
    const items = initial ?? targets() ?? []
    const source = linkSource(path, value)
    const here = items.find(item => item.path === path)
    const selected = section && here?.sections.includes(section) ? section : ''
    // Keep the selection at an unchanged endpoint, including a whole-file target.
    if (initial || file() !== source) setTopic((source === path && selected) || items.find(item => item.path === source)?.sections[0] || '')
    if (initial || document() !== (source === path ? value : path)) setHeading(source === path ? '' : selected)
    setOther(value)
  }
  const duplicate = () =>
    rows()?.some(row => row.file === file() && row.topic === topic() && row.document === document() && row.section === heading())
  let active = true
  async function load(pick = false) {
    try {
      const data = await api(pick ? `${endpoint}?view=choices` : endpoint)
      if (!active) return
      setRows(data.links)
      if (pick) {
        setTargets(data.targets)
        choose(candidates(data.targets)[0]?.path ?? '', data.targets)
      }
    } catch (error) {
      if ((error as { status?: number }).status !== 404 && active) throw error
    }
  }
  onSettled(() => {
    void run(() => load())
    return () => {
      active = false
    }
  })
  async function change(action: 'add' | 'remove' | 'choose', id?: string) {
    if (busy() || !props.ready()) return
    setBusy(true)
    try {
      if (action === 'choose') return await load(true)
      const input = id ? { id } : { file: file(), topic: topic(), document: document(), section: heading() }
      await api(endpoint, { action, input })
      setTargets(undefined)
      await load()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Show when={rows()}>
      <section class={styles.panel} aria-label={t(knowledge ? 'relatedFiles' : 'relatedKnowledge')}>
        <div class={styles.header}>
          <strong>{t(knowledge ? 'relatedFiles' : 'relatedKnowledge')}</strong>
          <Show when={!targets()}>
            <Action label={t('addRelation')} symbol="plus" disabled={busy()} action={() => change('choose')} />
          </Show>
        </div>
        <For each={filtered()}>
          {row => {
            const fromHere = row.file === path
            const target = fromHere ? row.document : row.file
            const title = fromHere ? row.section : row.topic
            return (
              <div class={styles.row}>
                <Button disabled={!!row.problem} onClick={() => run(() => open(target, title || undefined))}>
                  <small>{(fromHere ? row.topic : row.section) || t('wholeDocument')}</small>
                  <span>
                    {label(target)}
                    {title && ` → ${title}`}
                  </span>
                  <Show when={row.problem}>
                    <small>{t('brokenRelation')}</small>
                  </Show>
                </Button>
                <Action compact label={t('unlinkRelation')} symbol="close" disabled={busy()} action={() => change('remove', row.id)} />
              </div>
            )
          }}
        </For>
        <Show when={targets()}>
          <div class={styles.form}>
            <Show when={available()} fallback={<small>{t('noRelations')}</small>}>
              <div class={styles.field}>
                {t(knowledge ? 'relatedFile' : 'knowledge')}
                <Choice
                  label={t(knowledge ? 'relatedFile' : 'knowledge')}
                  options={options(
                    choices().map(item => item.path),
                    label,
                  )}
                  value={other()}
                  change={value => choose(value)}
                />
              </div>
              <div class={styles.field}>
                {t('knowledgeTopic')} · {label(file())}
                <Choice label={t('knowledgeTopic')} options={options(headings(file()))} value={topic()} change={setTopic} />
              </div>
              <div class={styles.field}>
                {t('sectionLink')} · {label(document())}
                <Choice
                  label={t('sectionLink')}
                  options={{ '': t('wholeDocument'), ...options(headings(document())) }}
                  value={heading()}
                  change={setHeading}
                />
              </div>
            </Show>
            <div class={styles.actions}>
              <Action label={t('cancel')} disabled={busy()} action={() => setTargets(undefined)} />
              <Action
                label={t('connect')}
                primary
                disabled={busy() || !available() || !other() || !topic() || duplicate()}
                action={() => change('add')}
              />
            </div>
          </div>
        </Show>
      </section>
    </Show>
  )
}
