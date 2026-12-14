import { For, Show } from 'solid-js'
import { Action, Choice } from './components/controls'
import type { FieldName, Values } from './draft'
import type { EditorProps, Relation } from './editor'
import { date, t } from './i18n'
import { Sources } from './sources'
import { run } from './ui'
import styles from './editor.module.css'

interface PropertyProps extends Pick<EditorProps, 'draft' | 'links' | 'candidates' | 'openCase' | 'preferences'> {
  values: Values
  dirty: boolean
  unsent: boolean
  sources: string[]
  changeSources: (values: string[]) => void
  relations: Relation[]
  setRelations: (updates: Relation[]) => void
  change: (field: FieldName, value: string) => void
}
export function Properties(props: PropertyProps) {
  const { row } = props.draft
  const linked = (item: { id: string; parent: string }) =>
    props.relations.find(edit => edit.id === item.id)?.linked ?? (!!row && item.parent === row.id)
  const children = () => props.candidates?.filter(linked) ?? props.links?.filter(item => item.kind === 'case') ?? []
  const available = () => props.candidates?.filter(item => !linked(item) && (!item.archived || !!item.parent)) ?? []
  function toggle(id: string) {
    const item = props.candidates?.find(candidate => candidate.id === id)
    if (!item) return
    const next = props.relations.filter(edit => edit.id !== id)
    if (next.length === props.relations.length) next.push({ id, revision: item.revision, linked: !linked(item) })
    props.setRelations(next)
  }
  function kindChange(kind: string) {
    if (kind === props.values.kind) return
    if (props.unsent) throw Error(t('unsent'))
    if (kind === 'epic') {
      if (props.values.criteria !== props.draft.initial.criteria) throw Error(t('pendingCriteria'))
      props.change('parent', '')
    } else if (children().length || props.relations.length) throw Error(t('hasChildren'))
    props.change('kind', kind)
  }
  const epics = props.links?.filter(item => item.kind === 'epic') || []
  const name = (item: Pick<NonNullable<EditorProps['links']>[number], 'id' | 'title' | 'archived'>) =>
    `${item.id} · ${item.title}${item.archived ? ` · ${t('archive')}` : ''}`
  const optionLabel = (item: Parameters<typeof name>[0]) => {
    const text = name(item)
    return text.length > 64 ? `${text.slice(0, 63)}…` : text
  }
  return (
    <>
      {props.links && (
        <div class={styles.status}>
          <h3>{t('caseKind')}</h3>
          <Choice
            label={t('caseKind')}
            value={props.values.kind}
            options={{ case: t('ordinary'), epic: t('epic') }}
            change={kind => void run(() => kindChange(kind))}
          />
        </div>
      )}
      <div class={styles.status}>
        <h3>{t('status')}</h3>
        <Choice
          label={t('status')}
          options={props.preferences.names}
          value={props.values.status}
          change={status => props.change('status', status)}
        />
      </div>
      {props.links && (
        <Show
          when={props.values.kind === 'epic'}
          fallback={
            <Show when={children().length === 0} fallback={<p>{t('hasChildren')}</p>}>
              <div class={styles.status}>
                <h3>{t('parent')}</h3>
                <Choice
                  label={t('parent')}
                  options={{ '': t('noParent'), ...Object.fromEntries(epics.map(item => [item.id, optionLabel(item)])) }}
                  value={props.values.parent}
                  change={value => props.change('parent', value)}
                />
                <Show when={props.values.parent}>
                  <Action label={t('openEpic')} symbol="right" disabled={props.dirty} action={() => props.openCase(props.values.parent)} />
                </Show>
              </div>
            </Show>
          }
        >
          <div class={styles.status}>
            <h3>
              {t('children')} · {children().length}
            </h3>
            <For each={children()} fallback={<small>{t('noChildren')}</small>}>
              {child => (
                <div class={styles.relation}>
                  <Action
                    class={styles.child}
                    label={name(child)}
                    symbol="right"
                    disabled={props.dirty}
                    action={() => props.openCase(child.id)}
                  />
                  {props.candidates && <Action compact label={t('unlinkCase')} symbol="close" action={() => toggle(child.id)} />}
                </div>
              )}
            </For>
            <Show when={!row?.archived && available().length}>
              <Choice
                label={t('linkCase')}
                value=""
                options={{ '': t('linkCase'), ...Object.fromEntries(available().map(item => [item.id, optionLabel(item)])) }}
                change={toggle}
              />
            </Show>
          </div>
        </Show>
      )}
      <Sources initial={props.sources} multiple={!!props.candidates} change={props.changeSources} />
      {row && (
        <div class={styles.dates}>
          {row.createdAt && (
            <small>
              {t('created')} · {date(row.createdAt)}
            </small>
          )}
          {row.updatedAt && (
            <small>
              {t('updated')} · {date(row.updatedAt)}
            </small>
          )}
        </div>
      )}
    </>
  )
}
