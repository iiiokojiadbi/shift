import { render } from '@solidjs/web'
import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { diffArrays } from 'diff'
import { createSignal, onSettled, Show } from 'solid-js'
import { exactHeadingRange } from '../../../core/src/documents/read'
import { sectionRange, type ShadowHints, shadowMode } from '../../../core/src/markdown'
import { budgetLevel, type DecisionBudget } from '../../../core/src/records/decision-budget'
import type { MechanismStatus } from '../../../core/src/records/mechanisms'
import { decisionPage, type Duration, groupCosts, permanentRecipients, type Recipient, saveDecisionPage } from '../../decisions'
import { slug } from '../../heading-slug'
import { knowledgeTopicRange, marginNotes } from '../../navigation'
import { checkDecisionBlocks, decisionError } from '../composer/decisions'
import { Visual } from '../composer/visual'
import { date, t } from '../i18n'
import { fragment } from '../markdown'
import { api, icon, run } from '../ui'
import { Annotations, type Canvas, type Notes } from './annotations'
import { CodeLinks, type CodePoint } from './code'
import { Action, Confirmation } from './controls'
import { Related, type RelatedView } from './related'
import styles from './reader.module.css'

interface Reader {
  text: string
  navigation?: HTMLElement
  mechanism?: MechanismStatus
  code?: CodePoint[]
  codeEndpoint?: string
  presentation?: string | HTMLElement
  related?: RelatedView
  mapTargets?: { label: string; open: () => Promise<void> }[]
  follow?: (href: string) => Promise<void>
  edit?: {
    path: string
    decisions?: Duration
    budget?: DecisionBudget
    sourceFile?: boolean
    addressHeading?: string
    range?: ReturnType<typeof sectionRange>
    topic?: string
    shadow?: boolean
    hints?: ShadowHints
    guard: (check: () => boolean) => void
    revision: string
  }
  path?: string
  section?: string
  anchor?: string
  openDocument?: (path: string, anchor: string) => Promise<void>
  caseIds?: string[]
  openCase?: (id: string) => Promise<void>
}

export function article(props: Reader, kind?: 'instructions') {
  const node = document.createElement('article')
  node.className = styles.article || ''
  if (props.presentation instanceof HTMLElement) node.append(props.presentation)
  else node.append(fragment(props.presentation ?? props.text, props.caseIds ?? !!props.openCase, kind))
  // Let arguments and path segments wrap before breaking a word. A soft
  // break adds no character to the command when it is copied.
  for (const code of node.querySelectorAll('code:not(pre code)')) {
    if (code.childElementCount) continue
    const parts = code.textContent.split(/(?<=[(,=/])(?=\S)/)
    if (parts.length < 2) continue
    code.replaceChildren(parts[0]!)
    for (const part of parts.slice(1)) code.append(document.createElement('wbr'), part)
  }
  navigation(node, props)
  return node
}

function navigation(node: HTMLElement, props: Reader, editor?: Editor, initial = true) {
  const focus = new PluginKey<DecorationSet>('heading')
  if (editor)
    editor.registerPlugin(
      new Plugin({
        key: focus,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, current) => tr.getMeta(focus) ?? current.map(tr.mapping, tr.doc),
        },
        props: { decorations: state => focus.getState(state) },
      }),
    )
  function highlight(anchor: string) {
    const headings = new Map<string, Element>()
    for (const heading of node.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      const base = slug(heading.textContent || '')
      let key = base
      for (let index = 1; headings.has(key); index++) key = `${base}-${index}`
      headings.set(key, heading)
    }
    const target = node.querySelector(`[id="${CSS.escape(anchor)}"]`) ?? headings.get(slug(anchor))
    if (!target) return false
    if (editor) {
      const { doc, tr } = editor.state
      let parent = target
      while (parent.parentElement && parent.parentElement !== node) parent = parent.parentElement
      const pos = editor.view.posAtDOM(node, Array.prototype.indexOf.call(node.childNodes, parent))
      const block = doc.nodeAt(pos)
      if (block) {
        const mark = Decoration.node(pos, pos + block.nodeSize, { 'data-focus': '' })
        editor.view.dispatch(tr.setMeta(focus, DecorationSet.create(doc, [mark])))
      }
    } else {
      node.querySelector('[data-focus]')?.removeAttribute('data-focus')
      target.setAttribute('data-focus', '')
    }
    target.scrollIntoView({ block: 'center' })
    return true
  }
  if (initial && props.anchor)
    requestAnimationFrame(() => {
      if (node.isConnected) highlight(props.anchor || '')
    })
  if (props.mapTargets) {
    for (const link of node.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const target = props.mapTargets[Number(/^#mapped-(\d+)$/.exec(link.getAttribute('href') || '')?.[1])]
      if (!target) continue
      const button = document.createElement('button')
      button.textContent = target.label
      button.onclick = () => run(target.open)
      link.replaceWith(button)
    }
  }
  node.addEventListener('click', e => {
    const href = (e.target as Element).closest('a')?.getAttribute('href')
    if (!href || /^https?:\/\//i.test(href)) return
    e.preventDefault()
    if (!href.startsWith('#') && (!props.openDocument || !/^[^:?#\\]+\.(?:mdx?|txt)(?:#.*)?$/i.test(href) || href.startsWith('/'))) return
    const url = new URL(href, new URL(props.path || '', 'https://workspace.invalid/'))
    const id = url.hash.slice(1)
    void run(async () => {
      if (props.follow && /^#(case|idea|shift|doc)\//.test(href)) return props.follow(href)
      if (href.startsWith('#')) {
        const caseId = id.replace(/^case\//, '')
        if (props.openCase && (props.caseIds?.includes(caseId) ?? /^CASE-[1-9]\d*$/.test(caseId))) await props.openCase(caseId)
        else {
          const anchor = decodeURIComponent(id)
          if (!highlight(anchor) && props.section && props.path) await props.openDocument?.(props.path, anchor)
        }
      } else await props.openDocument?.(decodeURIComponent(url.pathname.slice(1)), decodeURIComponent(id))
    })
  })
}

// A textarea exposes LF even when the source mixes CRLF and LF.
const fieldText = (text: string) => text.replace(/\r\n?/g, '\n')
function sourceText(base: string, value: string, original: string) {
  const endings = base.match(/\r\n?|\n/g) ?? []
  const fallback = endings[0] ?? original.match(/\r\n?|\n/)?.[0] ?? '\n'
  if (endings.every(end => end === fallback)) return value.replaceAll('\n', fallback)
  const lines = value.split('\n')
  if (lines.length === endings.length + 1) {
    let index = 0
    return value.replace(/\n/g, () => endings[index++]!)
  }
  const changes = diffArrays(fieldText(base).split('\n'), lines, { maxEditLength: 2048 })
  if (!changes) throw Error(t('mixedEndings'))
  let at = 0
  const next: string[] = []
  for (const change of changes) {
    if (change.removed) at += change.count
    else for (const _ of change.value) next.push(change.added ? fallback : (endings[at++] ?? fallback))
  }
  let i = 0
  return value.replace(/\n/g, () => next[i++]!)
}

// A section is a view onto the full revision. Keep both sides, including the
// original newlines, when the edited section is put back.
function excerpt(source: string, { first, after }: ReturnType<typeof sectionRange>) {
  const lines = source.split('\n')
  const start = lines.slice(0, first).join('\n').length + (first ? 1 : 0)
  const text = lines.slice(first, after).join('\n').trimEnd()
  return {
    text,
    first,
    after: after ?? lines.length,
    replace: (value: string) => source.slice(0, start) + value + source.slice(start + text.length),
  }
}

function checkLabel(check: MechanismStatus) {
  if (check.state === 'unknown') return t('mechanismUnknown')
  if (check.state === 'unverified') return t('mechanismUnverified')
  return [
    check.state === 'match' && t('mechanismMatch'),
    check.changed?.length ? t('mechanismChanged', { paths: check.changed.join(', ') }) : '',
    check.unavailable?.length ? t('mechanismMissing', { paths: check.unavailable.join(', ') }) : '',
    check.at && date(check.at),
    check.branch,
    check.commit?.slice(0, 8),
    check.dirty && t('mechanismDirty'),
  ]
    .filter(Boolean)
    .join(' · ')
}

function TextView(props: Reader) {
  const edit = props.edit
  const related = props.related
  if (!edit && props.path && !props.path.endsWith('.md'))
    return (
      <article class={styles.article}>
        <pre>{props.text}</pre>
      </article>
    )
  if (!edit)
    return related ? (
      <>
        {article(props)}
        <Related view={related} ready={() => true} />
      </>
    ) : (
      article(props)
    )
  const decisions = edit.decisions
  const mode = !!(edit.shadow || edit.sourceFile) && shadowMode(props.path ?? '')
  const sourceEditor = mode === 'txt' || mode === 'mdx'
  let decisionEditor: Editor | undefined
  let original = props.text
  let revision: string | undefined = edit.revision
  function currentSection(hints?: ShadowHints) {
    if (!props.section) return
    try {
      const range = edit?.topic
        ? knowledgeTopicRange(original, edit.topic)
        : edit?.addressHeading && props.path
          ? exactHeadingRange(original, props.path, edit.addressHeading)
          : sectionRange(original, props.section, mode, hints)
      return excerpt(original, range)
    } catch {
      // The map can lag a renamed or duplicated heading. Keep the full file usable.
      return undefined
    }
  }
  let part = edit.range ? excerpt(original, edit.range) : currentSection(edit.hints)
  const initial = decisions ? decisionPage(original, decisions) : (part?.text ?? original)
  if (initial === null)
    return (
      <>
        <p role="alert">{t('decisionLegacy')}</p>
        {decisions === 'permanent' && article(props)}
      </>
    )
  const [points, setPoints] = createSignal(props.code)
  const [base, setBase] = createSignal(initial)
  const display = (text: string) => (sourceEditor ? fieldText(text) : text)
  const [value, setValue] = createSignal(display(initial))
  const [generation, reset] = createSignal(1)
  const [canvas, setCanvas] = createSignal<Canvas>()
  let field: HTMLTextAreaElement | undefined
  function savedNotes(current: ShadowHints | undefined, text: string): Notes | undefined {
    if (!current) return
    const rows = marginNotes(original, mode, current, part)
    const fileReview = !part && !!current.reviews?.some(item => !item.title)
    const description = part ? '' : current.description
    const count = rows.length + Number(!!description || fileReview)
    if (!count) return
    // The archive counts LF. A lone CR changes to LF in a textarea but
    // keeps its width, so only CRLF shifts the selection offsets.
    const indexed = sourceEditor ? text.replaceAll('\r\n', '\n') : text
    return { rows, first: part?.first ?? 0, after: part?.after, text: indexed, description, fileReview, count, sourceEditor }
  }
  const [notes, setNotes] = createSignal(savedNotes(edit.hints, initial))
  const [panel, setPanel] = createSignal({ narrow: true, visible: false })
  let notesToggle!: HTMLButtonElement
  let frame!: HTMLDivElement
  let spread!: HTMLDivElement
  function updatePanel(action?: boolean | 'toggle') {
    // Input can precede the resize notification. Measure the 16px gap and
    // 224px list together before applying an action to the new layout.
    const narrow = spread.clientWidth - frame.clientWidth < 240
    const current = panel()
    const open = narrow === current.narrow ? current.visible : !narrow
    const visible = action === 'toggle' ? !open : (action ?? open)
    if (narrow !== current.narrow || visible !== current.visible) setPanel({ narrow, visible })
  }
  onSettled(() => {
    if (!edit.shadow) return
    const observer = new ResizeObserver(() => updatePanel())
    observer.observe(frame)
    observer.observe(spread)
    return () => observer.disconnect()
  })
  const [check, setCheck] = createSignal(props.mechanism)
  const [busy, setBusy] = createSignal(false)
  const [problem, setProblem] = createSignal('')
  const [discard, setDiscard] = createSignal(false)
  const readRecipients = () => (decisions === 'permanent' ? permanentRecipients(original) : undefined)
  const [originalRecipients, setOriginalRecipients] = createSignal(readRecipients())
  const [budget, setBudget] = createSignal(edit.budget)
  const [audience, setAudience] = createSignal<(Recipient | null)[] | undefined>(originalRecipients()?.flat())
  const dirty = () => display(base()) !== value() || audience()?.join() !== originalRecipients()?.flat().join()
  const paused = () => dirty() || (!!notes() && !sourceEditor && !canvas())
  function ready() {
    if (busy()) return false
    if (dirty()) throw Error(t('saveBeforeLink'))
    return true
  }
  edit.guard(ready)
  onSettled(() => {
    function leave(event: BeforeUnloadEvent) {
      if (!dirty()) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  })
  async function save() {
    if (!edit || busy() || !dirty()) return
    if (decisionEditor) {
      const message = checkDecisionBlocks(decisionEditor)
      if (message) {
        setProblem(message)
        return
      }
    }
    setBusy(true)
    let text = value()
    try {
      if (sourceEditor) text = sourceText(base(), text, original)
      if (decisions) {
        const order = decisionEditor?.state.doc.content.content
          .filter(node => node.type.name === 'heading' && node.attrs.level === 2)
          .map(node => node.attrs.originalGroup)
        text = saveDecisionPage(original, decisions, text, audience(), order)
      }
      const selectedEdit = part && (edit.addressHeading || edit.topic || edit.range) ? text : undefined
      if (part) text = part.replace(text)
      if (sourceEditor && original.startsWith('\uFEFF') && !text.startsWith('\uFEFF')) text = '\uFEFF' + text
      // Older workspace servers return only the saved text. Check it again
      // before using a fresh revision for the next write.
      if (!revision) {
        const current = await api(`${edit.path}${edit.path.includes('?') ? '&' : '?'}view=edit`)
        if (current.text !== original || !current.revision) throw Error(t('documentConflict'))
        revision = current.revision
      }
      const result = await api(edit.path, { action: 'replace', input: { text, revision } })
      setBudget(result.budget)
      setCheck(result.mechanism)
      setPoints(result.code)
      revision = result.revision
      original = result.text
      if (part) {
        // When the server saved the exact submitted text, keep editing
        // those bytes, not a namesake heading that inherited the old path.
        if (selectedEdit !== undefined && result.text === text)
          part = { ...part, text: selectedEdit, after: part.after + selectedEdit.split('\n').length - part.text.split('\n').length }
        else part = currentSection(result.hints)
      }
      const saved = decisions ? decisionPage(original, decisions) : (part?.text ?? original)
      const next = saved ?? value()
      setBase(next)
      restore(next)
      setNotes(savedNotes(result.hints, next))
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Revision conflict')) throw Error(t('documentConflict'))
      if (edit.decisions && error instanceof Error) {
        const message = decisionError(error, text)
        if (message !== error.message) {
          setProblem(message)
          return
        }
      }
      throw error
    } finally {
      setBusy(false)
    }
  }
  function restore(text: string) {
    const current = readRecipients()
    setOriginalRecipients(current)
    setAudience(current?.flat())
    setDiscard(false)
    setValue(display(text))
    setProblem('')
    setCanvas(undefined)
    reset(n => n + 1)
  }
  function shortcut(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      void run(save)
    }
  }
  return (
    <div
      ref={el => {
        frame = el
      }}
      class={styles.reader}
      data-decision-editor={decisions}
      data-annotated={!!notes() || undefined}
      data-narrow={panel().narrow || undefined}
      data-show-notes={(!!notes() && panel().visible) || undefined}
    >
      <div class={styles.mode}>
        {props.navigation && (
          <div class={styles.location}>
            {props.navigation}
            <Show keyed when={check()}>
              {status => {
                const label = () => (dirty() ? t('mechanismUnverified') : checkLabel(status))
                return (
                  <small class={styles.proof} title={label()}>
                    {label()}
                  </small>
                )
              }}
            </Show>
          </div>
        )}
        <Show keyed when={decisions && budget()}>
          {totals => (
            <div class={styles.budget} data-decision-budget="">
              <span>
                {t(dirty() ? 'decisionSavedTokens' : 'decisionTokens')} {totals.estimated ? '≈' : ''}
              </span>
              <span data-level={budgetLevel(totals.main)}>
                main <strong>{totals.main}</strong>
              </span>
              <span data-level={budgetLevel(totals.worker)}>
                worker <strong>{totals.worker}</strong>
              </span>
              <Show when={budgetLevel(Math.max(totals.main, totals.worker))}>
                {level => <small>{t(level() === 2 ? 'decisionHigh' : 'decisionReview')}</small>}
              </Show>
            </div>
          )}
        </Show>
        <Show when={problem()}>
          <span role="alert">{problem()}</span>
        </Show>
        <div class={styles.actions}>
          <Show keyed when={notes()}>
            {current => (
              <button
                ref={el => {
                  notesToggle = el
                }}
                class={styles.toggle}
                type="button"
                aria-expanded={panel().visible ? 'true' : 'false'}
                onClick={() => updatePanel('toggle')}
              >
                {icon('layers')} <span class="control-label">{t('notes')}</span> <small>{current.count}</small>
                {current.fileReview || current.rows.some(row => row.review) ? icon('alert') : null}
              </button>
            )}
          </Show>
          <Action label={t('cancel')} disabled={busy() || !paused()} action={() => setDiscard(true)} />
          <Action label={t('save')} primary disabled={busy() || !dirty()} action={save} />
        </div>
      </div>
      <div
        class={styles.spread}
        ref={el => {
          spread = el
        }}
      >
        <Show keyed when={notes()}>
          {current => (
            <Annotations
              notes={current}
              opener={() => notesToggle}
              canvas={canvas()}
              field={() => field}
              dirty={paused()}
              narrow={panel().narrow}
              visible={panel().visible}
              toggle={updatePanel}
            />
          )}
        </Show>
        <div class={styles.paper}>
          <article class={styles.draft} inert={busy()}>
            <Show keyed when={generation()}>
              {_key =>
                sourceEditor ? (
                  <textarea
                    ref={el => {
                      field = el
                    }}
                    class={styles.source}
                    aria-label={t('document')}
                    spellcheck={false}
                    value={base()}
                    onInput={event => {
                      setProblem('')
                      setValue(event.currentTarget.value)
                    }}
                    onKeyDown={shortcut}
                  />
                ) : (
                  <Visual
                    name="record"
                    decisions={decisions}
                    groupCosts={decisions ? groupCosts(original, decisions, budget()) : undefined}
                    initialRecipients={originalRecipients()}
                    recipientsChanged={setAudience}
                    ready={(editor, blocks) => {
                      if (edit.shadow) {
                        // Only the source blocks carry offsets. The editor can
                        // add a final empty paragraph that has no source span.
                        const initial = editor.state.doc.content.content.slice(0, blocks.length)
                        const saved = { editor, blocks }
                        setCanvas(saved)
                        editor.on('update', () => {
                          const now = editor.state.doc
                          const same = now.childCount >= initial.length && initial.every((node, i) => node.eq(now.child(i)))
                          setCanvas(same ? saved : undefined)
                        })
                      }
                      if (decisions) decisionEditor = editor
                      navigation(editor.view.dom, props, editor, generation() === 1)
                    }}
                    label={t('document')}
                    value={base()}
                    change={text => {
                      setProblem('')
                      setValue(display(text))
                    }}
                    onKeyDown={shortcut}
                  />
                )
              }
            </Show>
          </article>
          <Show keyed when={points()}>
            {rows => (
              <CodeLinks
                rows={rows.filter(
                  row =>
                    !part ||
                    !row.section ||
                    (row.first !== undefined && row.first >= part.first && row.after !== undefined && row.after <= part.after),
                )}
                endpoint={props.codeEndpoint!}
                paused={paused()}
              />
            )}
          </Show>
          {related && (
            <Show keyed when={generation()}>
              {_key => <Related view={part ? related : { ...related, section: undefined }} ready={ready} />}
            </Show>
          )}
        </div>
      </div>
      <Show when={discard()}>
        <Confirmation
          title={t('discardTitle')}
          message={t('discardRecord')}
          cancelLabel={t('stay')}
          acceptLabel={t('discard')}
          cancel={() => setDiscard(false)}
          accept={() => restore(base())}
        />
      </Show>
    </div>
  )
}

export function reader(content: HTMLElement, props: Reader) {
  const root = document.createElement('div')
  content.append(root)
  return render(() => <TextView {...props} />, root)
}
