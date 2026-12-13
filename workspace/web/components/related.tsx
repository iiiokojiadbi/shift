import { Button } from '@ui-sdk/solid/button'
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { KNOWLEDGE } from '../../../core/src/layout'
import type { KnowledgeLink, LinkTarget } from '../../../core/src/links'
import { t } from '../i18n'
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
const label = (path: string) => (local(path) ? path.slice(KNOWLEDGE.length + 1) : path)
const options = (items: string[]) => Object.fromEntries(items.map(name => [name, label(name)]))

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
      knowledge
        ? row.file === path && (!section || row.topic === section)
        : row.document === path && (!section || !row.section || row.section === section),
    ),
  )
  const available = () => !!choices().length && targets()?.some(item => item.path === path && (!knowledge || item.sections.length))
  const choices = createMemo(() => (targets() ?? []).filter(item => local(item.path) !== knowledge && (knowledge || item.sections.length)))
  const file = () => (knowledge ? path : other())
  const document = () => (knowledge ? other() : path)
  const headings = (target: string) => targets()?.find(item => item.path === target)?.sections ?? []
  function choose(value: string) {
    setOther(value)
    if (knowledge) setHeading('')
    else setTopic(headings(value)[0] || '')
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
        const first = data.targets.find((item: LinkTarget) => local(item.path) !== knowledge && (knowledge || item.sections.length))
        // The signals commit together. Use the returned catalog to seed the form.
        const here = data.targets.find((item: LinkTarget) => item.path === path)
        const selected = here?.sections.includes(section) ? section : ''
        setOther(first?.path ?? '')
        setTopic(knowledge ? selected || here?.sections[0] || '' : first?.sections[0] || '')
        setHeading(knowledge ? '' : selected || '')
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
      <section class={styles.panel} aria-label={t(knowledge ? 'relatedDocs' : 'relatedKnowledge')}>
        <div class={styles.header}>
          <strong>{t(knowledge ? 'relatedDocs' : 'relatedKnowledge')}</strong>
          <Show when={!targets()}>
            <Action label={t('addRelation')} symbol="plus" disabled={busy()} action={() => change('choose')} />
          </Show>
        </div>
        <For each={filtered()}>
          {row => {
            const target = knowledge ? row.document : row.file
            const title = knowledge ? row.section : row.topic
            return (
              <div class={styles.row}>
                <Button disabled={!!row.problem} onClick={() => run(() => open(target, title || undefined))}>
                  <small>{(knowledge ? row.topic : row.section) || t('wholeDocument')}</small>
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
                {t(knowledge ? 'documentLink' : 'knowledge')}
                <Choice
                  label={t(knowledge ? 'documentLink' : 'knowledge')}
                  options={options(choices().map(item => item.path))}
                  value={other()}
                  change={choose}
                />
              </div>
              <div class={styles.field}>
                {t('knowledgeTopic')}
                <Choice label={t('knowledgeTopic')} options={options(headings(file()))} value={topic()} change={setTopic} />
              </div>
              <div class={styles.field}>
                {t('sectionLink')}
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
