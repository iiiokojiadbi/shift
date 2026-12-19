import { afterAll, onTestFinished, test as browserTest } from 'bun:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { startServer } from '../ready.mjs'

const executablePath = process.env.SHIFT_TEST_BROWSER
export const test = browserTest.skipIf(!executablePath)
const cli = fileURLToPath(new URL('../../cli.mjs', import.meta.url))

let suiteDir
afterAll(async () => {
  if (suiteDir) await rm(suiteDir, { recursive: true, force: true })
})

export async function workspace(launch = {}) {
  if (!suiteDir) {
    const base = join(tmpdir(), 'shift')
    await mkdir(base, { recursive: true })
    suiteDir = await mkdtemp(join(base, 'browser-'))
  }
  const cwd = await mkdtemp(join(suiteDir, 'project-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const env = {
    ...process.env,
    HOME: cwd,
    USERPROFILE: cwd,
    // A child finishing an archive call can write its transpiler cache after the project is gone.
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(suiteDir, 'transpiler'),
    XDG_STATE_HOME: join(cwd, 'private'),
    SHIFT_WORKSPACE_HOME: join(cwd, 'state'),
    SHIFT_WEB_PORT: undefined,
  }
  await mkdir(join(cwd, '.shift'))
  await writeFile(join(cwd, '.shift/board.md'), '# Project')
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--json'], { cwd, env, encoding: 'utf8' }))
  await startServer(cwd, env)
  // A stalled animation frame in a shared browser can block every later test, even in a new context.
  const browser = await chromium.launch({ executablePath, ...launch })
  onTestFinished(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  return { cwd, page, run, url: run('web', '--no-open').url }
}

export async function dragWithGuide(page, grip, target, edge, boundary = target) {
  await grip.hover()
  await page.mouse.down()
  const box = await target.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 })
  const guide = page.locator('.md-drop-line')
  const line = await guide.boundingBox({ timeout: 1000 })
  const end = await boundary.boundingBox()
  assert.ok(line && line.width > 100 && line.height >= 2)
  assert.ok(Math.abs(line.y + line.height / 2 - end.y - (edge === 'after' ? end.height : 0)) < 3)
  await page.mouse.up()
  assert.equal(await guide.count(), 0)
}

// Draft and saved text share the same layout. Seeing the edited line alone
// cannot tell us that the server accepted the revision.
export async function saveRecord(page) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && /\/(document|decisions)$/.test(new URL(r.url()).pathname)),
    page.locator('#content').getByRole('button', { name: 'Сохранить', exact: true }).click(),
  ])
  assert.equal(response.status(), 200)
  await page.locator('article:not([inert]) [name=record]').waitFor()
}

export async function textOrigin(locator) {
  return locator.evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode())
    const { x, y } = range.getClientRects()[0]
    return [x, y]
  })
}
