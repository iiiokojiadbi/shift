import { afterAll, beforeAll, expect, onTestFinished, test } from 'bun:test'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { MAP_END, MAP_START } from '../../../core/src/documents/map-format'
import { BOARD, LETTER } from '../../../core/test/data'
import { describeFixture, writeFixture } from '../../../core/test/project-fixture'
import { historyRuntime } from '../../npm/test/native-history'
import { cleanup, isolateClients, scratch } from '../../npm/test/scratch'
import { deferred, fields, type Packet, Requests, textInput } from '../protocol'
import { ownedServer } from './owned-server'

beforeAll(isolateClients)

// The host runner owns these homes. Keep fixture projects outside the checkout
// so that the client cannot discover instructions in its parent directories.
function profile(prefix: string) {
  const base = process.env.SHIFT_TEST_PROFILE_ROOT
  return base ? mkdtemp(join(base, 'p')) : scratch(prefix)
}

let archive: Awaited<ReturnType<typeof historyRuntime>>
beforeAll(async () => {
  archive = await historyRuntime()
}, 60000)
afterAll(cleanup)
for (const mode of ['continue', 'continue with owner', 'wait', 'wait twice', 'wait with owner', 'wait with display command'])
  test.skipIf(!Bun.which('codex'))(
    `installed marketplace plugin returns the map and letter on ${mode}`,
    async () => {
      const resume = mode.startsWith('continue')
      const twice = mode === 'wait twice'
      const racing = mode.endsWith('with owner')
      const display = mode === 'wait with display command'
      const ownerText = 'Owner reply at the end of the shift.'
      const png =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFUlEQVR4nGNgYPhPIhrVMKph2GoAAJLb/wFh5Z4RAAAAAElFTkSuQmCC'
      const home = await profile('plugin-profile')
      const root = await scratch('plugin-project')
      const records = join(root, '.shift')
      const socket = join(home, 'app-server-control', 'app-server-control.sock')
      await Promise.all([mkdir(records), mkdir(join(root, 'docs')), mkdir(join(home, 'app-server-control'))])
      const requests: string[] = []
      const firstResume = deferred<void>()
      const end = deferred<void>()
      let threadId: unknown
      let hintSeen = false
      const mock = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          if (request.method !== 'POST') return Response.json({ data: [] })
          const body = await request.json()
          const step = requests.push(JSON.stringify(body.input))
          if (step === 4) firstResume.resolve()
          const id = `response${step}`
          // Tool hooks can see the preceding usage sample. Keep taking readings through
          // one tool after the reminder, then check the actual retained model input.
          const hasHint = requests[step - 1]?.includes('Shift hint: ') === true
          const restored = twice ? 7 : 4
          const shiftCall = step === 1 || (twice && step === 4)
          if (twice && step === 4) {
            await writeFixture(
              join(records, 'letter'),
              LETTER.replace('fixing tests', 'Second opening. Both restores ran.').replace('HOLD-THIS', 'Second hold detail'),
              { session: String(threadId) },
            )
            await writeFixture(join(records, 'board'), BOARD.replace('the mod', 'the second fixture'))
          }
          const finished = racing ? step >= 5 : step >= restored && (twice || hintSeen || step >= 16)
          hintSeen ||= hasHint
          const item =
            shiftCall || (step >= restored && !finished)
              ? {
                  type: 'function_call',
                  call_id: `fixture-call-${step}`,
                  namespace: 'mcp__shift',
                  name: shiftCall ? 'shift' : 'shift_status',
                  arguments: JSON.stringify(shiftCall ? { after: resume ? 'continue' : 'wait', review: 'updated' } : {}),
                }
              : {
                  type: 'message',
                  role: 'assistant',
                  id,
                  content: [{ type: 'output_text', text: step === 3 ? 'The shift kept the fixture.' : 'Done.' }],
                }
          if (finished) end.resolve()
          const tokens = step >= 5 ? 210400 : 200
          const events = [
            { type: 'response.created', response: { id } },
            { type: 'response.output_item.done', item },
            { type: 'response.completed', response: { id, usage: { input_tokens: tokens, output_tokens: 1, total_tokens: tokens + 1 } } },
          ]
          return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
            headers: { 'content-type': 'text/event-stream' },
          })
        },
      })
      onTestFinished(() => mock.stop(true))
      const env = { ...process.env, CODEX_HOME: home, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }
      await Promise.all([
        writeFixture(join(records, 'board'), BOARD),
        writeFixture(join(records, 'decisions'), 'none'),
        writeFixture(join(records, 'settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n'),
        writeFixture(join(root, 'docs', 'work.md'), '---\ndescription: Map fixture.\n---\n# Work\n\n## Hidden heading\n'),
        writeFixture(
          join(home, 'config.toml'),
          `model = "fixture"
model_provider = "fixture"
model_context_window = 272000
[features]
untrusted_as_tool_output = true
[model_providers.fixture]
name = "fixture"
base_url = "${mock.url}v1"
wire_api = "responses"
[projects.${JSON.stringify(root)}]
trust_level = "trusted"
`,
        ),
      ])
      await describeFixture(root, 'docs/work.md', 'Acceptance marker')
      if (mode === 'wait') await writeFixture(join(records, 'beads'), 'offline')
      const oldIndex = join(records, 'TASKS.md')
      if (mode === 'wait') await writeFixture(oldIndex, 'Unrelated leftover index.')
      const install = (args: string[]) => execFileSync('codex', args, { env, cwd: root, stdio: 'pipe' })
      install(['plugin', 'marketplace', 'add', archive.marketplace])
      install(['plugin', 'add', 'shift@shift'])
      const stop = ownedServer(['codex', 'app-server', '--listen', `unix://${socket}`], root, env)
      let ws: WebSocket | undefined
      onTestFinished(stop)
      try {
        for (let attempt = 0; attempt < 50 && !ws; attempt++) {
          ws = await new Promise<WebSocket | undefined>(done => {
            const found = new WebSocket(`ws+unix://${socket}:/rpc`)
            found.onopen = () => done(found)
            found.onerror = () => done(undefined)
          })
          if (!ws) await Bun.sleep(50)
        }
        if (!ws) throw new Error('The stock server did not start.')
        const rpc = new Requests(packet => ws?.send(JSON.stringify(packet)))
        const notices: string[] = []
        const completed = new Map<string, ReturnType<typeof deferred<void>>>()
        function turnDone(id: string) {
          if (!completed.has(id)) completed.set(id, deferred<void>())
          return completed.get(id)!
        }
        let compactTurn: unknown
        ws.onmessage = e => {
          const packet: Packet = JSON.parse(String(e.data))
          if (rpc.take(packet)) return
          if (racing && packet.method === 'item/completed' && fields(packet.params?.item).type === 'contextCompaction')
            compactTurn = packet.params?.turnId
          if (packet.method === 'turn/completed') {
            turnDone(String(fields(packet.params?.turn).id)).resolve()
            if (compactTurn && fields(packet.params?.turn).id === compactTurn) {
              compactTurn = undefined
              const input = [textInput(ownerText), { type: 'image', url: png }]
              void rpc.call('turn/start', { threadId, input }).catch(end.reject)
            }
          }
          if (packet.id !== undefined && packet.method === 'mcpServer/elicitation/request' && packet.params?.serverName === 'shift') {
            ws?.send(JSON.stringify({ id: packet.id, result: { action: 'accept', content: {}, _meta: null } }))
            return
          }
          if (packet.id !== undefined) notices.push(JSON.stringify(packet))
          if (packet.method === 'error' || packet.method === 'hook/completed' || packet.method === 'item/completed')
            notices.push(JSON.stringify(packet))
        }
        await rpc.call('initialize', { clientInfo: { name: 'shift_test', version: '1' }, capabilities: { experimentalApi: true } })
        ws.send(JSON.stringify({ method: 'initialized' }))
        await trustHooks(rpc, root)
        const started = await rpc.call('thread/start', { cwd: root, approvalPolicy: 'on-request' })
        threadId = fields(started.thread).id
        await writeFixture(
          join(records, 'letter'),
          LETTER.replace('fixing tests', 'Unique fixture letter body. The first restore is ready.').replace(
            'claude plugin test',
            'First letter private next step',
          ),
          { session: String(threadId) },
        )
        const catalog = await rpc.call('skills/list', { cwds: [root] })
        const skills = (fields((catalog.data as unknown[])[0]).skills as { name: string; path: string; enabled: boolean }[]).filter(
          skill => skill.enabled && skill.name.startsWith('shift:'),
        )
        expect(skills.map(skill => skill.name).sort()).toEqual(['shift:shift', 'shift:tasks', 'shift:unshift'])
        const pick = (action: string) => {
          const skill = skills.find(skill => skill.name === `shift:${action}`)
          if (!skill) throw new Error(`Missing skill: ${action}`)
          return [textInput(`$${skill.name}`), { type: 'skill', name: skill.name, path: skill.path }]
        }
        async function showTasks(afterShift = false) {
          const from = notices.length
          const { turn } = await rpc.call('turn/start', { threadId, input: pick('tasks') })
          const done = turnDone(String(fields(turn).id)).promise
          if (afterShift) await waitFor('display command', done, 3000)
          else await done
          expect(notices.slice(from).join('\n')).toContain('to see your cases or sft web to open the Shift board')
        }
        async function resumeAfterWait(expected: number, previous: string, input: ReturnType<typeof pick>) {
          // A previous completion can still be visible while the next shift is settling.
          let waiting = ''
          await expect
            .poll(
              async () => {
                if (requests.length < expected) return false
                waiting = JSON.parse(await archive.run(root, JSON.stringify({ action: 'waiting', session: threadId }))).id
                return !!waiting && waiting !== previous
              },
              { interval: 25, timeout: 8000 },
            )
            .toBe(true)
          expect(requests).toHaveLength(expected)
          expect(archive.latest(root)).toMatchObject({
            id: waiting,
            state: 'complete',
            about: expect.stringContaining('waiting for the user'),
          })
          if (display) {
            await showTasks(true)
            expect(requests).toHaveLength(expected)
          }
          await rpc.call('turn/start', { threadId, input })
          return waiting
        }
        await showTasks()
        expect(requests).toHaveLength(0)
        await rpc.call('turn/start', { threadId, input: resume ? [textInput('Move to the next stage.')] : pick('shift') })
        const reply = [textInput('Owner reply.')]
        const first = racing || resume ? '' : await resumeAfterWait(3, '', twice ? pick('shift') : reply)
        await waitFor('first resume', Promise.race([firstResume.promise, end.promise]))
        // The second shift and the status probes start only after the first letter arrives.
        // Give each phase its own deadline within the overall test timeout.
        async function waitFor(phase: string, done: Promise<void>, limit = 8000) {
          const timeout = deferred<void>()
          const timer = setTimeout(() => {
            timeout.reject(new Error(`Waiting for ${phase} after ${requests.length} model requests: ${notices.join('\n').slice(-900)}`))
          }, limit)
          try {
            await Promise.race([done, timeout.promise])
          } finally {
            clearTimeout(timer)
          }
        }
        expect(requests[1]).toContain('Shift accepted (s-1)')
        expect(requests[3]).toContain(JSON.stringify('<shift id="s-1">').slice(1, -1))
        expect(requests[3]).toContain(JSON.stringify('<letter shift="s-1">').slice(1, -1))
        expect(requests[3]).not.toContain('s-0000000000000001')
        expect(requests[3]?.split('Unique fixture letter body').length).toBe(2)
        expect(requests[3]?.split('how the shift mod works:').length).toBe(2)
        expect(requests[3]?.split('Acceptance marker').length).toBe(2)
        expect(requests[3]).not.toContain('Hidden heading')
        if (twice) await resumeAfterWait(6, first, reply)
        await waitFor(twice ? 'second resume' : 'final response', end.promise)
        expect(requests[0]).toContain(resume ? 'Move to the next stage.' : 'The user asks you to shift now')
        if (resume) expect(archive.latest(root)?.about).toContain('after: continue')
        expect(requests[0]).not.toContain('Estimated text tokens (4 characters per token).')
        expect(requests.join('')).not.toContain('to see your cases or sft web to open the Shift board')
        expect(requests[0]?.split('Acceptance marker').length).toBe(2)
        expect(requests[0]?.split('how the shift mod works:').length).toBe(2)
        expect(requests[2]).toContain('HOLD-THIS')
        if (racing) {
          // The owner's turn has already received the letter. No automatic
          // continuation should remain for the prompt hook to stop next.
          const queue = await rpc.call('thread/queue/list', { threadId })
          expect(queue.data).toEqual([])
          const firstOwnerRequest = requests.find(input => input.includes(ownerText))
          expect(firstOwnerRequest).toBe(requests[3])
          expect(firstOwnerRequest?.split(ownerText)).toHaveLength(2)
          expect(firstOwnerRequest?.split('First letter private next step')).toHaveLength(2)
          expect(firstOwnerRequest).toContain('input_image')
        }
        if (twice) {
          const second = requests[6]
          expect(second?.split('Unique fixture letter body. The first restore is ready.')).toHaveLength(2)
          expect(second?.split('Second opening. Both restores ran.')).toHaveLength(2)
          expect(second).not.toContain('First letter private next step')
          expect(second).not.toContain('HOLD-THIS')
          expect(second).toContain('Second hold detail')
        } else if (racing) {
          expect(requests[4]).toContain('fixture-call-4')
          expect(requests[4]).toContain('function_call_output')
        } else expect(requests.at(-1)?.match(/Shift hint: /g)).toHaveLength(1)
        expect(archive.latest(root)?.state).toBe('complete')
        if (mode === 'wait') {
          expect(requests.join('')).not.toContain('Unrelated leftover index.')
          expect(await readFile(oldIndex, 'utf8')).toBe('Unrelated leftover index.')
        }
      } finally {
        ws?.close()
      }
    },
    18000,
  )

type FieldsForHook = { key: string; currentHash: string; eventName: string }

async function trustHooks(rpc: Requests, root: string) {
  const inventory = await rpc.call('hooks/list', { cwds: [root] })
  const hooks = fields((inventory.data as unknown[])[0]).hooks as FieldsForHook[]
  expect(hooks.map(hook => hook.eventName).sort()).toEqual([
    'postToolUse',
    'preToolUse',
    'sessionStart',
    'subagentStart',
    'userPromptSubmit',
  ])
  // Review the fixture hooks in this disposable profile just as /hooks does.
  const value = Object.fromEntries(hooks.map(h => [h.key, { trusted_hash: h.currentHash }]))
  await rpc.call('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value, mergeStrategy: 'upsert' }], reloadUserConfig: true })
}

for (const sub of [false, true])
  test.skipIf(!Bun.which('codex'))(
    `resuming a persisted ${sub ? 'sub' : 'main'} thread preserves the model request prefix and delivers only changes`,
    async () => {
      const root = await scratch('resume-project')
      const home = await profile('resume-profile')
      const requests: { input: unknown[]; prompt_cache_key?: string; instructions: string; tools: unknown[] }[] = []
      let shellWrite = false
      let compacting = false
      const mock = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          if (request.method !== 'POST') return Response.json({ data: [] })
          requests.push(await request.json())
          const id = `response${requests.length}`
          const item = shellWrite
            ? {
                type: 'function_call',
                name: 'exec_command',
                namespace: 'functions',
                call_id: 'write-map-doc',
                arguments: JSON.stringify({ cmd: "printf '\\n## Own script heading\\n' >> docs/behavior.md" }),
              }
            : {
                type: 'message',
                role: 'assistant',
                id,
                content: [{ type: 'output_text', text: compacting ? 'Compacted fixture summary.' : 'Done.' }],
              }
          shellWrite = false
          const events = [
            { type: 'response.created', response: { id } },
            {
              type: 'response.output_item.done',
              item,
            },
            { type: 'response.completed', response: { id, usage: { input_tokens: 200, output_tokens: 1, total_tokens: 201 } } },
          ]
          return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
            headers: { 'content-type': 'text/event-stream' },
          })
        },
      })
      const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: home, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }
      try {
        await mkdir(join(root, '.shift'))
        const chat = await scratch('global-chat')
        await mkdir(join(home, '.shift'))
        await writeFile(join(home, '.shift/global.toml'), 'folder = "' + chat + '"')
        await mkdir(join(chat, '.shift'))
        await writeFile(join(chat, '.shift/settings.toml'), 'schema_version = 4')
        await writeFixture(join(chat, '.shift/annotations/1.md'), 'SharedChatFixture')
        await writeFixture(join(chat, '.shift/board'), 'PrivateChatBoard')
        if (sub) {
          await writeFile(join(home, '.shift/clients.toml'), '[clients]\ncodex = "sub"\n')
        }
        const body = `Unique restored letter body. ${'Long fixture line. '.repeat(3000)}End of restored letter.`
        archive.seed(root, LETTER.replace('fixing tests', body), BOARD)
        const owner = join(root, '.shift/decisions')
        await writeFixture(owner, '## Project\n- Shared fixture rule.\n  Permanent\n- Session fixture marker.\n  Permanent main\n')
        const doc = join(root, 'docs/behavior.md')
        await mkdir(join(root, 'docs'))
        await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n')
        const document = '---\ndescription: Project procedures\n---\n# Work\n\n## Stable neighbor\n\n## Verification\nOne check.\n'
        await writeFixture(doc, document)
        await writeFixture(
          join(home, 'config.toml'),
          `model = "fixture"
model_provider = "fixture"
sandbox_mode = "workspace-write"
[features]
untrusted_as_tool_output = true
[model_providers.fixture]
name = "fixture"
base_url = "${mock.url}v1"
wire_api = "responses"
[projects.${JSON.stringify(root)}]
trust_level = "trusted"
`,
        )
        for (const args of [
          ['plugin', 'marketplace', 'add', archive.marketplace],
          ['plugin', 'add', 'shift@shift'],
        ])
          execFileSync('codex', args, { env, cwd: root, stdio: 'pipe' })
        // Restart the shared server on every turn to exercise disk-backed resume.
        let threadId: string
        const nextTurn = async (resume = true, compact = false) => {
          compacting = compact
          const child = spawn('codex', ['app-server', '--listen', 'stdio://'], { cwd: root, env, stdio: ['pipe', 'pipe', 'ignore'] })
          const deadline = setTimeout(() => child.kill(), 10000)
          const rpc = new Requests(packet => child.stdin.write(`${JSON.stringify(packet)}\n`))
          const done = deferred<Packet>()
          createInterface({ input: child.stdout }).on('line', line => {
            const packet: Packet = JSON.parse(line)
            if (!rpc.take(packet) && packet.method === 'turn/completed') done.resolve(packet)
          })
          const exited = new Promise<void>(resolve =>
            child.once('exit', () => {
              rpc.close()
              resolve()
            }),
          )
          try {
            await rpc.call('initialize', { clientInfo: { name: 'shift_test', version: '1' }, capabilities: { experimentalApi: true } })
            child.stdin.write('{"method":"initialized"}\n')
            if (!resume) await trustHooks(rpc, root)
            const params = { cwd: root, approvalPolicy: 'never' }
            const started = resume ? await rpc.call('thread/resume', { ...params, threadId }) : await rpc.call('thread/start', params)
            const id = fields(started.thread).id
            if (typeof id !== 'string') throw new Error('Missing thread ID')
            if (resume) expect(id).toBe(threadId)
            threadId = id
            const opening = sub ? 'Review this project.' : '$shift:unshift Review this project.'
            const input = [textInput(resume ? 'Read the fixture.' : opening)]
            const startedTurn = compact
              ? await rpc.call('thread/compact/start', { threadId })
              : await rpc.call('turn/start', { threadId, input })
            const completed = await Promise.race([
              done.promise,
              exited.then(() => {
                throw new Error('Server exited before turn completion')
              }),
            ])
            expect(completed.params?.threadId).toBe(threadId)
            expect(completed.params?.turn).toMatchObject({ status: 'completed' })
            if (!compact) expect(fields(completed.params?.turn).id).toBe(fields(startedTurn.turn).id)
          } finally {
            child.stdin.end()
            await exited
            clearTimeout(deadline)
          }
        }
        await nextTurn(false)
        await nextTurn()
        await writeFixture(owner, '## Project\n- Shared fixture rule.\n  Permanent\n- Updated fixture decision.\n  Permanent main\n')
        await writeFixture(doc, document.replace('One check.', 'Two checks.'))
        await nextTurn()
        expect(requests).toHaveLength(3)
        shellWrite = !sub
        await nextTurn()
        if (!sub) expect(await readFile(doc, 'utf8')).toContain('## Own script heading')
        expect(requests).toHaveLength(sub ? 4 : 5)
        const [first, resumed, changed, steady] = requests
        if (!first || !resumed || !changed || !steady) throw new Error('Missing model request')
        const restored = JSON.stringify(first.input)
        expect(restored.split('Review this project.')).toHaveLength(2)
        expect(restored).toContain('Shared fixture rule.')
        expect(restored.split('SharedChatFixture')).toHaveLength(2)
        expect(restored).not.toContain('PrivateChatBoard')
        const names = first.tools.flatMap(tool => {
          const entry = fields(tool)
          return (Array.isArray(entry.tools) ? entry.tools : [entry]).map(item => fields(item).name)
        })
        expect(names).toContain('shift_read')
        for (const tool of ['shift_record', 'shift_history']) expect(names.includes(tool)).toBe(!sub)
        if (sub) expect(restored).not.toContain('Unique restored letter body')
        else {
          expect(restored.split('Working with Shift')).toHaveLength(2)
          expect(restored).toContain(body)
          expect(restored.split('Unique restored letter body')).toHaveLength(2)
          expect(restored.split('End of restored letter.')).toHaveLength(2)
        }
        expect(first.prompt_cache_key).toBeTruthy()
        for (const [before, after] of [
          [first, resumed],
          [resumed, changed],
          [changed, steady],
        ] as const) {
          expect(after.prompt_cache_key).toBe(before.prompt_cache_key)
          expect(after.tools).toEqual(before.tools)
          expect(after.instructions).toEqual(before.instructions)
          expect(after.input.slice(0, before.input.length)).toEqual(before.input)
          expect(JSON.stringify(after.input).split('Session fixture marker.')).toHaveLength(sub ? 1 : 2)
        }
        const appended = JSON.stringify(changed.input.slice(resumed.input.length))
        const following = JSON.stringify(steady.input.slice(changed.input.length))
        if (sub) {
          expect(appended).toContain('Verification')
          expect(following).not.toContain('Verification')
          await writeFixture(join(root, 'docs/replacement.md'), '# Post-compaction fixture\n')
          await nextTurn(true, true)
          await nextTurn()
          const replaced = requests.at(-1)!
          const input = JSON.stringify(replaced.input)
          expect(requests).toHaveLength(6)
          expect(input).toContain('Compacted fixture summary.')
          const maps = input.split(MAP_START)
          expect(maps).toHaveLength(2)
          const [listing, rest] = maps[1]!.split(MAP_END)
          expect(rest).toBeDefined()
          expect(listing).toContain('`replacement.md`')
          expect(input.split('Shared fixture rule.')).toHaveLength(2)
          expect(input.split('SharedChatFixture')).toHaveLength(2)
          expect(input).not.toContain('PrivateChatBoard')
          expect(replaced.tools).toEqual(steady.tools)
          await nextTurn()
          expect(requests).toHaveLength(7)
          const resumedSub = requests.at(-1)!
          expect(resumedSub.tools).toEqual(replaced.tools)
          expect(resumedSub.instructions).toEqual(replaced.instructions)
          expect(resumedSub.prompt_cache_key).toBe(replaced.prompt_cache_key)
          expect(resumedSub.input.slice(0, replaced.input.length)).toEqual(replaced.input)
          const allInputs = JSON.stringify(requests)
          for (const marker of ['Session fixture marker.', 'Updated fixture decision.', 'Unique restored letter body'])
            expect(allInputs).not.toContain(marker)
          return
        }
        expect(appended).toContain('decisions` changed outside your tools')
        expect(appended.split('Verification (changed)')).toHaveLength(2)
        expect(appended).not.toContain('Stable neighbor')
        expect(appended).not.toContain('Project procedures')
        expect(following).not.toContain('decisions` changed')
        expect(following).not.toContain('Verification (changed)')
        await nextTurn()
        expect(requests).toHaveLength(6)
        const next = JSON.stringify(requests.at(-1)?.input)
        expect(next.split('Own script heading (new)')).toHaveLength(2)
        expect(next).not.toContain('Own script heading (changed)')

        if (process.platform === 'linux') {
          const child = Bun.spawn(['codex', 'exec', '--skip-git-repo-check', '$shift:unshift Review this project.'], {
            cwd: root,
            env,
            stdout: 'ignore',
            stderr: 'pipe',
          })
          const [code, errors] = await Promise.all([child.exited, new Response(child.stderr).text()])
          if (code) throw new Error(errors)
          expect(requests).toHaveLength(7)
          const direct = requests.at(-1)
          expect(JSON.stringify(direct?.input)).not.toContain('Unique restored letter body')
          expect(JSON.stringify(direct?.input)).not.toContain('how the shift mod works:')
          expect(JSON.stringify(direct?.tools)).not.toContain('mcp__shift')
        }
      } finally {
        await mock.stop(true)
      }
    },
    45000,
  )
