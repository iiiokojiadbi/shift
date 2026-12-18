# Architecture

- Core and adapters
- The core's modules
- How a shift runs
- Where a change goes
- Prompt cache checks
- Marketplace catalogs
- Tests

The core holds everything that does not depend on a harness; an adapter is wiring plus a few small ports. A behaviour written in an adapter is written once per harness and drifts — the second review found four such drifts in the shift loop alone — so anything two adapters would do the same way belongs in the core.

## Core and adapters

All hosts send JSON archive requests to the bundled Bun entry in `archive/cli.mjs`. SQLite holds versioned records, saved shifts and pending letters. The optional case board and web server live in `workspace/`. Registered projects keep a separate bounded context database. When a host identifies the caller, the shared `shift_read` implementation records the successful tool result there. Browser document views call the mapped-file reader directly. [Workspace guide](workspace.md)

In `context.db`, each new event references an immutable body by the SHA-256 digest of its serialized content. A write retains events by their logical size and removes unreferenced bodies in the same transaction. The reader still resolves older bodies by event ID. These [activity and context limits](workspace.md#read-the-context) apply independently of the saved shift archive.

The host supplies capabilities. The caller's verified role and [client profile](workflow.md#client-profiles) limit the capabilities available to that session. All adapters ship together. Use `registerShift` from `core/src/adapter.ts` to bind the current caller to a prefix of these modules.

| Last module supplied | Profile | Host responsibilities |
|---|---|---|
| `knowledge` | Sub | Supply a verified role and a project loader. Deliver shared context. Opt into read tools and change notices independently. Pass `editShared` only for a standalone worker with a [named OMP grant](workflow.md#named-omp-workers) or verified worker terminal. |
| `memory` | Main 1 | Supply the loaded session block, status and optional write receipts. Deliver main records and reminders. |
| `shift` | Main 2 | Supply the loop, session ID and clock. Observe turn completion, confirm replacement and keep the letter for the next user input. |
| `continue` | Main 3 | Supply the host's continuation callback. Pass it to the turn handler with the host's admission policy. |

For a context-only integration the complete registration is `registerShift({ knowledge: { role, project } })`. Use `context()` for a fresh block after startup or history replacement. Pass the last accepted `memory` to `context(memory)` to keep the existing block and obtain a separate notice. A host keeping only a watch can pass that watch and decide from its transcript whether to insert the fresh block. With `tools: true`, register the rows from `tools()` and route calls through `run(tool, args)`. With `notifyChanges: true`, advance the watch after the host accepts the update. See the OMP adapter for a host that can supply any prefix.

A worker always uses at most Knowledge. An unverified caller receives no block or tools. Knowledge reads and restricted worker edits never initialize main ports. Check the caller and every requested name or path, including batch members. Record edits share the same revision and validation checks as main. Only a shift or a request to take a missed letter needs the loop. An adapter reports a support level for the active main session. The core uses it for tool visibility, allowed actions, instructions, reminders and size estimates. Level 1 preserves memory without accepting shifts. Level 2 accepts only `after: "wait"`. Level 3 also permits `after: "continue"`. Enforce the restriction on each call even if a host shares a tool catalog between sessions.

Each existing store maps its keys and values to an independent SQLite file. The `entries` table uses binary text key order for prefix scans and encodes unsigned 64-bit counters losslessly, including nested values. The `generation` table advances with data changes. Read operations use a stable snapshot. Writers acquire `BEGIN IMMEDIATE` before checking a revision and commit the update and its Git queue entry together. The Git publisher uses a separate SQLite lock file during asynchronous work. Host-owned databases stay outside this protocol.

The main session samples [task counts](workflow.md#what-carries-forward) through the bundled runtime when preparing a new context. If a request has already used the original counts, a waiting letter carries fresh counts alongside the letter. The earlier block stays intact. The runtime reads the case and idea stores independently in read-only mode and returns four numbers. Missing stores count as empty. A failed read omits the line and leaves the shift available. Workers and native children skip the lookup.

The workspace CLI and HTTP routes use `workspace/project.ts` to load one project per operation and pass it to the record readers. The CLI can discover a project above its working directory. The server checks the exact registered root and its UUID on every project request, including conditional reads.

- `workspace/cli.mjs` is the executable. The modules in `cli/` handle commands, help and output. The same command table supplies the argument counts and help text. The browser and CLI use `case-list.ts` and `markdown-source.ts` to agree on item numbers. Only the CLI item command loads the separate Markdown bundle in `cli/case-list.mjs`. The browser and CLI share case filters in `visibility.mjs` and write through the same storage modules.
- `record-edit.ts` binds each edit to the resolved project path and content revision. Mapped documents use the same revision and writer lock as the editing tool. User rules and knowledge retain their record validators. The store checks archived revisions in the write transaction and the editor locks file-backed records across processes. The map and retained snapshots have no write route.
- `storage/` separates catalog registration, case operations and idea capture. All three use the same transaction queue per physical SQLite path.
- `server/lifecycle.mjs` starts, reuses and stops the loopback process. `server/routes.mjs` handles requests, including origin checks and board responses.
- `workspace/settings.ts` validates each optional TOML file with Zod before merging workspace defaults, user settings and project fields. The CLI and HTTP API share the resolver. The independent schema and the mapping from configuration IDs to stored statuses are described in [workspace settings](workspace.md#configure-the-workspace).
- `web/` owns the browser views. The navigation layer keeps the current view mounted until the next request completes. Only the latest navigation can replace it. The three case views share one Solid toolbar. Switching projects replaces case data and resets filters because IDs and revisions are local to each project. Locale changes update Solid components and text labels in the existing DOM without reloading the view. Case links and the selected card load in one transaction. Case fields save as a patch, while comments save separately. In `web/composer/`, Solid mounts Tiptap directly. The document adapter splits Markdown at top-level source positions and caches unchanged source by ProseMirror node. Read-only nodes preserve unsupported Markdown and show a safe rendering or a label. Only Markdown crosses the workspace API. The browser builds commands from one list for both the block menu and slash input. Each idea and its points share a revision in a separate database. The Ideas page sends only changed groups and applies them in one SQLite transaction so a conflict leaves every group intact. UI SDK controls and the standard theme live behind local components and shared CSS tokens. Vite bundles the client and its i18next catalogs at build time. The server and agent hosts do not need a Vite process. The editor and board projection share the checklist parser in `workspace/criteria.mjs`. The release inventory in `scripts/workspace-files.ts` includes the nested Node modules and the generated browser bundle.

All adapters and the workspace import the same pure TypeScript modules from `core/src/`. The archive lives in `runtime/archive/`. A plugin must be self-contained, so `scripts/pack-npm.ts` assembles both the local plugin and the release from these sources. The package contains one TypeScript tree at `core/`, one `archive/` and one `workspace/`. Hook modules retain their declarations for static inspection and import `../core/`. The executable runtime and the workspace project reader each bundle the modules they use. Generated files stay out of Git.

An adapter keeps only what its harness alone can do:
- where its live state and delivery receipts live, described in [adapter slots](adapters.md#slots);
- measuring the history (tokens, window, the harness's own let-go threshold);
- letting the history go and starting a turn;
- delivering text: the doctrine, a hint, the message after a shift, the user's rows;
- registering the core's tools and the commands: `/unshift`; `/shift` — the user's word to shift now, a turn of its own after the one in flight with the words typed after it (`SHIFT_NOW`); and `/shift-tasks` for the Shift board commands.

## The core's modules

Each is one place for its concern; the interface is what a caller must know.

| Module | Holds | Interface |
|---|---|---|
| `project.ts` | one project as an operation sees it | `loadProject(store, root) → Project`: the store, the root, the parsed settings, what is wrong with `settings.toml`, the keys it sets, whether the project started Shift. A project with no record and settings at their defaults loads as not started: off at the defaults, nothing written at any lifecycle. `startProject(project, language?)` initializes private settings, an empty board and a shared [decision language rule](records.md#starting-a-project) on the user's request. A broken file refuses a shift. Ordinary reads honor a valid off switch when retired settings are awaiting cleanup. The session-start lifecycle initializes the versioned file. `map-import.ts` stages legacy map rules until the settings write succeeds. Project readers see only published rules, while startup reads the raw marker to recover the import. An upgrade I/O failure retains the settings already parsed and pauses automatic documentation writes and archive rotation. Every other load is read-only. Every flow takes a `Project`, loaded once per hook or tool call |
| `working.ts`, `changes.ts`, `flows.ts` | source of a record change | A successful internal edit can store its channel and previous revision with the new text. Observers label only direct transitions from their own checkpoint, after role filtering. Git is never consulted for attribution. |
| `backup.ts`, `runtime/archive/backup*.mjs` | [private memory versions](records.md#private-memory-versions) | Each participating SQLite database queues logical changes with the write. A publisher takes a per-project lock and commits them to a separate bare repository. Recovery after a crash rechecks the transaction ID, reconciles the tree and retries any outstanding push. The workspace can inspect backups. Only the CLI can configure or restore them. |
| `sizes.ts` | on-demand size table | builds the workspace and agent reports from the role-specific session and continuation renderers. The local archive process counts tokens on demand without storing the input |
| `working.ts`, `editing.ts`, `record-batch.ts` | current internal records | The project store resolves logical paths against one archive view per operation. Revision checks guard edits and snapshot acceptance. A batch prepares replacements before writing and returns a separate result and revision for each saved target. All hints for one document share one archive transaction. File-backed sources retain their regular store operations. The native runtime owns private draft paths and the working-record transaction. See [Records](records.md). |
| `saved.ts` | native archive operations | `archiveCall` sends a JSON request to the Bun archive CLI over stdin. `savedEntries`, `readSaved` and `historyAction` expose retained shifts. The runtime owns allocation, deduplication, pending delivery and rotation. |
| `runtime/archive/` | transactional archive | Publishes verified SQLite archives and opens existing file and directory layouts. Rejects unknown stores without conversion. |
| `store.ts` | the storage port and the records over it | `Store` provides file and Git operations plus optional native runtime access. `readRecords(project)` follows the project's configured sources and reads the map inside `.shift/`. |
| `layout.ts` | names and limits | `NAMES` — every record's file name once; the paths built from it; `atPlaces(text, files)` renders the configured paths for user decisions and the glossary while keeping the map at its internal path |
| `adapter.ts` | per-caller registration | `registerShift` composes modules and returns the effective role, level, worker context, tool catalog and dispatcher. `registerSub` binds an already verified worker to a loaded project. |
| `observed-context.ts`, `usage.mjs` | [local usage counts](workspace.md#check-tool-usage) | Tool and CLI dispatchers send the operation name and batch size. The workspace stores aggregate counts separately from session observations and project backups. |
| `tools.ts` | the tool table | `TOOLS` — a row per tool: its texts (`texts/tools.ts`), whether it writes or belongs to the docs, and `run(raw, call) → { result, started? } \| { deny }`; the `shift_start` row starts a project that has not, every other row refuses in one; the `call` carries the harness's `Loop` and `cannotLetGo` (why the harness would not let this history go now, so a shift is refused before anything is written), so the `shift` row refuses a second shift a turn and holds the accepted one itself — an adapter only registers rows and passes the answer on. `shownTools(settings, started)` (the start tool alone where the project has not started), `sessionDoctrine(settings)` (the doctrine adapted to available tools and configured record paths — also an adapter's fallback before a session start), `startSession(project)` (the rows for the user, the tools shown, the doctrine) |
| `loop.ts` | one shift attempt, user input and delivery receipts | `holdShift`, `afterTurn`, `holdOwner`, `awaitShift`, `waitingNote` and `confirmDelivery` operate on the host's `Loop`. The adapter provides `LetGoHarness` for the history change and prompt admission. |
| `lifecycle.ts` | host evidence and continuation | `Replacement` distinguishes confirmed replacement, refusal and an unknown result. `awaitReplacement` joins a request with a terminal event. `wakeIfNeeded` lets a competing prompt claim its letter first. `containsOffer` verifies the complete offered text. |
| `hint.ts` | when to hint and the gauge | `shiftHint` is a pure rule over a `Gauge` and a reading; `takeHint`, `countGrowth`, `gaugeStatus` keep the gauge over a `GaugeKeeper` port (read, update, the history's growth, the base, a reading) |
| `delivery.ts` | everything the mod tells the agent | two slots over a `Courier` port (the loop, the gauge, the project, the looks — `{ seen, running, written }` — and their `update`): `beforeTool` → notes kept for the result, looked at only by the first of tools started together; `afterTool(courier, before, end)` → the records changed around the tool, a hint, and its written file remembered; `afterWrite` remembers a subagent's (opencode passes the main session's courier); `atPrompt` → the records changed between turns, the files written settled (not while a tool runs: it may be an edit), a hint, the waiting letter last; nothing of it — the records seen, the tocs (written only then, and only over a file unchanged since), the hint, the letter — is marked told until `delivered`, so a prompt that failed or was dropped leaves it for the next; the tool slot acknowledges changes on delivery and gives a hint in the same change that finds it, so tools ending together never share one; `runEnded`. No queue: every note is pulled at its slot. The installed Codex hooks use the record and document parts of these slots over persisted looks, and the transcript reader supplies the hint. Each kind (`NOTE_KINDS`) is wrapped in `<shift note=…>` for the agent. Routine change notices stay out of the user's status rows |
| `flows.ts` | the flows over the store | `changedRecords(project, seen, by)` (the records changed since the last look, by the agent or someone else, each checked by its file's checks; a plain body), accepting a shift with its snapshot, history, `/unshift`, what follows a let-go, the base after a restart, `sessionFiles` for the main session and `readWorkerContext` for workers |
| `privacy.ts` | local Git exclusion | Verifies the effective ignore rule before writing private records. |
| `about.ts` | `about.md` | `renderAbout`, `OUTCOME` (what a `result:` line may say), `readAbout`, `shiftFill` |
| `markdown.ts` | reading markdown | `headings` and `blocks` — the one reader of headings, outside CommonMark code fences; `linkTargets` (a text's Markdown link targets outside fences, decoded), `sections`, `title`, `pinned` (`> [!IMPORTANT]` blocks with their section), `lineCount`, `overLimit`, `dated`, `frontmatter` |
| `records.ts`, `glossary.ts` | the checks of the records | `checkWork(work, project)` checks the current text. Setup and acceptance also compare a legacy user record with its most recent snapshot; `checkWritten(path, work, project)` — only the checks of one file; a refusal names the files where the settings put them |
| `paths.ts` | paths | `dirname` (`.` for a path with no folder), `basename`, `join` (where `.` is the folder itself), `normalize` (null when it climbs out), `resolvePath`, `fromRoot`, `isInside` — one place for a path's folder and name |
| `settings.ts` | `settings.toml` | `SETTING_KEYS` — a row per key: the version it came in, the kind of its value, where it lives in `Settings`, what it does. `settingsDocument` prepares a schema migration in memory. `parseSettings` returns the settings and the keys set |
| `setup.ts` | read-only setup report | Shows effective settings, record checks, the session block and document diagnostics. The tool table also accepts sections for tasks, runtime, backup health and migration. |
| `migration.ts`, `upgrade.ts` | upgrade review | The inventory compares configured paths, loose files and shared stored versions on demand. Main prompt delivery acknowledges the one-time offer independently of archive writes and letter delivery. |
| `documents.ts`, `runtime/archive/documents.mjs` | mapped document edits | The tool and workspace share a project-local revision cache. The runtime reconciles the disk digest under the SQLite writer lock and replaces the file only after checking the revision and disk again. An observed change followed by a reversion still invalidates an earlier edit token. |
| Shadow Docs | private navigation for Markdown, MDX and plain text | `shadowIndex` limits candidates to visible roots. For a map, the archive collects annotation versions in one history snapshot per batch and releases it before touching the editor cache. `core/src/shadow.ts` derives heading boundaries, link aliases and fingerprints from checked file contents. Each cache row is scoped to the physical root, relative path, parser version and annotation revision. The runtime stores file signatures separately from outlines, compresses large outlines and publishes a batch only if the cache generation still matches. Busy or unusable caches fall back to live reads. Explicit source requests pair text with hints from the same snapshot. `presentedMap` assembles the map for this request. Shift does not write the generated block into the project’s map record. The archive checks the physical root, path, entire source and annotation revision on writes. `runtime/archive/anchors.mjs` indexes the checked snapshot once per lookup. Exact sections use SHA-256 with heading and Markdown reference dependencies. Large or uncertain reference graphs fall back to file checks. A secondary index of rare nine-token sequences proposes review ranges only. It stops at 1,048,576 UTF-16 code units or 120,000 tokens. Anchors retain fingerprints and coordinates without source copies. No background watcher runs. The `shadow:` keys in `history.db` participate in private backup and restore independently of the disposable document cache. See [Shadow Docs](records.md#shadow-docs). |
| `addresses.ts`, `address-map.ts` | short document and knowledge addresses | The agent view combines a permanent file number with a local code for a unique heading path or verified passage. The private registry in `runtime/archive/addresses.mjs` checks the source version and publishes new bindings together in `history.db`. Reuse carries a generation suffix. Recheck access and exact boundaries on every lookup. Selective startup filters the visible topics before measuring them. Observers and web links keep their complete paths. See [Short addresses](records.md#short-addresses). |
| `startup-map.ts` | Shadow Docs at startup | The document index caches file and outline counts with each shape. Invalidate the index version when changing the outline or tokenizer. After role filtering and link resolution, the archive measures all candidate entries and the final Documents section in one local call. The [startup map budget](records.md#startup-map-budget) reserves extra space for paths that do not fit. The initial observer and size report share the same complete snapshot. Only the selected text goes into the session block. |
| `map.ts`, `changes.ts` | per-session documentation observations | Each observer compares document and section fingerprints and pending review titles with its own checkpoint. A weak map tracks the last fingerprint comparison for each live snapshot. Shadow Docs can reuse the shared file index even on the first check in a new process. The adapters persist checkpoints independently of this clock. |
| `mechanisms.ts`, `runtime/archive/mechanisms.mjs` | standalone code explanations | The main session inspects a saved record and explicitly confirms its fingerprint against the selected files. The archive keeps one private baseline per mechanism. Ordinary reads compare on demand. |
| `sources.ts`, `runtime/archive/sources.mjs`, `selectors.mjs` | [Evidence for a claim](records.md#check-knowledge-against-project-sources) | Resolve the selected record and sources at preview and confirmation. The private history database holds the reason, selectors and fingerprints. Session checkpoints retain independent review states. Case fields participate only in explicit CLI checks. |
| `links.ts` | connections between documentation, runbooks and experience | Read private link metadata with the working records in one archive transaction. Suggest either knowledge group from a mapped document and experience from a runbook. Add short topic references to the visible map after role filtering. The source Markdown stays unchanged. The workspace validates links against current headings before creation. |
| `docs.ts` | the project's documents | In Managed mode, `refreshDocs` (tocs and the map in one pass, pinned blocks under their documents; `tocs: false` for the map alone), `followWrite` (mid-run: the map only), `settleDocs` (after the run: the tocs and remarks of the files written), `docsReport`, `docOutline`, `docsMentioning` and `readMapped` (whole document or knowledge file, or one heading and its descendants); `[docs] dirs` takes folders or single `.md` files. The map's and a toc's markers count only on lines of their own outside code fences, so a sentence or an example naming them is never replaced; a document written again before its note went is settled again. `docStamps` observes mapped documents and local knowledge revisions, excluding the generated map itself; the next prompt settles one a script changed like one written |
| `input.ts` | tool arguments | `parseShiftInput`, `parseHistoryCount`, `parsePath` over one set of helpers |
| `texts/` | every word the model or the user reads | `doctrine.ts` (the system-prompt section, the guide, the setup's tree), `tools.ts`, `prompts.ts` (worker context, the message after a shift, the summarizer's instructions), `rows.ts` (the user's rows). The [upgrade chapter](records.md#upgrading-an-existing-project) supplies the guide's migration section through `build:guide`. |

Host adapters establish the role before delivering main context or dispatching tools. `startupRole` in `role.ts` combines native child identity, a saved worker role and evidence from launchers. The adapter supplies a `StartupRolePort` for the host's launch environment and time-limited process execution. Shared services read the local client file but omit launcher evidence and environment overrides because those identify the service process.

For a host that identifies a standalone agent at startup, `clientPolicy` matches the host's own role table. `agentAccess` applies child restrictions, the client profile and any explicit role before checking the launcher for edit permission. Keep host-specific startup ordering and delivery in the adapter.

To integrate another orchestrator, add a source to `startupSources` in the core. Return `undefined` when that orchestrator is absent, `worker` or `main` for a verified launch, and `unverified` when present evidence cannot be resolved. Any verified worker takes precedence. An unresolved launch cannot acquire main privileges. For hosts that require literal declarations of environment variables or executable names, add the new source’s capabilities to the adapter as well. The same tool checks and per-chat persistence apply across launchers. `mayUseShiftTool` checks the caller before the tool table loads the project, including calls through a shared catalog.

## How a shift runs

```mermaid
sequenceDiagram
  participant A as agent
  participant H as adapter
  participant T as tools.ts
  participant L as loop.ts
  participant F as flows.ts
  A->>H: shift(letter, after, review)
  H->>T: run(raw, call)
  T->>F: acceptShift(project) — checks, snapshot, about.md pending
  F-->>T: { result, shift }
  T->>L: holdShift(call.loop)
  T-->>H: { result }
  A-->>H: the turn ends
  H->>L: afterTurn(project, loop, harness, aborted)
  L->>H: letGo(instructions from the Hold, the message for a continue)
  H-->>L: confirmed replacement and optional measurements
  L->>F: settleShift — outcome and token counts in about.md, the message after
  alt continue
    L->>H: admit the prompt or wake a separate delivery hook
  else wait
    L->>L: note kept until the user's next message
  end
```

The diagram shows a successful shift. `afterTurn` claims the accepted ID and starts tracking user input in one update. Only a matching attempt can release that input. The adapter identifies the active session and supplies evidence. The core decides what to do next.

- **Replaced** means the host confirmed a new history. For hosts with separate request and event channels, success requires both in either order. Measurements are optional. A host can also confirm it installed the letter with that history. In this case a continue needs only the short wake.
- **Refused** means the host explicitly declined the operation. An aborted turn also leaves history intact. Shift records the failure and tells the user.
- **Unknown** means Shift could not establish what happened, for example after a disconnect. It protects the snapshot as `unsettled` with an unconfirmed result, holds any captured input for recovery and starts no automatic turn. A confirmed replacement followed by a settlement failure has its own result in the same protected state.

A host that can take input back uses `holdOwner` to preserve the text and attachments together. A prompt hook that can wait uses `awaitShift` to carry the letter on the user's turn. A durable hook can park a wait before settlement through `parkWait`. For continue, the core distinguishes synchronous admission, queued delivery with a later receipt and a separate prompt hook that can claim the letter before a wake. An unsuccessful turn start leaves the completed snapshot intact. The host stores the offer in its own session or branch and supplies matching admission evidence before Shift clears the corresponding wait.

For a shift using the chat’s private working letter, acceptance binds the snapshot to that letter’s channel, revision and content hash. Delivery may use a different key, for example after a branch change. Only a matching acknowledgement or a completed shift that carried the letter advances the channel’s comparison baseline. Use the accepted version even if the agent edited its working letter in the meantime. The baseline survives history rotation. See [unassisted recovery](hints.md#the-rule).

## Where a change goes

Start with the behavior you are changing. Follow the same example through each consumer in the row. Check both the visible result and the underlying data. For example, two branches can each show `Refresh`. Opening either one must still select its own section.

| Behavior | Source of the behavior | Consumers to check | Tests to start with |
|---|---|---|---|
| Prompt assembly and history replacement | [Instructions and templates](../core/src/texts/), [session files](../core/src/flows.ts), [tool definitions](../core/src/tools.ts) and [delivery](../core/src/delivery.ts) | Follow the [prompt cache checks](#prompt-cache-checks) through each affected [host adapter](adapters.md#slots), including worker and child requests. | [Delivery tests](../core/test/delivery.test.ts), [request prefix on resume](../adapters/codex/test/native.test.ts), [hook composition](../adapters/claude-code/tests/shift.test.ts), [branch checkpoints](../adapters/npm/test/pi.test.ts), [revived tasks](../adapters/npm/test/omp.test.ts), [plugin reload](../adapters/npm/test/opencode.test.ts) |
| Heading identity and map labels | [`core/src/markdown.ts`](../core/src/markdown.ts), [`shadow.ts`](../core/src/shadow.ts), [`docs.ts`](../core/src/docs.ts) | Agent map in [`address-map.ts`](../core/src/address-map.ts), `doc_outline` and `shift_read`. The [web map](../workspace/web/records.js) and [plain `sft map`](../workspace/cli/commands.mjs) share [`workspace/navigation.ts`](../workspace/navigation.ts). Keep full paths for JSON, the [reference picker](../workspace/web/composer/references.ts) and saved links. | [`shadow.test.ts`](../core/test/shadow.test.ts), [`web.test.ts`](../workspace/test/web.test.ts), [`backup.test.mjs`](../workspace/test/backup.test.mjs), [`browser.test.mjs`](../workspace/test/browser.test.mjs) |
| Private hints, pins and review | [`runtime/archive/anchors.mjs`](../runtime/archive/anchors.mjs) and [`documents.mjs`](../runtime/archive/documents.mjs) | `shift_record`, `sft docs`, the map and the [annotation panel](../workspace/web/components/annotations.tsx). [Navigation](../workspace/navigation.ts) keeps file line numbers for excerpts. [The reader](../workspace/web/components/reader.tsx) pairs the saved text with its hints. Check a moved passage, a draft and a changed passage. | [`documents.test.mjs`](../runtime/archive/test/documents.test.mjs), [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`browser.test.mjs`](../workspace/test/browser.test.mjs) |
| Visibility and startup limits | [`core/src/docs.ts`](../core/src/docs.ts), [`startup-map.ts`](../core/src/startup-map.ts), [`flows.ts`](../core/src/flows.ts) | Main and worker context, direct reads, session previews and [`workspace/web/sizes.tsx`](../workspace/web/sizes.tsx). Compare the delivered map with the full map. | [`tools.test.ts`](../core/test/tools.test.ts), [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`workspace.test.mjs`](../workspace/test/workspace.test.mjs) |
| Visual editing | [Shared editor](../workspace/web/composer/editor.ts), [Markdown blocks](../workspace/web/composer/document.ts) and [commands](../workspace/web/composer/commands.ts) | [Text fields](../workspace/web/composer/visual.tsx) in documents, decisions, cases, comments and ideas. [Case lists](../workspace/web/case-list-editor.tsx) restrict row structure and commands. Keep the same paste, selection, lock and disposal behavior. | [Web tests](../workspace/test/web.test.ts) and [browser tests](../workspace/test/browser.test.mjs) for paste, undo, protected blocks and list rows |
| Workspace navigation, controls and case views | [Sidebar and refresh](../workspace/web/main.js), [board](../workspace/web/board.tsx), [controls](../workspace/web/components/controls.tsx), [layout](../workspace/web/layout.css) | Compare the board, list and archive with [shared filters](../workspace/visibility.mjs). Check the list and [idea search](../workspace/web/ideas.module.css) with and without room for actions beside the page. Check a drag and a keyboard status change in [case properties](../workspace/web/properties.tsx). Follow a file from the map into a folded folder and back. | [Browser tests](../workspace/test/browser.test.mjs) for delayed replies, counts, keyboard focus, collapsed previews and larger text. Compare [workspace screenshots](development.md#workspace-design-review). |
| Edits and change notices | [`core/src/editing.ts`](../core/src/editing.ts), [`documents.ts`](../core/src/documents.ts), [`map.ts`](../core/src/map.ts), [`changes.ts`](../core/src/changes.ts) | Tool and web edits, CLI writes, author receipts and a second reader after resume. Exercise a stale revision. | [`delivery.test.ts`](../core/test/delivery.test.ts), [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`browser.test.mjs`](../workspace/test/browser.test.mjs) |
| Stored records and source checks | [`core/src/working.ts`](../core/src/working.ts), [`sources.ts`](../core/src/sources.ts), [`runtime/archive/`](../runtime/archive/) | Reads, `sft sources`, workspace records, backup export and restore. Check an older archive and a fresh project. | [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`backup.test.mjs`](../workspace/test/backup.test.mjs), [`workspace.test.mjs`](../workspace/test/workspace.test.mjs) |

Run [`sft sources`](records.md#check-knowledge-against-project-sources) with the changed paths to find explanations that depend on them. Recheck those explanations against the implementation. Update this table when a consumer moves or a new view starts using the same data.

- **A new tool:** its name in `layout.ts`, its texts in `texts/tools.ts`, a row in `tools.ts`. The adapters register every row; only a Claude Code test that calls it needs its arguments in `McpToolInputs` (`types/index.d.ts`).
- **A new settings key:** one row of `SETTING_KEYS` with the version it ships in; `shift_setup` shows it as new.
- **A new record file:** its name in `NAMES`; `readRecords` loads it and `savedFiles` selects its snapshot contents. Document the record in the guide and setup report.
- **A rule the model reads and a check enforces:** the text interpolates the constant the check uses, so they cannot drift; a section list is rendered from its constant, and a section without its description does not compile.
- **A new harness:** an adapter that fills `Store`, `GaugeKeeper`, `Loop` and `LetGoHarness`, registers `TOOLS`, and delivers the doctrine, hints and the message after a shift — see `docs/adapters.md` for the slots.

## Prompt cache checks

Run these checks whenever code changes how Shift builds or modifies a model request. This includes substitutions in templates, injected records, tool lists and schemas, changes to earlier messages, and hooks that restore or replace history. For shared code, check every host that uses it. Exercise each affected role in its own conversation.

**Preserve the request prefix within the same history.** Once a host has delivered a session block, leave it in place. Append changing values such as counts, reminders and record updates to new input. For example, when another editor renames a visible heading, append one notice and keep the original map intact.

1. **Capture four turns.** Use the candidate build in an isolated profile with a local model fixture. Capture the actual outgoing requests. Keep the model, role, permissions and settings fixed. Match tool results by call ID and exclude unrelated title and prediction requests.
2. **Verify the first request.** Check for a unique marker in the expected block and verify the role instructions. Put a second marker in a main-only rule and check that it is absent from the worker and child blocks. A shared server can ignore the role in its launch environment.
3. **Compare turns one and two.** Verify that the instructions, ordered tool definitions and any exposed cache key stay identical. The previous input must be an exact prefix of the next input, including whitespace, message order and tool results. Compare the fields as sent, without trimming or sorting.
4. **Trigger the changed code.** After turn two, edit a visible rule or mapped section externally, or trigger the substitution under test. On turn three, repeat the prefix comparison and verify the expected new value or notice in the appended input. On turn four, check the prefix again and verify that no second notice was appended. Earlier notices remain in the history.
5. **Exercise the affected history transitions.** Resume a saved conversation with its history intact and verify the same prefix. After a confirmed history replacement, check that the current role receives its permitted context once and use the first new request as the next baseline. A restart alone does not establish a new history.

Report the host, role, tested transition and result. For a mismatch, identify the first differing field. If the host itself varies a field, repeat the scenario on the previous build to isolate the cause. Fix unexpected prefix changes and add a regression test before merging. A rendered map or transcript alone cannot establish what the client sent. A stable prefix is a prerequisite for reuse. Actual cache hits require separate runtime measurements.

## Marketplace catalogs

One npm package serves all hosts. The two public indexes live in `iiiokojiadbi/agent-plugins` so installation avoids cloning the source history. The compatibility catalogs at this repository's root retain the old name `shift` and resolve the same npm package. For local development use [the generated catalogs under dist](development.md#other-development-installs).

- `.agents/plugins/marketplace.json` uses the catalog name `shift`.
- `.claude-plugin/marketplace.json` retains the existing catalog name and owner `iiiokojiadbi`.

Both public catalogs and the compatibility catalogs use this source.

```json
{
  "source": "npm",
  "package": "@iiiokojiadbi/shift"
}
```

Omitting the version makes the catalogs follow `latest`. Regular releases require no catalog edits. See [installation](install.md#codex) for the one-time catalog migration and host updates.

## Tests

- `core/test/` — all core logic under `bun test`, over an in-memory store (`memory.ts`: `memoryStore`, `memoryProject`) and one set of fixtures (`fixtures.ts`); runs in the pre-commit hook.
- `adapters/claude-code/tests/` — the plugin's wiring under `claude plugin test`: hooks, atoms, delivery. It imports nothing to test logic.
- `adapters/npm/test/` — pi and opencode wiring, shared storage and native records in temporary projects.
- `adapters/codex/test/` — native hooks and MCP, the source launcher, and end-to-end runs of the installed marketplace entry against a fixture model.
- `runtime/archive/test/` covers storage and upgrade behavior. `workspace/test/` covers independent CLI and web clients.
