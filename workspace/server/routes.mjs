import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cases } from '../cases/cases.mjs'
import { ideas } from '../cases/ideas.mjs'
import {
  codeMap,
  discardShift,
  editRecord,
  mapAddress,
  projectView,
  sessionPreview,
  shiftView,
  skillView,
  workspaceProject,
  workspaceSettings,
} from '../project.mjs'
import { backup } from '../storage/backup.mjs'
import { projectIdentity, projects, registeredProject } from '../storage/catalog.mjs'

export function routes({ catalog, port, origin, archive }) {
  const hosts = new Set([new URL(origin).host, new URL(`http://localhost:${port}`).host])
  const files = {
    '/': ['index.html', 'text/html'],
    '/app.js': ['app.js', 'application/javascript'],
    '/style.css': ['style.css', 'text/css'],
  }
  return async (req, res) => {
    function send(status, value) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    function sendList(rows, tag) {
      const body = JSON.stringify(rows)
      // The context store can be replaced with one at the same revision.
      tag ??= '"' + createHash('sha256').update(body).digest('hex') + '"'
      res.setHeader('ETag', tag)
      if (req.headers['if-none-match'] === tag) {
        res.writeHead(304, { 'Cache-Control': 'no-store' })
        return res.end()
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(body)
    }
    try {
      if (!hosts.has(req.headers.host) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`))
        return send(403, { error: 'Forbidden origin' })
      const url = new URL(req.url, origin)
      if (req.method === 'GET' && url.pathname === '/favicon.ico') {
        res.writeHead(204)
        return res.end()
      }
      const asset = Object.hasOwn(files, url.pathname) && files[url.pathname]
      if (asset && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': `${asset[1]}; charset=utf-8`,
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        })
        return res.end(readFileSync(new URL(`../${asset[0]}`, import.meta.url)))
      }
      if (req.method === 'GET' && url.pathname === '/api/health')
        return send(200, { service: 'shift', catalog, storage: 'sqlite-v1', webApi: 1 })
      if (req.method === 'GET' && url.pathname === '/api/projects') return send(200, await projects())
      if (req.method === 'GET' && url.pathname === '/api/settings') return send(200, workspaceSettings())
      const match =
        /^\/api\/project\/([a-f0-9-]+)\/(skills|settings|cases|ideas|builtins|decisions|map|records|instructions|document|code|history|contexts|sizes|backup)$/.exec(
          url.pathname,
        )
      const project = match && (await registeredProject(match[1]))
      if (!project) return send(404, { error: 'Unknown project' })
      // Drop queued reads when the tab goes away. Let submitted edits finish.
      if (res.destroyed) return
      const read = req.method === 'GET' ? new AbortController() : null
      if (read) res.once('close', () => read.abort())
      const current = await workspaceProject(project.root, {
        exact: true,
        archive: (root, request) => archive.call(project.id, root, request, read?.signal),
      })
      if (!current || projectIdentity(project.root) !== project.id)
        return send(409, { error: 'Project unavailable at its registered path' })
      const section = match[2],
        id = url.searchParams.get('id')
      const editable = section === 'document' || section === 'decisions'
      const address = section === 'document' && url.searchParams.get('address')
      if (url.searchParams.has('topic') || url.searchParams.has('link')) return send(400, { error: 'Unknown document selector' })
      const selection = address ? { address } : undefined
      async function documentView(change) {
        const saved = await editRecord(current, section, id, change, true, change ? undefined : selection)
        if (section === 'document' && id && !saved.sourceFile) {
          const points = await codeMap(current, [id], undefined, saved.text).catch(() => [])
          if (points.length) saved.code = points
        }
        return saved
      }
      if (req.method === 'GET') {
        if (section === 'skills') {
          if ([...url.searchParams.keys()].some(key => key !== 'id' && key !== 'revision'))
            return send(400, { error: 'Unknown skill selector.' })
          try {
            const result = await skillView(current, id ?? undefined, url.searchParams.get('revision') ?? undefined)
            if (!result) return send(404, { error: 'Skill annotation unavailable.' })
            return send(200, result)
          } catch {
            return send(503, { error: 'Skill annotations unavailable.' })
          }
        }
        if (section === 'backup') {
          const dir = join(project.root, '.shift')
          try {
            if (id) return send(200, backup.diff(dir, id))
            const { state, count, overflow, gap, remote, savedAt, pushedAt, commit, pushed } = await backup.report(dir)
            const summary = { state, count, overflow, gap: !!gap, remote, savedAt, pushedAt, outgoing: !!remote && commit !== pushed }
            if (!['configuration', 'off'].includes(state)) {
              try {
                summary.history = backup.history(dir)
              } catch {
                summary.state = 'local-error'
              }
            }
            return send(200, summary)
          } catch {
            return send(400, { error: 'Backup unavailable' })
          }
        }
        const view = url.searchParams.get('view')
        if (selection && view !== 'edit')
          return send(200, (await mapAddress(current, id, selection, view === 'worker' ? 'worker' : 'main')).text)
        if (section === 'document' && view === 'worker')
          return send(200, await projectView(current, section, id, url.searchParams.get('heading') || undefined, 'worker'))
        if ((section === 'map' || section === 'decisions') && (view === 'main' || view === 'worker'))
          return send(200, await sessionPreview(current, section, view))
        if (section === 'map' && url.searchParams.get('view') === 'index') return send(200, await projectView(current, 'navigation'))
        if (editable && url.searchParams.get('view') === 'edit') return send(200, await documentView())
        if (section === 'cases' && url.searchParams.get('view') === 'prefix') return send(200, await cases(project.root, 'prefix'))
        if (section === 'ideas') return send(200, await ideas(project.root, 'list'))
        if (section === 'cases' && url.searchParams.get('view') === 'editor') return send(200, await cases(project.root, 'editor', { id }))
        if (section === 'cases' && !id && url.searchParams.get('view') === 'board') {
          const { tag, rows } = await cases(project.root, 'board', {
            archived: url.searchParams.get('archive') === 'true',
            previous: req.headers['if-none-match'],
          })
          return sendList(rows, tag)
        }
        if (section === 'history' && id) {
          const data = await shiftView(current, id, url.searchParams.get('view') === 'letter')
          const text = data.letter ?? data.start?.continuation ?? ''
          const ids = [...new Set(text.match(/\b[A-Z][A-Z0-9]{0,11}-[1-9]\d*\b/g) || [])]
          data.caseIds = ids.length ? await cases(project.root, 'references', { ids }).catch(() => []) : []
          return send(200, data)
        }
        const data =
          section === 'cases'
            ? await cases(project.root, id ? 'show' : 'list', { id, archived: url.searchParams.get('archive') === 'true' })
            : await projectView(current, section, id, url.searchParams.get('heading') || undefined)
        if (section === 'contexts' && !id) return sendList(data)
        return send(200, data)
      }
      if (url.searchParams.get('view') === 'worker') return send(405, { error: 'Read-only preview' })
      if (req.method !== 'POST' || (!editable && !['cases', 'ideas'].includes(section) && !(section === 'history' && id)))
        return send(405, { error: 'Unsupported method' })
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return send(415, { error: 'Expected application/json' })
      let length = 0
      const chunks = []
      for await (const chunk of req) {
        length += chunk.length
        if (length > 1024 * 1024) return send(413, { error: 'Request exceeds 1 MiB' })
        chunks.push(chunk)
      }
      const { action, input } = JSON.parse(Buffer.concat(chunks).toString())
      if (section === 'history') {
        if (action !== 'discard') return send(405, { error: 'Unsupported method' })
        return send(200, await discardShift(current, id, input?.revision))
      }
      if (editable) {
        if (action !== 'replace' || !input || url.searchParams.has('heading')) return send(400, { error: 'Invalid document operation' })
        return send(200, await documentView(input))
      }
      if (section === 'ideas') {
        if (!['create', 'update', 'delete', 'save'].includes(action)) return send(400, { error: 'Unknown operation' })
        return send(200, await ideas(project.root, action, input))
      }
      if (!['create', 'update', 'comment', 'editComment', 'deleteComment', 'prefix'].includes(action))
        return send(400, { error: 'Unknown operation' })
      return send(200, await cases(project.root, action, input))
    } catch (error) {
      if (res.destroyed) return
      if (/unknown shift|no saved shifts/i.test(error.message)) return send(400, { error: 'Unknown shift' })
      return send(error.message.startsWith('Revision conflict') ? 409 : 400, { error: error.message })
    }
  }
}
