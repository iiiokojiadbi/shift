# Where a change goes

- Storage boundaries
  - Working keys and private letters
  - Record projection
  - Archive format
  - Private backup
- Session input and delivery
  - Prompt assembly and history replacement
  - Context reminders
  - Built-in work rules
  - Board and case status
  - Startup after a shift
- Records and source checks
  - Shift names and project paths
  - Edits and change notices
  - Shared marks
  - Connections and skills
  - Stored records and source checks
- Document discovery and navigation
  - Heading identity and map labels
  - Visibility and startup limits
  - Manual paths and asset collections
  - Incremental map reads
  - Empty sources and deleted documents
  - Document reminders and shift preparation
- Private hints and review
  - Private hints, pins and review
  - Passage comparisons
- Workspace behavior
  - Workspace theme
  - Web archive lifetime
  - Context size reports
  - Visual editing
  - Workspace navigation, controls and case views
- Extending the core
  - Tool registration
  - Settings and their versions
  - Record names and snapshots
  - Shared rules and guide topics
  - New hosts

Pick the behavior you plan to change. Follow the same example through each consumer in the section. Check both the visible result and the underlying data. For example, two branches can each show `Refresh`. Opening either one must still select its own section.

Run [`sft sources`](source-checks.md#check-knowledge-against-project-sources) with the changed paths to find explanations that depend on them. Recheck those explanations against the implementation. Update this page when a consumer moves or a new view starts using the same data. See the [module reference](core-modules.md) for individual interfaces.

## Storage boundaries

### Working keys and private letters

SQLite stores each working record under `record:<name>`. A letter also has a session suffix derived from its channel. The [record store](../storage/records.mjs) returns only the active session’s letter. Follow the [key prefix](../storage/store.mjs) and test with two independent sessions.

### Record projection

The [core](../core/src/records/working.ts) projects working records into the reserved namespace used by map addresses and evidence. There is no filesystem fallback for an absent internal record. See [record names](records.md#layout) and [name resolution](../core/src/records/names.ts).

### Archive format

Change the [archive](../storage/store.mjs), [logical backup](../storage/backup/data.mjs) and [restore validation](../storage/backup/restore.mjs) together. Incompatible stores must remain untouched. Check the [upgrade guide](upgrade.md#upgrading-an-existing-project).

### Private backup

The [backup writer](../storage/backup/data.mjs) produces readable Markdown and keeps revision metadata separately. Verify [restore](../storage/backup/restore.mjs) with marks, creation receipts and source bindings as well as the records themselves. See [backup coverage](upgrade.md#private-memory-versions).

## Session input and delivery

### Prompt assembly and history replacement

Keep the complete revision check at [snapshot creation](../core/src/shift/flows.ts). Recovery uses the current board and the validated letter. [Native delivery](../core/src/shift/native.ts) rechecks both just before returning. For OpenCode, race the [first request after compaction](../adapters/npm/opencode/compactions.ts) against the end event in both standalone and shared servers. For inbox reminders, trace [admission](../adapters/npm/opencode/admission.ts) through [main offers](../adapters/npm/opencode/offers.ts) and [worker receipts](../adapters/npm/opencode/workers.ts).

**Start with** [Instruction profiles](../core/src/context/instructions.ts), [templates](../core/src/texts/), [session files](../core/src/context/session.ts), [tool definitions](../core/src/tools/registry.ts) and [delivery](../core/src/context/delivery.ts), [native snapshots](../core/src/shift/native.ts), [archive transactions](../storage/operations.mjs) and [explicit shifts](../core/src/shift/loop.ts).

Check the shared terms in main and worker instructions, `shift_start`, `shift_guide` and the context size report. The [workspace preview](../workspace/project.ts) uses `sessionDoctrine`, `renderWorkerContext` and `guideText` to show [instructions](../workspace/web/components/instructions.tsx) without starting a session or recording tool use. Follow the [prompt cache checks](prompt-cache-checks.md#prompt-cache-checks) through each affected [host adapter](adapters.md#slots), including worker and child requests. Keep the [profile setup](../scripts/host-checks/profiles.py), [terminal runs](../scripts/host-checks/run.py), [wire comparisons](../scripts/host-checks/wire.py) and [native tests](../adapters/codex/test/native.test.ts) aligned with each delivered role.

**Tests** — [Terms and levels](../core/test/tools.test.ts), [delivery](../core/test/delivery.test.ts), [request prefix on resume](../adapters/codex/test/native.test.ts), [hook composition](../adapters/claude-code/tests/shift.test.ts), [branch checkpoints](../adapters/npm/test/pi.test.ts), [revived tasks](../adapters/npm/test/omp.test.ts), [plugin reload](../adapters/npm/test/opencode.test.ts).

### Context reminders

**Start with** [Gauge and rules](../core/src/context/hint.ts), [readings](../core/src/types.ts) and [host measurements](adapters.md#slots).

Check the [status label](../core/src/texts/terms.ts), `shift_status`, prompt offers and tool results for main. A change to available tool actions also needs a review of the [saved session block version](../core/src/context/session.ts) and each adapter’s resume path. Check [retained branch reminders](../adapters/npm/reminders.ts) before and after a history replacement. The [terminal](../adapters/npm/tui.ts) and [server](../adapters/npm/server.ts) share [session reports](../adapters/npm/opencode/limits.ts). Check the [transcript reader](../adapters/codex/gauge.ts) and live token events against the same [save reminder rule](hints.md#the-rule). Compare the active input reserve with the [pi settings](../adapters/npm/index.ts), [OMP preparation marker](../adapters/npm/omp.ts) and [summary breakdown](../adapters/claude-code/hooks/hint.ts).

**Tests** — [Gauge](../core/test/gauge.test.ts), [transcript batches](../adapters/codex/test/gauge.test.ts), [terminal reports](../adapters/npm/test/opencode.test.ts) and the [installed package](../scripts/check-packed-npm.ts).

### Built-in work rules

**Start with** [Profile text](../core/src/texts/user.ts), [session files](../core/src/context/session.ts) and [decision budgets](../core/src/records/decision-budget.ts).

Compare Full and Full + Exp, the wait-only OMP tool schema, worker access on resume, `shift_start`, `shift_guide()` and the [read-only preview](../workspace/web/components/instructions.tsx). Count built-in rules once in instructions, never in user decisions or their change tracking.

**Tests** — [Role delivery](../core/test/tools.test.ts), [decision pages](../workspace/test/browser/decisions.test.mjs) and the [prompt cache checks](prompt-cache-checks.md).

### Board and case status

**Start with** [case summaries](../core/src/context/tasks.ts), [task snapshots](../storage/tasks.mjs) and [preparation](../core/src/shift/preparation.ts).

For `shift_tasks` check the [role guard](../core/src/tools/registry.ts), [archive dispatch](../storage/archive.mjs), [argument parser](../workspace/arguments.mjs) and [shared commands](../workspace/cases/commands.mjs). Exercise [case](../workspace/cases/cases.mjs) and [idea](../workspace/cases/ideas.mjs) revisions through the terminal, host and web. Test a reserved SQLite write lock, a worker and a Global session outside its archive folder in the [task](../workspace/test/tasks.test.mjs) and [stdio](../adapters/npm/test/host.test.ts) suites.

Keep the optional list outside [board revisions](../core/src/tools/shift-read.ts), [returned records](../core/src/shift/flows.ts) and saved letters. Measure it separately in the continuation. Check full, numbered and helper reads, unavailable stores and restoration after a status change.

**Tests** — [Working records](../adapters/npm/test/working-records.test.ts), [restoration](../core/test/flows.test.ts).

### Startup after a shift

**Start with** [Loop](../core/src/shift/loop.ts), [observations](../core/src/context/observations.ts) and [local context store](../storage/context.mjs).

The [history reader](../core/src/shift/about.ts) parses the single `after` field for both core recovery and storage. The [bundled helpers](../storage/documents/anchors.mjs) expose the same parser to the archive. Test invalid modes at acceptance, settlement and missed-letter selection.

For the first user input in a new main chat, trace `missedShift` from [prompt delivery](../core/src/context/delivery.ts) or the [installed hook](../adapters/codex/hooks/run.ts) to [history selection](../storage/operations.mjs). Check the priority of the chat’s own wait, an eligible letter in another chat and the status of an unfinished attempt. A status notice must never authorize `take`.

Keep full shift keys in the archive, cursors, links and delivery receipts. Use [shiftLabel and savedShiftId](../core/src/layout.ts) at the text and input boundaries. Check the [letter and hints](../core/src/texts/prompts.ts), [history list](../core/src/shift/history.ts), [history actions](../core/src/project/archive.ts), [queued continuation](../adapters/codex/handover.ts), [CLI](../workspace/cli/commands.mjs) and [workspace views](../workspace/project.ts). The [reader](../workspace/web/records.js), [size report](../workspace/web/sizes.tsx) and [reference picker](../workspace/web/composer/references.ts) display short IDs while requests keep the archive key.

Each adapter captures its prepared block and the Shift continuation before mixing in user input. Join separate events only for the same shift ID, original snapshot digest, host and session. The [web route](../workspace/server/routes.mjs) uses the [startup view](../workspace/project.ts). Keep archive reads available to the CLI and tools.

**Tests** — [Archive](../storage/test/archive.test.mjs), [browser](../workspace/test/browser/history.test.mjs) and each adapter's delivery tests for queued messages and retries.

## Records and source checks

### Shift names and project paths

**Start with** [Record names](../core/src/records/names.ts), [read selectors](../core/src/tools/shift-read.ts), [mapped reads](../core/src/documents/read.ts) and [edits](../core/src/records/editing.ts).

Resolve names before role and revision checks. The [CLI](../workspace/cli/commands.mjs) uses annotation IDs in text and JSON.

Project settings, snapshots and the working view use the current format only. Check [archive tests](../storage/test/archive.test.mjs) and [backup round trips](../workspace/test/backup.test.mjs).

Use [record labels](../workspace/web/record-labels.ts) for the reader, map, links, code search, size tree and activity log. Keep canonical keys for [working records](../core/src/records/working.ts), [history](../core/src/project/archive.ts), links and size targets. Check session tags, notices, batched reads, adapter schemas and [prepared instructions and files for both roles](../workspace/web/records.js). Check that copying numbered glossary reads and wrapped inline commands from the [reader](../workspace/web/components/reader.tsx) preserves their text.

**Tests** — [Working records](../adapters/npm/test/working-records.test.ts), [role restrictions](../core/test/tools.test.ts), [context views](../workspace/test/browser/history.test.mjs).

### Edits and change notices

**Start with** [`core/src/records/editing.ts`](../core/src/records/editing.ts), [`records/replacement.ts`](../core/src/records/replacement.ts), [`documents/edits.ts`](../core/src/documents/edits.ts), [`context/map-observer.ts`](../core/src/context/map-observer.ts), [worker changes](../core/src/context/changes.ts), [record changes](../core/src/context/record-changes.ts).

Check tool and web edits, CLI writes, author receipts and a second reader after resume. Compare the same [document changes](../core/src/context/document-changes.ts) in the main and worker views. Include repeated headings, a cancelled review and a move without edits. For [named record revisions](../core/src/records/revisions.ts), try an invalid value and a valid but stale one. Verify that drafts keep their original paths.

**Tests** — [`delivery.test.ts`](../core/test/delivery.test.ts), [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`decisions.test.mjs`](../workspace/test/browser/decisions.test.mjs).

### Shared marks

**Start with** [Checks and access](../core/src/records/annotations.ts), [publication](../storage/annotations.mjs), [evidence](../storage/sources.mjs), [backup](../storage/backup/data.mjs) and [restore](../storage/backup/restore.mjs).

Follow the [annotation reader](../core/src/records/annotation-reader.ts) and [working view](../core/src/records/working.ts) for permission checks, revision conflicts and selective reads. Test reads by ID and by name, the startup map, change notices and full shift snapshots. Check the bytes returned by the archive as well as the final text. For [batch reads](../core/src/tools/shift-read.ts), trace the [read operation](../core/src/tools/read-operation.ts) and compare [passage notices](../core/src/records/read-notice.ts) with individual reads. Check host access before grouping paths, count archive calls and test a private alias introduced after an earlier read.

Resolve glossary places against the internal record. The [CLI](../workspace/cli/commands.mjs) and `shift_read` share the visible rows and numeric continuation for place and review queries.

A failed [archive process](../storage/cli.mjs) can report a structured pre-write rejection. New marks receive an ID inside the write transaction. The same transaction records the creation receipt for exact retries. Preserve it across edits, deletion and backup. Check current state before repeating an uncertain edit or deletion. Check [description preparation](../storage/documents/annotations.mjs) and [write scope](../storage/documents/operations.mjs) separately from mark previews. Test two editors changing text and places between a read, preview and save. Check that both the tool and CLI compare the input revision before replacing a source list. A mark connects independently checked places. One place can belong to several marks. Keep separate review states, the ID sequence and lost selectors. Check the rendered map, notices and ordinary reads together.

**Tests** — [Shared marks](../adapters/npm/test/working-records.test.ts), [receipts and backup](../workspace/test/backup.test.mjs).

For [global chat annotations](knowledge.md#share-annotations-from-a-global-chat), follow the owner's [folder setting](../core/src/project/settings.ts) through the [store](../core/src/project/store.ts), [source selection](../core/src/records/chat.ts) and [reader](../core/src/records/annotation-reader.ts). Check the [map cursor](../core/src/context/map-reads.ts), [named reads](../core/src/tools/read-operation.ts), [graph](../core/src/records/graph.ts) and [CLI](../workspace/cli/commands.mjs) with identical local and chat numbers. Only the index and requested annotation projections can reach the other archive. Verify a restricted place, the absence of chat records in a project snapshot, and the configured folder in [client requests](prompt-cache-checks.md).

### Connections and skills

**Start with** [Annotation storage](../storage/annotations.mjs), [connections](../storage/sources.mjs), [place identity and evidence](../storage/places.mjs), [graph projection](../core/src/records/graph.ts), [skill access](../core/src/records/skills.ts), [delivery and replay](../core/src/records/skill-delivery.ts) and [skill files](../storage/skills.mjs).

Check both directions, including the one-way effect of losing access to a single place. Verify local and global annotations across two projects and a cold directory. Check the [assembled skill section](adapter-pi.md#context-and-tool-visibility), [branch receipts](adapter-omp.md#roles-and-tool-access) and skill activation hooks before giving the core a file.

For the owner view, trace the local installation index in [skill storage](../storage/skills.mjs) through the [workspace reader](../workspace/project.ts) and [skills route](../workspace/server/routes.mjs). Check both scopes, the selected revision and the loss of one target. Keep the owner index separate from the client’s list.

The host supplies the visible files and the last receipt from this branch. Check that an unaccepted offer remains eligible, a hidden place suppresses the entire row and a longer batch leaves each omitted update for a later input. A change of skill access invalidates the working view.

**Tests** — [Annotations and graph](../adapters/npm/test/unified-annotations.test.ts), [working records](../adapters/npm/test/working-records.test.ts), [browser navigation](../workspace/test/browser/knowledge.test.mjs), [backup](../workspace/test/backup.test.mjs), [role instructions](../core/test/tools.test.ts), [pi](../adapters/npm/test/pi.test.ts) and [OMP](../adapters/npm/test/omp.test.ts).

### Stored records and source checks

Compare the shared [source queue](../core/src/records/sources.ts) in [shift preparation](../core/src/shift/preparation.ts), [paged reads](../core/src/records/source-map.ts) and the [CLI](../workspace/cli/commands.mjs). Include a working bookmark, a broken route and a written claim that lost its last supporting source.

For grouped warnings, follow [source observations](../core/src/records/sources.ts) and [notice text](../core/src/texts/suggestions.ts) to the main and worker delivery paths. Check that [pending bindings](../core/src/records/source-map.ts) expose only visible claims and lead to the same maps as a direct read.

**Start with** [`core/src/records/working.ts`](../core/src/records/working.ts), [`records/sources.ts`](../core/src/records/sources.ts), [source map](../core/src/records/source-map.ts), [place overlap](../core/src/records/places.ts), [`storage/`](../storage/).

Explicit reads, source search and excerpts, preview and confirmation through `bind` and `label`, [source evidence](../storage/sources.mjs), shared mark previews, internal glossary checks under the source write lock, `sft sources --focus`, [code map and previews](../workspace/web/components/code.tsx), [document responses](../workspace/server/routes.mjs), backup export and restore. Check an older archive and a fresh project. Check that a metadata edit preserves the original time and evidence. With one changed dependency even a matching selection must lose its verified excerpt.

**Tests** — [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`backup.test.mjs`](../workspace/test/backup.test.mjs), [`workspace.test.mjs`](../workspace/test/workspace.test.mjs).

## Document discovery and navigation

### Heading identity and map labels

**Start with** [`core/src/markdown.ts`](../core/src/markdown.ts), [`documents/shadow.ts`](../core/src/documents/shadow.ts), [map format](../core/src/documents/map-format.ts), [projection](../core/src/documents/map-render.ts).

Agent map in [`documents/address-map.ts`](../core/src/documents/address-map.ts), `doc_outline` and `shift_read`. The [web map](../workspace/web/records.js) and [plain `sft map`](../workspace/cli/commands.mjs) share [`workspace/navigation.ts`](../workspace/navigation.ts). In the size preview, [pair visible document rows](../workspace/project.ts) with the file numbers from the same projection. Resolve [document addresses](../workspace/record-edit.ts) under the selected role. Give the [editor](../workspace/web/components/reader.tsx) the exact range and the worker only the requested text. Keep full paths for JSON, the [reference picker](../workspace/web/composer/references.ts) and saved links.

**Tests** — [`shadow.test.ts`](../core/test/shadow.test.ts), [`web.test.ts`](../workspace/test/web.test.ts), [`backup.test.mjs`](../workspace/test/backup.test.mjs), [`knowledge.test.mjs`](../workspace/test/browser/knowledge.test.mjs), [`sizes.test.mjs`](../workspace/test/browser/sizes.test.mjs).

### Visibility and startup limits

**Start with** [Visibility](../core/src/documents/access.ts), [index](../core/src/documents/scan.ts), [`documents/startup-map.ts`](../core/src/documents/startup-map.ts), [`context/session.ts`](../core/src/context/session.ts).

Compare `sft map --startup` with the [role snapshot](../core/src/context/session.ts). Cross-check the Home canvas, size preview, `shift_read` and full map after folding or hiding a file. Compare the complete list at the byte boundary with exact token counts in the size report. Include [annotation captions](../core/src/records/annotations.ts), manual paths and asset groups from the [map layout](../core/src/documents/map-layout.ts). Check a map with no document sources, a folder with relative names and a large set of marks under a small token budget.

**Tests** — [`tools.test.ts`](../core/test/tools.test.ts), [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`workspace.test.mjs`](../workspace/test/workspace.test.mjs).

### Manual paths and asset collections

**Start with** [Inventory and visibility](../core/src/documents/entries.ts), [private labels](../storage/map-entries.mjs) and [map layout](../core/src/documents/map-layout.ts).

Main prepares a revision for one path. Group only assets discovered by [Shadow Docs](../core/src/documents/scan.ts). Share the same classification across the map, [folder outline](../core/src/documents/read.ts) and preparation. Resolve the closest collection before counting individual exceptions. Keep folder totals independent of document pagination and expand relative exception names for map cursors. Keep omitted members in the map cursor for targeted reads. Check [shift preparation](../core/src/shift/preparation.ts), [workspace navigation](../workspace/navigation.ts), CLI and private backup.

**Tests** — [Working records](../adapters/npm/test/working-records.test.ts), [backup and CLI](../workspace/test/backup.test.mjs), [web links](../workspace/test/web.test.ts).

### Incremental map reads

**Start with** [Map cursor](../core/src/context/map-reads.ts), [session snapshot](../core/src/context/session.ts), [reads](../core/src/tools/shift-read.ts) and the main and worker checkpoints in each adapter.

Compare the full projection from the same startup render with the visible rows. Omitted outlines keep their fingerprints. Track budget omissions separately so an unchanged refresh stays quiet. Pass collection membership from the [map layout](../core/src/documents/map-layout.ts) to the reader. Choose between a list and a summary before advancing the cursor. Remember which collections covered nested files so a loose count in the parent folder cannot absorb their removals. Preserve the fingerprints and omitted keys independently of notice delivery. Start over on history replacement.

**Tests** — [Collection changes](../core/test/map-reads.test.ts) and [partial reads](../adapters/npm/test/working-records.test.ts).

### Empty sources and deleted documents

**Start with** [Full observations](../core/src/documents/scan.ts), [cache](../storage/documents/cache.mjs), [checkout checks](../storage/documents/checkout.mjs).

Compare main and worker maps with the CLI and workspace. Check an empty root, a missing file, a changed checkout and a concurrent restore. Keep partial reads and preparation free of cleanup.

**Tests** — [Shadow Docs](../core/test/shadow.test.ts), [session observations](../adapters/npm/test/working-records.test.ts), [archive races](../storage/test/documents.test.mjs).

### Document reminders and shift preparation

**Start with** [Suggestions](../core/src/context/suggestions.ts), [preparation](../core/src/shift/preparation.ts), [existing addresses](../core/src/documents/addresses.ts).

Check direct and batched reads, own writes, fresh review warnings and [host checkpoints](adapters.md#slots). Compare the guide, manual checklist and threshold reading without accepting a shift.

**Tests** — [Delivery](../core/test/delivery.test.ts), [tool levels](../core/test/tools.test.ts), [source changes](../adapters/npm/test/working-records.test.ts), [OMP](../adapters/npm/test/omp.test.ts).

## Private hints and review

### Private hints, pins and review

**Start with** [`core/src/documents/edits.ts`](../core/src/documents/edits.ts), [`storage/documents/anchors.mjs`](../storage/documents/anchors.mjs), [annotations](../storage/documents/annotations.mjs) and [document operations](../storage/documents/operations.mjs).

`shift_record` [prepares source ranges](document-hints.md#private-hints-and-virtual-sections) before naming or pinning a passage. A file description only needs the path and a prepared revision. Test a stale preparation and an unread sibling. Check manual `sft docs confirm` separately. [Navigation](../workspace/navigation.ts) keeps file line numbers for excerpts. [The reader](../workspace/web/components/reader.tsx) pairs the saved text with its [annotations](../workspace/web/components/annotations.tsx). Check a moved passage, a draft and a changed passage. Toggle notes and check that the [reading column](../workspace/web/components/reader.module.css) stays in place.

**Tests** — [`storage/test/documents.test.mjs`](../storage/test/documents.test.mjs), [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`annotations.test.mjs`](../workspace/test/browser/annotations.test.mjs).

### Passage comparisons

**Start with** [`storage/documents/anchors.mjs`](../storage/documents/anchors.mjs) and [`storage/documents/comparison.mjs`](../storage/documents/comparison.mjs).

`shift_record` inspection and [CLI review](../workspace/cli/commands.mjs) show [review clues](document-hints.md#review-a-changed-hint) from saved fingerprints. Check literal search against visible pending advice. [Short address mentions](../workspace/hint-mentions.ts) search the full visible hint index and resolve the target with the shared reader. Keep candidate mentions separate from saved links and source bindings. Only [explicit comparisons](../workspace/project.ts) with the original file measure edits. Verification requires reading the current text and checking each selected range.

**Tests** — [`storage/test/documents.test.mjs`](../storage/test/documents.test.mjs), [`working-records.test.ts`](../adapters/npm/test/working-records.test.ts), [`backup.test.mjs`](../workspace/test/backup.test.mjs).

## Workspace behavior

### Workspace theme

**Start with** [Defaults](../workspace/settings.ts), [initial theme](../workspace/web/start.js), [header controls](../workspace/web/main.js) and [colors](../workspace/web/tokens.css).

Check the [page](../workspace/index.html) before settings arrive, then switch projects from the [header](../workspace/web/components/navigation.tsx). Compare the workspace root and an explicit project URL. Check settings, case editors, source previews and confirmations against the paper colors in both themes. The [browser build](../scripts/build-web.mjs) keeps the early theme and the application in one script so running servers can serve it.

**Tests** — [Browser tests](../workspace/test/browser/navigation.test.mjs) for the initial frame, saved preferences, language and the transition from Home to full views.

### Web archive lifetime

**Start with** [Lifecycle](../workspace/server/lifecycle.mjs), [request queue](../workspace/server/archive.mjs) and [worker](../workspace/server/archive-worker.mjs).

Pass the web transport through [routes](../workspace/server/routes.mjs) to [project views](../workspace/project.ts), including context history. Check concurrent reads across projects, database replacement and recovery after a lost reply. Keep both modules in the [package inventory](../scripts/workspace-files.ts).

**Tests** — [Archive process tests](../workspace/test/archive.test.mjs) and [installed package check](../scripts/check-packed-npm.ts).

### Context size reports

**Start with** [Measurement](../core/src/context/sizes.ts), [project view](../workspace/project.ts) and [browser requests](../workspace/web/ui.js).

Check `shift_sizes` and the [size view](../workspace/web/sizes.tsx). Keep reports separate by project and role. A save in the same tab invalidates pending counts for both roles.

The [project header](../workspace/web/view-header.js) opens Context size and the [activity timeline](../workspace/web/journal.tsx) outside the six Home sections. Check the return to the selected tab and item, including after a role switch or a visit to a log entry. A log refresh must preserve the search and the session selected by host, role and ID.

**Tests** — [Browser tests](../workspace/test/browser/sizes.test.mjs) for delayed responses, navigation, saves and retries.

### Visual editing

**Start with** [Shared editor](../workspace/web/composer/editor.ts), [Markdown blocks](../workspace/web/composer/document.ts) and [commands](../workspace/web/composer/commands.ts).

[Text fields](../workspace/web/composer/visual.tsx) in documents, decisions, cases, comments and ideas. [Case lists](../workspace/web/case-list-editor.tsx) restrict row structure and commands. Keep the same paste, selection, lock and disposal behavior. Check the first key after clicking at the stored caret position. The browser needs a selection even when the editor position did not change.

**Tests** — [Web tests](../workspace/test/web.test.ts) and [browser tests](../workspace/test/browser/editor.test.mjs) for paste, undo, focus timing, protected blocks and list rows.

### Workspace navigation, controls and case views

**Start with** [Project views](../workspace/web/main.js), [navigation and refresh](../workspace/web/view-lifecycle.js), [board](../workspace/web/board.tsx), [controls](../workspace/web/components/controls.tsx), [layout](../workspace/web/layout.css).

The [Home canvas](../workspace/web/home.tsx) uses the same [map rows](../workspace/navigation.ts) as the full project map. Check [section lists and selected reads](../workspace/web/home-sections.ts) against the [horizontal tabs and preview](../workspace/web/home-browser.tsx). Keep document paths and shift keys intact. Check both edges of the overview, the bottom toolbar, late replies and the return from a tab. Check the [project selector](../workspace/web/components/navigation.tsx), local view controls and [shared scrolling](../workspace/web/home.module.css) at desktop and phone widths. Keep scrolling text clear of the column headings and dock at each zoom level. Compare [illustrations](../workspace/web/home-art.tsx) and the [shared palette](../workspace/web/tokens.css) in both themes. [Home tests](../workspace/test/browser/home.test.mjs) start with a fresh tab. Exercise the board separately with a remembered section.

Follow the arrow on each heading through the [view header](../workspace/web/view-header.js) to a full page. Check the project controls, active marker and return position as the available width changes. In both themes, compare the [map links](../workspace/web/records.js), a linked annotation and an editable document with the canvas preview. All use the [reader](../workspace/web/components/reader.tsx) and [reading styles](../workspace/web/components/reader.module.css).

For shift rows, trace [main tool calls](../core/src/tools/registry.ts) to [transactional counts](../storage/activity.mjs) and the [snapshot boundary](../storage/operations.mjs). Compare [archive tests](../storage/test/archive.test.mjs) with [tool writes](../adapters/npm/test/unified-annotations.test.ts). Check [window details and skill filters](../workspace/web/retro.tsx) on the canvas and in the list. Include an older shift, a quiet window, a failed skill request and a retry.

The [viewport](../workspace/web/home-viewport.tsx) owns panning, zoom and the shared scroll position. The overview can stop between columns. Keep horizontal scroll snapping on the open section track only. Compare a click, an immediate drag and a stationary hold on the same row. Pause the clock to verify that movement alone starts the drag, then advance it to catch a second grab from a pending timer.

The [list renderer](../workspace/web/components/windowed-list.tsx) measures each column independently with TanStack Virtual Core. Keep the headings outside the measured rows. Only the settled tab should fetch a preview. Use the [canvas tests](../workspace/test/browser/canvas.test.mjs) to check intermediate frames, focus across a refresh, zoom and the last row on a phone.

Compare the Home board, standalone board, list and archive with [shared filters](../workspace/visibility.mjs) and [board styles](../workspace/web/board.css). Check that a move, a save and a late poll keep the overview and board in sync. Check the list and [idea search](../workspace/web/ideas.module.css) with and without room for actions beside the page. Test the [case editor](../workspace/web/editor.tsx) from the overview and both boards. Check a drag and a keyboard status change in [case properties](../workspace/web/properties.tsx), including the phone switch. Follow a file from the canvas into the editor and back. Try switching projects with an unsaved draft.

**Tests** — [View lifecycle tests](../workspace/test/view-lifecycle.test.mjs) and [browser tests](../workspace/test/browser/board.test.mjs) for delayed replies, counts, keyboard focus, blocked project switches and larger text. Compare [workspace screenshots](development.md#workspace-design-review).

## Extending the core

### Tool registration

Define the name in [`layout.ts`](../core/src/layout.ts), the text in [`texts/tools.ts`](../core/src/texts/tools.ts) and a row in [`tools/registry.ts`](../core/src/tools/registry.ts). Check the adapter registrations. Keep `McpToolInputs` in [the test declarations](../adapters/claude-code/types/index.d.ts) up to date for calls in plugin tests. Check discovery and execution for each role. Check the [MCP launch environment](../adapters/codex/plugin/mcp-servers.json) against the [hook and server checks](../adapters/codex/host.ts) when worker access differs between instructions and calls.

### Settings and their versions

Add the key and its introduction version to [`SETTING_KEYS`](../core/src/project/settings.ts). The [setup report](../core/src/tools/setup.ts) uses this table to identify new settings.

### Record names and snapshots

Register a fixed logical name in [`NAMES`](../core/src/layout.ts). Check [name validation](../core/src/records/names.ts), [storage](../storage/records.mjs), role access, backup and restore. [`readRecords`](../core/src/project/store.ts) loads the record and [`savedFiles`](../core/src/project/archive.ts) selects snapshot contents. Document it in the guide and setup report.

### Shared rules and guide topics

Interpolate the same constant that validation uses into the instructions. Keep descriptions for every [guide section](../core/src/texts/tools.ts) in the [instruction preview](../workspace/web/components/instructions.tsx). The type check catches a missing topic.

### New hosts

For external clients follow the [stdio contract](stdio.md) from [input framing](../adapters/npm/host.ts) through [role and project selection](../adapters/npm/host/session.ts) to [history confirmation](../adapters/npm/host/transition.ts). Check [process recovery](../adapters/npm/test/host.test.ts) with the package check below.

For a coordinator reading another project, trace the [read-only report](../adapters/npm/host/project.ts) to the [open cases and owner questions](../storage/tasks.mjs) and the [checklist parser](../workspace/criteria.mjs). Check the Global scope and target profile separately. A report reads shift descriptions without claiming delivery.

Follow [product assembly](../scripts/pack-npm.ts) through [shared readers](../scripts/build-readers.ts), [the Node store](../storage/node.ts), [web discovery](../workspace/cli/web.mjs) and the [server](../workspace/server/lifecycle.mjs). Verify a plugin without a browser, a standalone runtime without other adapters, and the web package beside the CLI. Check [verification selection](../scripts/check-plan.ts) when a file gains a new consumer.

Keep command entries and modules loaded by URL in [Knip](../knip.json). Update the [package inventory](../scripts/workspace-files.ts) and [npm files](../adapters/npm/package.json) when adding entry points. [Assembly](../scripts/pack-npm.ts) and the [installed package check](../scripts/check-packed-npm.ts) validate [relative imports](../scripts/package-imports.ts) inside the package.

For a new harness or launch mode, follow the [host adapter checklist](adding-a-host.md). Register only the modules supported by the active session.
