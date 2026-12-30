# Architecture

- Core and adapters
  - Storage and case reads
  - Workspace processes
  - Adapter responsibilities
- The core's modules
- How a shift runs
- Where a change goes
- Prompt cache checks
- Marketplace catalogs
- Tests

The core owns shared behavior. Adapters connect it to host events and capabilities. Start with [the implementation map](change-map.md) to trace a change through its readers and tests.

## Core and adapters

Host adapters and the workspace CLI send JSON archive requests to the bundled Bun entry in `archive/cli.mjs`. SQLite holds versioned records, saved shifts and pending letters. The optional case board and web server live in `workspace/`. Registered projects keep a separate bounded context database. When a host identifies the caller, the shared `shift_read` implementation records the successful tool result there. Browser document views call the mapped-file reader directly. [Workspace guide](workspace.md)

In `context.db`, each new event references an immutable body by the SHA-256 digest of its serialized content. A write retains events by their logical size and removes unreferenced bodies in the same transaction. The reader still resolves older bodies by event ID. These [activity and context limits](workspace-context.md#session-context-and-activity) apply independently of the saved shift archive.

The host supplies capabilities. The caller's verified role and [client profile](workflow.md#client-profiles) limit the capabilities available to that session. The bundled adapters ship together. Shift Web is an optional installation. External integrations can start [sft-host](stdio.md), which calls the same archive module in its Bun process and keeps usage counts in memory by default. Use `registerShift` from `core/src/tools/adapter.ts` to bind the current caller to a prefix of these modules.

| Last module supplied | Profile | Host responsibilities |
|---|---|---|
| `knowledge` | Sub | Supply a verified role and a project loader. Deliver shared context. Opt into read tools and change notices independently. Pass `editShared` only for a standalone worker with a [named OMP grant](workflow.md#named-omp-workers) or verified worker terminal. |
| `memory` | Full | Supply status, the main session block and reminders. Report installed histories and deliver recovery context on existing requests. |
| `shift` | Full + Exp | Supply the loop, session ID and clock. Observe turn completion, confirm replacement and deliver the letter on the next admitted turn. Expose continuation only on supported hosts. |

For a context-only integration the complete registration is `registerShift({ knowledge: { role, project } })`. Use `context()` for a fresh block after startup or history replacement. Pass the last accepted `memory` to `context(memory)` to keep the existing block and obtain a separate notice. A host keeping only a watch can pass that watch and decide from its transcript whether to insert the fresh block. With `tools: true`, register the rows from `tools()` and route calls through `run(tool, args)`. With `notifyChanges: true`, advance the watch after the host accepts the update. See the OMP adapter for a host that can supply any prefix.

A worker always uses at most Knowledge. An unverified caller receives no block or tools. Knowledge reads and restricted worker edits never initialize main ports. Check the caller and every requested name or path, including batch members. Record edits share the same revision and validation checks as main. Only a shift or a request to take a missed letter needs the loop. An adapter reports a support level for the active main session. The core uses it for tool visibility, allowed actions, instructions, the `shift_status` label and size estimates. Full + Exp accepts user-requested `after: "wait"`. Main may also choose `after: "continue"` between stages where the adapter supports it. OMP remains wait-only. Enforce access on every call even when a host shares its catalog across sessions.

### Storage and case reads

The bundled archive returns an `entries` array inside each `list` result, including an empty history. A delivery lookup returns an object with the waiting ID and any applicable notice or saved entry. A mismatched reply stops the read. Annotation and source edits share a [publication step](../storage/archive.mjs) that checks the project directory before and after opening the writer. The individual plans recheck their evidence and revisions in the transaction.

Each existing store maps its keys and values to an independent SQLite file. The `entries` table uses binary text key order for prefix scans and encodes unsigned 64-bit counters losslessly, including nested values. The `generation` table advances with data changes. Read operations use a stable snapshot. Writers acquire `BEGIN IMMEDIATE` before checking a revision and commit the update and its Git queue entry together. The Git publisher uses a separate SQLite lock file during asynchronous work. Host-owned databases stay outside this protocol.

The main session samples [task counts](workflow.md#what-carries-forward) through the bundled runtime when preparing a new context. If a request has already used the original counts, a waiting letter carries fresh counts alongside the letter. The earlier block stays intact. The runtime reads the case and idea stores independently in read-only mode and returns four numbers. Missing stores count as empty. A failed read omits the line and leaves the shift available. Workers and native children skip the lookup.

An explicit [case read](project-memory.md#board-and-project-tasks) uses `core/src/tools/shift-read.ts`, `core/src/context/tasks.ts` and the read-only `case-read` operation in `storage/archive.mjs`. It opens only the case store for the requested snapshot. Reads cannot create cards or return an edit revision. The CLI checks helper launch evidence before dispatching case and idea writes. The main-only `shift_tasks` tool binds its commands to the host project. It never launches a shell.

### Workspace processes

The workspace CLI and HTTP routes use `workspace/project.ts` to load one project per operation and pass it to the record readers. The CLI can discover a project above its working directory. The server checks the exact registered root and its UUID on every project request, including conditional reads.

- `workspace/cli.mjs` is the executable. The CLI shares [argument parsing](../workspace/arguments.mjs) and [task commands](../workspace/cases/commands.mjs) with the agent. The same command table supplies the argument counts and help text. The browser and CLI use `case-list.ts` and `markdown-source.ts` to agree on item numbers. Only item commands load the separate Markdown bundle in `cases/case-list.mjs`. The browser and CLI share case filters in `visibility.mjs` and write through the same storage modules.
- `record-edit.ts` binds each edit to the resolved project path and content revision. Mapped documents use the same revision and writer lock as the editing tool. User rules and knowledge retain their record validators. The store checks archived revisions in the write transaction. The map and retained snapshots have no write route.
- `workspace/storage/` holds the catalog and write queue. Cases and ideas use separate stores. [Read snapshots](../storage/tasks.mjs) keep the generation and rows together without taking a writer lock or preparing a backup. Each write checks the current revision and updates the backup queue in the same transaction.
- `server/lifecycle.mjs` starts the idle timer when the last request finishes. [Visible tabs](workspace.md#open-a-project) keep the loopback server running. `server/routes.mjs` checks the origin and handles conditional reads. A board tag uses the case store revision. The context list and journal share a tag derived from the returned metadata so replacing the store at the same revision still refreshes the list.
- [The web archive](../workspace/server/archive.mjs) starts [one child](../workspace/server/archive-worker.mjs) on demand. Tabs and projects share the tokenizer. Each operation carries the registered root and UUID. The child checks that pair again, calls the same archive runtime as the CLI and closes database handles before replying. The server handles case, idea and backup routes separately.
- The server sends one archive operation at a time in arrival order. It allows 64 waiting operations, 64 MiB of outstanding request data and 64 MiB per reply. The 150-second deadline includes time in the queue. Disconnecting a reader cancels its queued calls. A timeout during execution stops the child. Only unsent calls can move to a new child because a write may have committed before its reply was lost.
- The child requests garbage collection above 192 MiB of resident memory. If the reported resident size still exceeds 256 MiB, the server retires the child after receiving its reply. A single operation can peak above that threshold. Server shutdown closes the queue and stops the child. The child also exits on IPC disconnect.
- `workspace/settings.ts` validates each optional TOML file with Zod before merging workspace defaults, user settings and project fields. The CLI and HTTP API share the resolver. The independent schema and the mapping from configuration IDs to stored statuses are described in [workspace settings](workspace.md#configure-the-workspace).
- `web/` owns the browser views. The [view lifecycle](../workspace/web/view-lifecycle.js) checks the current draft before loading and again before replacing the mounted view. Only the latest navigation can replace it. Hiding a tab cancels its poll but preserves an explicit reload after a save. The three case views share one Solid toolbar. Switching projects replaces case data and resets filters because IDs and revisions are local to each project. Locale changes update Solid components and text labels in the existing DOM without reloading the view. Case links and the selected card load in one transaction. Case fields save as a patch, while comments save separately. In `web/composer/`, Solid mounts Tiptap directly. The document adapter splits Markdown at top-level source positions and caches unchanged source by ProseMirror node. Read-only nodes preserve unsupported Markdown and show a safe rendering or a label. Only Markdown crosses the workspace API. The browser builds commands from one list for both the block menu and slash input. Each idea and its points share a revision in a separate database. The Ideas page sends only changed groups and applies them in one SQLite transaction so a conflict leaves every group intact. UI SDK controls and the standard theme live behind local components and shared CSS tokens. Vite bundles the client and its i18next catalogs at build time. The server and agent hosts do not need a Vite process. The editor and board projection share the checklist parser in `workspace/criteria.mjs`. The release inventory in `scripts/workspace-files.ts` includes the nested Node modules and the generated browser bundle.

### Adapter responsibilities

All adapters and the workspace import the same pure TypeScript modules from `core/src/`. The [storage layer](../storage/) owns the SQLite files for records, saved shifts, annotations and local observations. Its `documents/` directory handles checked file access and its `backup/` directory handles publication and restore. The [workspace stores](../workspace/storage/) keep cases, ideas and the project catalog separate from the shift history. A plugin must be self-contained, so `scripts/pack-npm.ts` assembles both the local plugin and the release from these sources. The plugin contains the TypeScript tree under `core/`, the CLI, task operations and stdio host. The private runtime build omits host adapters. The web build includes the server and assets with its own project readers. Only [web discovery](../workspace/cli/web.mjs) connects the CLI to that package. The build copies the storage modules to `archive/` so callers can keep using `archive/cli.mjs` and `archive/archive.mjs`. Hook modules retain their declarations for static inspection and import `../core/`. The executable runtime and the workspace project reader each bundle the modules they use. Generated files stay out of Git.

Each adapter handles the following host-specific operations.
- where its live state and delivery receipts live, described in [adapter slots](adapters.md#slots);
- measuring history usage, the window and the automatic threshold when available;
- reporting installed history replacements and, for explicit shifts, requesting one and preserving user input,
- delivering text: the doctrine, a hint, the message after a shift, the user's rows;
- registering the core's tools and the commands: `/unshift`; `/shift` — the user's word to shift now, a turn of its own after the one in flight with the words typed after it (`SHIFT_NOW`); and `/shift-tasks` for the Shift board commands.

Host adapters establish the role before delivering main context or dispatching tools. `startupRole` in `project/role.ts` combines native child identity, a saved worker role and evidence from launchers. The adapter supplies a `StartupRolePort` for the host's launch environment and time-limited process execution. Shared services read the local client file but omit launcher evidence and environment overrides because those identify the service process.

For a host that identifies a standalone agent at startup, `clientPolicy` matches the host's own role table. `agentAccess` applies child restrictions, the client profile and any explicit role before checking the launcher for edit permission. Keep host-specific startup ordering and delivery in the adapter.

To integrate another orchestrator, add a source to `startupSources` in the core. Return `undefined` when that orchestrator is absent, `worker` or `main` for a verified launch, and `unverified` when present evidence cannot be resolved. Any verified worker takes precedence. An unresolved launch cannot acquire main privileges. For hosts that require literal declarations of environment variables or executable names, add the new source’s capabilities to the adapter as well. The same tool checks and per-chat persistence apply across launchers. `mayUseShiftTool` checks the caller before the tool table loads the project, including calls through a shared catalog.

## The core's modules

[Find the module that owns a data structure or operation](core-modules.md#the-cores-modules).

## How a shift runs

For normal work, the host decides when to replace history. A summary in progress, a restart or a smaller token count cannot establish a replacement. The adapter reports an installed boundary for a verified main session to [nativeShift](../core/src/shift/native.ts). The archive checks working revisions inside the write transaction. It completes a snapshot without creating a pending wait or acknowledging delivery. Repeating the same boundary or retaining the same letter revision does not create another snapshot.

At the next eligible prompt, `nativeContext` checks the project, letter channel, delivery channel and revision. A final archive read checks the saved board, current private letter and newer activity before including the letter. Recovery reads the current board directly. An unrelated article edit cannot invalidate a letter after the shift is saved. A stale snapshot gives way to a read reminder. A tool result can suggest a read while leaving the snapshot available for a prompt. A manual restore can open an archived snapshot independently. No part of this path starts a turn.

Both explicit actions share preparation, replacement and letter delivery. The [adapter](adapters.md#slots) determines whether a main agent can request continuation.

```mermaid
sequenceDiagram
  participant A as Agent
  participant H as Adapter
  participant L as Shift loop
  participant F as Archive
  A->>H: shift(after, review)
  H->>F: Check and save the pending snapshot
  H->>L: Hold the accepted request
  A-->>H: Finish the turn
  H->>L: afterTurn
  L->>H: Request replacement with Hold
  H-->>L: Report replacement evidence
  L->>F: Complete and protect the letter
  alt wait or user input already arriving
    H->>A: Supply the letter with user input
  else continue
    H->>A: Request one turn with the matching letter
  end
  H->>F: Confirm matching delivery
```

The separate [preparation](concept.md#the-loop) call stops at the tool table. It needs neither a working letter nor access to the host's shift loop.

The diagram shows a successful shift. `afterTurn` claims the accepted ID and starts tracking user input in one update. Only a matching attempt can release that input. The adapter identifies the active session and supplies evidence. The core decides what to do next.

- **Replaced** means the host confirmed a new history. For hosts with separate request and event channels, success requires both in either order. Measurements are optional.
- **Refused** means the host explicitly declined the operation. An aborted turn also leaves history intact. Shift records the failure and tells the user.
- **Unknown** means Shift could not establish what happened, for example after a disconnect. It protects the snapshot as `unsettled` with an unconfirmed result, holds any captured input for recovery and starts no automatic turn. A confirmed replacement followed by a settlement failure has its own result in the same protected state.

A host that can take input back uses `holdOwner` to preserve the text and attachments together. A prompt hook that can wait uses `awaitShift` to carry the letter on the user's turn. A durable hook can park a wait before settlement through `parkWait`. After a confirmed `continue`, the adapter can use `deliverInput` to start one turn. An incoming prompt takes the letter instead, or joins it with any attachments. A refused or lost submission leaves the letter available for recovery. Confirm admission of the matching offer before clearing its wait.

The [input parser](../core/src/tools/input.ts) takes only the outcome and review for a submission. The adapter checks the fixed working letter path. For a shift using the chat’s private working letter, acceptance binds the snapshot to that letter’s channel, revision and content hash. Delivery may use a different key, for example after a branch change. When preparing the return message, the archive compares the snapshot with the current private letter while listing earlier shifts. A different content hash on the same channel prompts the agent to read its working letter. The response carries only the comparison result. A different channel, shared fallback or missing source gives no evidence of an edit.

Only a matching wait acknowledgement advances the channel’s comparison baseline. Use the accepted version even if the agent edited its working letter in the meantime. The baseline survives history rotation. See [unassisted recovery](hints.md#the-rule).

## Where a change goes

[Follow a change across the core, hosts, CLI and browser](change-map.md#where-a-change-goes). Check the behavior in every affected view.

## Prompt cache checks

[Compare actual requests across edits, resume and replacement](prompt-cache-checks.md#prompt-cache-checks).

## Marketplace catalogs

The package ships the [root README](../README.md). The [packaging script](../scripts/pack-npm.ts) rewrites relative links to point at the packaged commit. When changing the product description, compare both root READMEs, the npm and plugin manifests, the catalog entries that carry a description and the repository About text. The README in the adapter directory is for source readers.

One npm package serves the bundled hosts. The optional web package has its own version and web API. The two public indexes live in `iiiokojiadbi/agent-plugins` so installation avoids cloning the source history. The compatibility catalogs at this repository's root retain the old name `shift` and resolve the same npm package. For local development use [the generated catalogs under dist](development.md#other-development-installs).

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

See [Development and testing](development.md#tests) for coverage, fixtures and commands. For a particular behavior use the [implementation map](change-map.md).
