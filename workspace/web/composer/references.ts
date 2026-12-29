import type { Editor } from '@tiptap/core'
import { shiftLabel } from '../../../core/src/layout'
import { t } from '../i18n'
import { recordLabel } from '../record-labels'
import { mapLinks } from '../records'
import { api } from '../ui'
import type { Option, popup } from './popup'

const kinds = ['ordinary', 'epic', 'documentLink', 'sectionLink', 'shiftRef', 'idea'] as const
type Kind = (typeof kinds)[number]
interface Target {
  label: string
  text: string
  href: string
}
async function targets(kind: Kind): Promise<Target[]> {
  const project = new URLSearchParams(location.search).get('project')
  const get = (suffix: string) => api(`project/${project}/${suffix}`)
  if (kind === 'ordinary' || kind === 'epic') {
    const rows: { id: string; title: string; kind: string }[] = await get('cases?view=board')
    return rows
      .filter(row => (kind === 'ordinary' ? row.kind !== 'epic' : row.kind === 'epic'))
      .map(({ id, title }) => ({ label: `${id} · ${title}`, text: id, href: `#case/${id}` }))
  }
  if (kind === 'idea') {
    const rows: { id: number; text: string }[] = await get('ideas')
    return rows.map(({ id, text }) => ({ label: text, text: text.trim().split('\n')[0]?.slice(0, 80) || String(id), href: `#idea/${id}` }))
  }
  if (kind === 'shiftRef') {
    const rows: { id: string; about: string }[] = await get('history')
    return rows.map(({ id, about }) => {
      const text = shiftLabel(id)
      return { label: `${text} · ${about}`, text, href: `#shift/${id}` }
    })
  }
  const index = await get('map?view=index')
  const entries = mapLinks(index.map, index.labels)
  return entries.flatMap(({ path, section }) => {
    if (!path || !!section !== (kind === 'sectionLink')) return []
    const href = `#doc/${encodeURIComponent(path)}${section ? `/${encodeURIComponent(section)}` : ''}`
    const name = recordLabel(path)
    return [{ href, label: section ? `${section} · ${name}` : name, text: section || name }]
  })
}
export function referenceOptions(
  editor: Editor,
  menu: ReturnType<typeof popup>,
  index: number,
  range?: { from: number; to: number },
): Option[] {
  return kinds.map((kind, i) => ({
    label: t(kind),
    glyph: '↗',
    command: ['case', 'epic', 'doc', 'section', 'shift', 'idea'][i],
    async run() {
      const { doc } = editor.state
      const at = editor.view.coordsAtPos(range?.from ?? doc.resolve(0).posAtIndex(index))
      menu.show(at, [], 'menu', '', t('loadingLinks'))
      const current = menu.panel.firstChild
      const valid = () => !editor.isDestroyed && editor.state.doc === doc && menu.visible() && menu.panel.firstChild === current
      try {
        const entries = await targets(kind)
        if (!valid()) return
        menu.show(
          at,
          entries.map(({ text, label, href }) => ({
            label,
            run() {
              if (editor.state.doc !== doc) return
              editor.view.focus()
              const schema = editor.schema
              const link = schema.text(text, [schema.mark('link', { href })])
              if (range) editor.chain().insertContentAt(range, link).run()
              else {
                const node = doc.child(index)
                const pos = doc.resolve(0).posAtIndex(index)
                const empty = node.type.name === 'paragraph' && !node.content.size
                editor.commands.insertContentAt(empty ? pos + 1 : pos + node.nodeSize, empty ? link : schema.node('paragraph', null, link))
              }
            },
          })),
          'search',
        )
      } catch {
        if (valid()) menu.show(at, [], 'menu', '', t('failedLinks'))
      }
    },
  }))
}
