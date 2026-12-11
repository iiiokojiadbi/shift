import { readFileSync } from 'node:fs'
import { projectView, workspaceProject } from '../project.mjs'
import { cases } from '../storage/cases.mjs'
import { projectIdentity, projects, registeredProject } from '../storage/catalog.mjs'

export function routes({ catalog, port, origin }) {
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
    try {
      if (!hosts.has(req.headers.host) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`))
        return send(403, { error: 'Forbidden origin' })
      const url = new URL(req.url, origin)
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
      if (req.method === 'GET' && url.pathname === '/api/health') return send(200, { service: 'shift', catalog })
      if (req.method === 'GET' && url.pathname === '/api/projects') return send(200, await projects())
      const match = /^\/api\/project\/([a-f0-9-]+)\/(cases|decisions|map|document|history|contexts)$/.exec(url.pathname)
      const project = match && (await registeredProject(match[1]))
      if (!project) return send(404, { error: 'Unknown project' })
      const current = await workspaceProject(project.root, { exact: true })
      if (!current || projectIdentity(project.root) !== project.id)
        return send(409, { error: 'Project unavailable at its registered path' })
      const section = match[2],
        id = url.searchParams.get('id')
      if (req.method === 'GET') {
        if (section === 'cases' && !id && url.searchParams.get('view') === 'board') {
          const query = url.searchParams.get('q')?.trim().toLowerCase()
          const { tag, rows } = await cases(project.root, 'board', {
            archived: url.searchParams.get('archive') === 'true',
            previous: req.headers['if-none-match'],
            query,
          })
          if (!query) res.setHeader('ETag', tag)
          if (rows === null) {
            res.writeHead(304, { 'Cache-Control': 'no-store' })
            return res.end()
          }
          return send(200, rows)
        }
        const data =
          section === 'cases'
            ? await cases(project.root, id ? 'show' : 'list', { id, archived: url.searchParams.get('archive') === 'true' })
            : await projectView(current, section, id, url.searchParams.get('heading') || undefined)
        return send(200, data)
      }
      if (req.method !== 'POST' || section !== 'cases') return send(405, { error: 'Unsupported method' })
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return send(415, { error: 'Expected application/json' })
      let length = 0
      const chunks = []
      for await (const chunk of req) {
        length += chunk.length
        if (length > 1024 * 1024) return send(413, { error: 'Case exceeds 1 MiB' })
        chunks.push(chunk)
      }
      const { action, input } = JSON.parse(Buffer.concat(chunks).toString())
      if (!['create', 'update', 'comment'].includes(action)) return send(400, { error: 'Unknown operation' })
      return send(200, await cases(project.root, action, input))
    } catch (error) {
      return send(error.message.startsWith('Revision conflict') ? 409 : 400, { error: error.message })
    }
  }
}
