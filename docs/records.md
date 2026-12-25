# Project records and settings

- Layout
- Private memory versions
- Starting a project
- Upgrading an existing project
  - Review the project first
  - Upgrade the archive
  - Update the installed plugin
  - Choose the glossary location
  - Migrate loose legacy records
  - Verify and continue
- Board and project tasks
- USER.md, GLOSSARY.md, SHIFT.md
- Knowledge and where it goes
- Check knowledge against project sources
- Shared annotations
- Refresh the map
- Settings
  - Documentation sources and modes
  - Shadow Docs
  - Check documents and contents lists
  - MDX and plain text
  - Exclude translations and other copies
  - Short addresses
  - Selective startup
  - Startup map budget
  - Browse folded files and folders
  - Private hints and virtual sections
  - Review a changed hint
  - Confirm several hints
  - Pin a passage
  - Move from Managed to Shadow Docs
  - Settings upgrades and defaults
- Saved shifts
- What the mod refuses

A record describes current state. Its sections, line limit and date check keep it usable between shifts. Earlier versions remain readable in retained snapshots.

The main chat receives the [introduction](concept.md#how-the-model-sees-it) automatically. In an open chat, call `shift_guide()` to get just the startup instructions for the current project and support level. The introduction covers routine edits and the formats for decisions, glossary entries, knowledge, the board and the working letter. Open `shift_guide(section="docs")` for pins, selective maps or virtual sections, `shift_guide(section="editing")` for batch writes, drafts, imports or deletion, `shift_guide(section="flow")` for recovery and saved history, and `shift_guide(section="migration")` before upgrading a project. Ordinary reads return the requested content without a guide.

Read project files with any tool. Reading a document does not prompt a navigation question or mark a hint as reviewed. When Shadow Docs detects a new or edited document, it can ask whether the next agent would know when to open it. The heading alone may suffice. Only agents allowed to annotate the document get this question, once per path in the session. Excluded paths, extra startup files and files outside the configured sources do not qualify.

A new review warning still gets through after an earlier reminder. Use the affected path and heading if there is no usable short address. Compare the advice with the current source before trusting or changing it. [Shift preparation](concept.md#the-loop) lists pending reviews, missing descriptions, knowledge and source checks without confirming anything. These counts are not writing targets.

The introduction includes the [board and letter formats](#board-and-project-tasks). When a shift is due, `shift(action="prepare")` repeats the letter format. Use `flow` for recovery and history and `migration` for the upgrade procedure. For the current storage layout call `shift_setup()`. Its two topics cover backup health and migration checks.

## Layout

Use `shift_read` for current project memory. The startup context already includes `map`; use `shift_read(name="map")` to [refresh changed entries](#refresh-the-map). Read the board with `shift_read(name="board")`. Names in `<shift-record name="…">` are not paths. Internal Markdown lives in `.shift/history.db` by default. The board, user rules, glossary, knowledge and documentation map are shared. Each chat edits its own working letter; pi distinguishes branches. Completed snapshots retain the text accepted at that shift.

```
.shift/
├── settings.toml     versioned project settings
├── drafts/           temporary Markdown from active checkouts
├── cases/            optional SQLite case board
├── ideas/            project ideas and their points
├── beads/            retained legacy task data, when present
└── history.db        current record revisions and saved shifts
```

Use `name` for `board`, `letter`, `decisions`, `glossary`, `map` and knowledge such as `experience:batch-network`. Use `path` for a project file such as `docs/service.md`. Use `ids` for [short map addresses](#short-addresses). Access follows the current role for each selection. A rendered map is for navigation, not a revision of the stored rules.

For an existing mapped project document, the main session can call `shift_read(path="docs/records.md", numbered=true)`, then `shift_record(action="replace", path="docs/records.md", revision=..., lines="7-12", replacement=...)`. The file stays authoritative. The editor and tool share the latest content digest and a random revision in a private SQLite cache at `.shift/documents.db`. The first read of an older entry replaces its text with a digest and keeps its revision if the file still matches. Update all clients together. An older editor may restore a full text entry and invalidate an outstanding revision. A new read reconciles external changes and interrupted saves. After a conflict reread the entire document and reconsider the edit before retrying. The cache serializes Shift writers. External editors can still race the last disk check and rename. Explicitly mapped folders such as `.github` and `.shift/docs` support the same edits. Local knowledge keeps its record validation even if its folder appears in the documentation settings. The document editor refuses symbolic links.

Use `shift_read(name="board", numbered=true)` to see the revision and numbered Markdown. Line 1 starts after the revision header. Blank lines count. A final newline adds no extra row. Omit `numbered` for the original Markdown and any source warnings. Use `section` for one heading or `sections` for several headings in a named record. A successful `replace` returns the name and saved revision on the first line. A change to `decisions` can add a [budget reminder](#usermd-glossarymd-shiftmd) below it. Reuse the revision while the text is known. To check one version use `list` with `name`. Read a complete topic with `section` or pass `sections` for several headings in one internal record. Each includes nested headings, once, in source order. Read the full user record before editing, and reread the entire item after any revision conflict.

For a mixed batch use `shift_read` with `reads` instead of a single selection. Each entry takes `name` or `path`, optionally with `section` and `numbered`, or one `id` alone. For example, `shift_read(reads=[{name:"board"},{id:"125b"},{path:"docs/auth.md",numbered:true}])` returns the board, the topic and the numbered document. By default a failed read rejects the batch. With `partial=true` on either `ids` or `reads`, successful blocks and errors appear in request order. Malformed requests still fail as a whole. Access checks apply to every entry. The pi and OMP adapters tolerate empty single-file fields or a duplicate of the first read.

When a read returns several text blocks, each starts with its position and source, for example `--- [2/3] docs/auth.md → Refresh ---`. A failed partial read keeps its position as `--- [2/3] ERROR ---`. For `sections` in one record, the count covers the distinct blocks in source order after nested selections are combined. The revision appears once above them. Use only numbered source lines for edits. Headers and separators do not count.

Use `find` with `replacement` for one exact match in a named record. For several changes within one revision, use `edits` with either disjoint line ranges or distinct leaf sections throughout. Convert mixed changes to ranges from the same numbered read.

To replace several records or mapped files, put one entry per target in `shift_record(action="replace", targets=[…])`. Each entry accepts the same revision and edit fields as a single replacement. Shift checks the selection before the revision in both forms. If both are invalid, correct the selection and reread the record before retrying. For example, the following request combines a change to the board with two changes to a document.

```json
{
  "action": "replace",
  "targets": [
    {"name":"board","revision":"r-…","find":"Check links","replacement":"Verify the guide"},
    {"path":"docs/auth.md","revision":"d-…","edits":[{"lines":"4","replacement":"# Access"},{"lines":"9","replacement":"Run the check."}]}
  ]
}
```

Use only `action` and `targets` at the top level. Shift checks the request structure and access before writing. Each target saves all its changes together. A revision conflict leaves that target unchanged and allows other targets to finish. Check the totals and individual results, reread conflicting items and retry only outstanding changes. The same rules apply to [private hint batches](#private-hints-and-virtual-sections).

Use `replace` with one revision and `edits` to change several parts of the same record or mapped document in one save. Each entry supplies either an original line range and `replacement`, or a unique leaf `section` with `replacement` for its body or `append` for new lines. Use one addressing method throughout. Overlapping ranges and repeated headings fail the whole edit. Use lines for structural changes.

- To change whole lines, use `action="replace"` with the same name and revision, `lines="7"` or `lines="7-12"` (inclusive), and `replacement` containing only the new text. An empty string deletes those lines. The tool keeps the surrounding lines. If a save adds or removes lines, reread with `numbered=true` before the next line edit. Inserting two lines above line 12 moves it to line 14. Using the new revision with the old range can duplicate text or overwrite another passage.
- To rewrite a letter, take its revision from `shift_record(action="list", name="letter")` and call `shift_record(action="replace", name="letter", revision=..., lines="all", replacement=...)`. This saves the exact new text. To create a missing record, pass `revision="new"`, `lines="all"` and the complete `replacement`. Omitting the selection does not create it. If the revision changed, read the current record and reconcile before retrying.
- For a smaller change, pass a unique literal `find` instead of `lines`. An optional `section` title limits the match to that heading's body.

For a recoverable draft, use `checkout`, edit the returned file, then `apply` with its base revision. `drafts` finds interrupted edits for that name in this chat. A conflict or validation failure keeps the draft. Read the current revision, reconcile in a new checkout, then discard the superseded draft. Successful application removes the applied draft. If an editor replaces it during cleanup, the replacement stays at its path. An interrupted cleanup can also leave a recovery file listed by drafts. Compare its text with the current record and remove it after reconciliation. Shift uses the saved working letter. Apply any draft you want to carry forward before shifting.

Project documentation, settings and explicit file sources stay on disk. With `commit = true` working records stay file-backed for version control. Before switching an existing database-backed project to file sources, copy its current records to the desired paths and verify their contents. The archive preserves earlier versions.

## Private memory versions

Versions are off by default. In a project with internal SQLite records, run `sft backup enable` to create a private local Git repository outside the project. Run `sft backup status` for its path, project branch, queue and last successful commit. Local history alone cannot recover a lost disk.

- The repository contains internal Markdown, knowledge links, cases (including archived cases), ideas, counters and project settings. Review the project TOML files before connecting a remote. Comments are included. Never put credentials in them.
- Private backups include [shared marks](#shared-annotations) and their creation receipts, Shadow Docs annotations, their version checks, selective startup choices, the short address registry and [source bindings](#check-knowledge-against-project-sources). A restored tree must verify its own passages.
- Keep the project glossary and documents in project Git or another backup. The private backup includes the configured path and any retained internal glossary. It does not back up the current external file. Use `shift_setup(section="migration")` before moving loose records inside Shift. File-backed projects need to switch to internal records first. Context logs, draft checkouts, pending deliveries, caches, global preferences and credentials for Git stay outside the backup.
- At first enablement, `--history` includes retained completed shifts. Without `--letters` their letter and first-paragraph description are omitted. `--letters` includes working letters and any letters in the selected history. Rotation or deletion from Shift leaves previous commits readable. `sft backup disable` stops scheduling and preserves local history. Re-enable with the original options and explicitly reconnect the remote if needed.

Each database queues its own changes with the transaction. Commits preserve order within each database. There is no cross-database transaction. A local publisher runs after edits and reconciles project settings during sync. Only the latest state is guaranteed after a queue reaches 512 transactions or about 8 MiB per database. Later writes advance a gap marker until a full snapshot catches up. A failed push leaves commits local. New activity can retry an interrupted backup. The main agent receives a short warning for a local failure, a queue overflow or a push delayed by 15 minutes. Inspect `shift_setup(section="backup")` or `sft backup status` and retry with `sft backup sync`. Get user approval before changing the destination or rewriting history.

To keep an off-machine copy, first verify who can read the destination. With explicit user approval use `sft backup remote PRIVATE-REPO` with a private GitHub HTTPS URL without credentials or an absolute path to a trusted Git repository. Run `sft backup sync` to send local history. Future writes can push automatically. Each project uses a separate `shift/<id>` branch with its own root commit. A shared repository grants readers access to all branches. Git will refuse a conflicting push.

Use `sft backup log` and `sft backup diff COMMIT` to choose a version. To bring one existing record back, read it with `sft backup read BOARD.md` and run `sft backup revert COMMIT BOARD.md --revision REV`. A conflict requires rereading the current text and reconsidering the change. The old text becomes a new revision.

To recover a project, use a trusted bare repository or a fresh bare clone of the remote. Run `sft backup restore BARE-REPO TARGET` for the local tip, or append a commit ID or the project branch from status. A shared repository requires an explicit selection. TARGET must have no `.shift`. Shift rebuilds and reopens the databases, compares their logical data with the selected tree and publishes the verified directory. Check the restored board, links, cases and settings. Backups stay disabled and old deliveries stay inactive. Keep the original repository until recovery is verified.

## Starting a project

Shift does nothing in a project until it is started: no settings file, no records, no doctrine in the system prompt, no hints or notes, no change to the project's documents or Git exclude. The agent sees one tool, `shift_start`, and calls it only when the user asks to start using Shift in the project. The call writes `.shift/settings.toml` with the initial settings, keeps `.shift/` out of the project's Git and creates an empty board and a permanent rule in USER.md. Both roles receive the rule to write decisions in the user's language until explicitly revoked. The optional `language` argument selects the wording of that initial rule (`ru` by default, or `en`). It does not set the UI or case language. A subsequent start leaves existing projects and revoked rules alone. The tool answers with the doctrine and the session's files, so the rest of the turn follows the same rules; the other tools are shown from the next message on. Starting is not a reason to write a letter, to shift or to create a case.

A new project selects `glossary = "GLOSSARY.md"` under `[files]` when the root path is free. The file first appears when someone writes terms. If the path already exists, Shift keeps its internal default until the user chooses a source. Existing projects keep their configured or internal glossary. See [Choose the glossary location](#choose-the-glossary-location).

For a new project, give `shift_start` one list of documentation sources. Omitting `sources` maps `docs/`. For example, `shift_start(sources=["manual", "README.md", "notes.txt"])` maps those paths with Shadow Docs. Use `shift_start(sources=[])` to keep project documents outside the map. You can still read project files, keep local knowledge and connect explicit places with [shared annotations](#shared-annotations). Mapping adds no markup or tables of contents.

After startup, edit the [source list](#documentation-sources-and-modes) and [exclusions](#exclude-translations-and-other-copies) in settings. Calling `shift_start` again leaves the selection alone. Existing projects keep their current behavior, including Managed when settings or `dirs` were absent.

A project counts as started when it keeps any record of Shift's — the board, a letter, user rules, a glossary, the map, a knowledge file or `.shift/history.db` — or when its settings hold any choice of the user's, `enabled = false` included. Settings left at their defaults with no record are what an earlier version wrote by itself at the first session: such a project counts as not started until the user asks. `shift_start` in a project that already runs writes nothing: with a board it says so; without one — what a start that failed midway leaves behind, or a project that lost it — it says that the board is missing and that the agent writes it. In a project the user turned off, or whose settings need them, it refuses and names the reason. Every step reads the project again, so what the user or another chat did in between decides, and the state the start ended in is the answer. A directory with `.shift/sessions/` and no board belongs to the separate shift skill, and starting is refused there.

Folders alone — `.shift/bin`, `.shift/beads`, `.shift/shifts` — are not records. A project that has only those is not started; once it is, `shift_guide(section="migration")` covers adopting them.

## Upgrading an existing project

### Review the project first

When the main session gets the one-time upgrade note, do this before resuming other work. Run `shift_setup(section="migration")` for a read-only inventory. Check the board, the original request and any letter delivered to this chat. Resolve a pending shift before preparing another. Preserve other chats' waiting letters. Do not restore or acknowledge another chat's work to clear a count.

Stop competing writers and verify an independent private backup of the project, including settings, configured files, loose records and the entire archive. Keep it outside the project. If a source is unreadable, two versions conflict or a change needs a user decision, preserve both and resolve the blocker first. Continue the safe steps you can verify. Neither this report nor the notice authorizes deleting originals or changing project policy.

Keep the current documentation mode unless the owner explicitly requests a switch. Native leaves project documentation outside the map. Shadow Docs maps existing Markdown, MDX and plain text without requiring markup. In Managed projects, check existing descriptions, headings and summaries with `shift_setup`. Fill gaps as you revise the affected sections. Do not reformat the whole project, switch modes or move shared documentation for the upgrade. All three modes keep local knowledge.

When migrating knowledge, verify the conclusions and examples against their sources. A `match` only compares selected evidence with the saved state. If a rule holds but its example is false, correct the example before confirming the section. Without permission, pass on the exact contradiction, evidence and remaining valid rule in a visible note or existing case. Leave the mixed section unconfirmed. Verify independent sections separately. A narrower reason cannot narrow a section, and saving replaces its entire source list.

### Upgrade the archive

Shift opens SQLite stores only. Existing SQLite projects can upgrade directly. Keep each store in its current location. A directory containing `data.mdb` can already hold SQLite, including on Windows. Do not infer the database format from the filename.

For an older bbolt or LMDB project, stop all clients, the workspace server and the backup publisher. Back up the complete project, including private records and any Git backup state, and the catalog under `SHIFT_WORKSPACE_HOME` (default `$XDG_STATE_HOME/shift/workspace` or `~/.local/state/shift/workspace`). Use independent copies without hard links.

Before installing the new clients, use the **0.63.0 CLI** and its [conversion instructions](https://github.com/iiiokojiadbi/shift/blob/shift-npm--v0.63.0/docs/records.md#upgrade-the-archive), including the Windows procedure if applicable. Run `sft migrate --project PATH --json` with that version for each project and profile. Check for `verified: true` and verify the catalog, records and waiting letters. The current CLI no longer provides this command.

If conversion was interrupted, keep the originals, backups and journals in place and resume with 0.63.0. If verification fails or the format is unknown, stop and investigate before upgrading. For rollback before new writes, restore the matching backup and clients together. After further edits, preserve both versions and reconcile the changes first.

### Update the installed plugin

Update the Shift package in each host you use, then reload the plugin or reopen the session to load the new tools. On the next main-session map refresh, Shift updates the generated block in `.shift/SHIFT.md` and preserves the project-authored rules outside it. As the agent works, it adds one-line `shift:summary` comments to sections it creates or revises in managed documentation, runbooks and experience. Upgrade all clients before creating mechanisms. Earlier versions can refuse shifts containing the new kind. Run `shift_setup` when you want to see all outstanding gaps.

Saved shifts retain their original snapshots. A pending shift accepted by an earlier version can finish without a `review` value. Each new `shift` call requires `review="updated"` or `review="no_changes_needed"`.

At session start, Shift upgrades `settings.toml` in a project that has started and creates the file if it is missing. It fills defaults and help comments, preserves supported values including `enabled = false`, and drops retired keys. With private records, it checks that Git ignores `.shift/` before migrating. An unreadable or invalid settings file, a newer schema or a Git exclusion conflict needs attention. A project that has never started Shift stays as it is. [Starting a project](#starting-a-project)

After updating, use `shift_read(name="board")` rather than `shift_record` with a read action. Use the same short names for edits and history. The CLI still accepts `BOARD.md` and `board.md`. This interface change does not require a storage migration. Stored boards, drafts and saved shifts keep their original keys and revisions. A loose `.shift/board.md` stays in use until you rename it. If both files exist, `.shift/BOARD.md` takes precedence. Keep only one after reconciling any differences.

### Choose the glossary location

To move private terms into project Git, run `sft glossary-export` in a private terminal. Review every term for publication and resolve any conflict with an existing root file. With approval run `sft glossary-export --revision REV` using the preview revision. It copies the reviewed text to `GLOSSARY.md`, leaves the private record intact and selects the file in settings. An existing explicit setting stays in place. If interrupted, preview again. Check `sft glossary` and review the Git diff before committing. To roll back, reconcile newer edits and restore the former settings. The project file and transferred checks remain associated with the project path.

The preview counts visible source bindings in `checks`. Export transfers them to the project glossary without confirming the terms again. It preserves the reason, verification time and original evidence. Check `sft sources GLOSSARY.md` and `sft sources --review` afterward. Resolve competing bindings on the same term before exporting. A dependency that would become private also blocks the transfer. Restricted checks stay private.

**Earlier exports.** With `GLOSSARY.md` already selected, run `sft glossary-export` again to look for outstanding private checks. A manual selection does not establish that the two records belong together. Compare their contents and purpose. If both copies match and the checks belong to this glossary, apply the preview revision to transfer only the checks. A different configured path stays untouched. If the copies diverged, reconcile the terms and review both sets of evidence before choosing how to proceed.

Keep project terms in an independent regular file. Shift skips symbolic links and hard links when reading a project glossary. Even a dangling link occupies the name at startup and blocks export.

Main and editable workers use `shift_read(name="glossary")` for the current revision and `shift_record` with `name="glossary"` for either location. For a new glossary use `revision="new"` and `lines="all"`. File-backed project terms use read, list by name and replace. The glossary is delivered once per session block, outside the document map.

Check the configured source, loose `.shift/GLOSSARY.md`, any stored `GLOSSARY.md` and older `knowledge/glossary.md` before switching. The migration report compares even a stored copy hidden by an explicit file setting. If the user wants an internal glossary, preserve the external original and check Git tracking, references, aliases and `[files] always`. Do not remove or redirect a shared project file. If its purpose is unclear, ask.

For an authorized move, stage a verified copy at `.shift/GLOSSARY.md` only when both internal copies are absent. Never overwrite an existing copy. Remove only the explicit `[files] glossary` override, keeping the backup. Reread the effective settings and active glossary. Reconcile different terms using the glossary format in the introduction and the current revision before relying on the internal record. With `commit = false`, import eligible loose records below. With `commit = true`, verify the file directly. A path in `always` stays file-backed. Check the final terms against every source. Keep other configured sources, including user rules, at their chosen paths.

### Migrate loose legacy records

If the old settings pointed to an external map with `[files] shift`, startup copies its rules into the internal map when one does not already exist. It rebuilds the generated section, excludes the former path from automatic documentation updates and keeps the original. If the source is inaccessible, startup keeps the old setting and retries at a later start. An existing internal map takes precedence. Use the steps below for loose internal records, including an older `.shift/SHIFT.md`. A directory with `.shift/sessions/` and no board belongs to the separate shift skill. Check the project root and leave that workspace alone.

1. Check the inventory for loose sources that differ from stored versions. An imported record takes precedence over a loose copy. Compare the shared letter separately from the private letter for this session.
2. Run `shift_record(action="import")` for existing internal `BOARD.md`, `letter.md`, `USER.md`, `GLOSSARY.md`, `SHIFT.md` and top-level `knowledge/*.md`. The tool validates the missing records as a batch. If it refuses, fix the named source or explicitly archive an obsolete record, then retry. Existing database revisions and loose sources are preserved. A loose letter imported this way seeds chats until they write their own. With `commit = true`, edit the configured files directly. In every project, explicit file sources stay in use at their configured paths.
3. Review the content before cleanup. Keep the board's current goals and focus. Move lasting decisions and lessons to the appropriate records. If a legacy `knowledge/glossary.md` blocks import, merge and verify its terms first. With approval move its loose source into the backup. To retire a verified database copy with approval, use `shift_record(action="delete", name="knowledge:glossary", revision=...)` with its current revision. Preserve unresolved user rules and update the record to the current format when editing it. Rebuild missing records from current evidence. Use `shift_guide()` for board, letter and decision formats. Preserve active constraints from older Decisions and Dead ends sections. Move user rules to the decisions record and durable findings to their documentation before removing old sections.
4. Read records back with `shift_read(name=...)` and compare with the loose sources, including sources the import skipped because the database already had a record. Reconcile differences before retiring either version. For `SHIFT.md`, compare the project-authored rules because Shift regenerates the map. Run `shift_setup` again. Only retire verified loose duplicates into the private archive with authorization. Check references to an external map before retiring that copy. Keep `settings.toml`, `history.db`, recoverable drafts, configured files and the optional `bin/` and `beads/` directories.
5. With approval, archive the old `shifts/`, `briefs/` and `archive/` after checking their contents. Read those loose snapshots in the private archive. `shift_history` lists shifts saved in the database. Review `TASKS.md` and `tasks/` separately. Check IDs and outstanding work before creating any corresponding cases on the Shift board. Keep historical tasks in their original archive. Keep other files until you know their purpose.

### Verify and continue

Review old tracker references in user decisions and project-authored map rules, including any local backlog or beads data. Preserve open work, IDs, history and explicit user constraints. Resolve contradictory instructions before switching trackers. Earlier traps, lessons and facts remain readable. No bulk rewrite is required.

Repeat `shift_setup(section="migration")`, compare records and retained shifts against the backup and check delivery of any waiting letter for this chat. A successful import alone does not verify the result. At level 1, update the board and working letter and resume work. At levels 2 and 3 a migration note is a one-time request to shift early after verification. Call `shift(action="prepare")` alone, review the affected records and documentation, update the board and save a fresh four-section letter with the original task and next step. Then call `shift` with `after` and `review` even before a hint. Use `wait` at level 2. At level 3 use `continue` for remaining work you can resume yourself, otherwise `wait`. On return check the board and resume the task. Do not repeat the migration shift just because an old backup remains.

## Board and project tasks

Start a working letter when a result would be costly to reconstruct. Use four nonempty level-two headings. Put the [result and evidence](#saved-shifts) in `## Where I am`, the next action and completion check in `## Next`, remaining uncertainties in `## Unverified` and constraints in `## Hold`. Write `none` for an empty section. For unfinished work, use the letter’s existing sections to record what has been verified, what to do or observe next, and which result will finish the task. Track cases on the Shift board and keep case-specific decisions on the card. A shift can proceed without a case. Put the card ID and next concrete step in the working letter when a chat needs to resume a tracked case.

To read a case or epic, use `shift_read(case="CASE-1")` with its actual ID. Use the selector alone. If you need to find the ID, `shift_read(case="list")` gives current cards and `shift_read(case="archived")` gives archived cards. Lists show the ID, kind, status, title and parent. A single card includes its details, decisions, sources and comments. Follow `parent` to the epic or `children` to its cases. Reading a missing collection returns an empty list. An unknown ID returns an error.

This is separate from reading `name="board"`, the main chat's shared goals and current focus. Workers and Sub sessions with tools can read cards on demand. They never receive card contents automatically. They must send findings to the main chat without commenting or changing cards.

For an edit, the main agent uses `sft case list` and `sft case show ID --json` to get the current revision. Ideas and their points stay separate from tracked work. An epic groups related cases by ID. Each case keeps its sources, criteria, decisions, comments and final summary under a stable project-local ID. [Workspace guide](workspace.md)

The shared board returns in full. Keep it within 150 lines, omit dates and write `none` for an empty section. Read it when starting work in an existing project. Under `## Goal`, use an unordered list by default, one stage outcome per bullet. A single goal in prose is also valid. Under `## Current focus`, describe what is underway toward those goals, including temporary conditions that affect other chats. Rewrite the focus when circumstances change. Remove completed work and expired conditions. Record outcomes on the relevant case and keep release history in the changelog. The letter carries the individual next step. Durable design belongs in its document, user policy in the user record, and reusable lessons with project knowledge.

Existing boards with Goal, Decisions and Dead ends can still be used for a shift. When revising one, carry forward any constraints that still affect current work and move lasting knowledge to its destination. Saved snapshots retain their original board text.

## USER.md, GLOSSARY.md, SHIFT.md

The main session receives all three files at startup and after each shift. At startup and after compaction, an independently launched worker receives a short instruction and the available map, user decisions and glossary from the project's configured paths. A missing map does not suppress the other records. Shift leaves changes to map rules, extra files from `[files] always`, the board and letters to the main session. Listing those files in `[docs] dirs` gives workers no extra access. Worker tools, change notices and map entries use the same visibility rules. The user record is filtered before it can supply an outline or a section. Managed mode can include ordinary documents under `.shift/docs`. Shadow Docs skips private paths. See [adapters](adapters.md#slots) for native child behavior. `shift_setup` reports the size of each file and the doctrine in characters and estimated tokens.

Read the full record with `shift_read(name="decisions")` before editing project decisions. The introduction gives the format. Existing archives, drafts, saved shifts and private backups keep their original storage keys and revisions. Main reads the full editable record. Workers reading `decisions` receive only the rules for their role, without an editing revision. The default file location is `.shift/USER.md`. A loose `.shift/OWNER.md` stays in place when it is the only copy. If both loose names exist, review both before importing. An explicit `[files] owner` path still selects that exact file. If `.shift/USER.md` is already a private `always` file or the configured glossary, the default decisions path stays `.shift/OWNER.md` until you move that file. Update all clients before creating loose files under the new name.

**Working with Shift** is part of the introduction, not **USER.md**. These [built-in rules](workspace.md#edit-documentation-and-user-decisions) apply even when no user decisions exist. A helper with shared edits can maintain notes; a read-only helper reports findings, limits and checks to main. Helpers without Shift tools work from the supplied context. Do not copy built-in rules into a decision. Older session snapshots can still show them above the decisions. No migration is needed.

- **USER.md** holds the user's project decisions. Write each rule as a bullet with a second line of `Permanent` or `Until <observable outcome>`. Group permanent rules by recipient. To target one role, use the same `Permanent main` or `Permanent worker` on each permanent rule in that group. Plain `Permanent` defaults to `all`, so existing shared groups need no conversion. Temporary decisions always go to both roles. The optional prefix `[tasks ID, ID] · ` links a rule to related cards.

  Shift filters new session blocks. The complete record remains available for editing and in saved shifts. A host can copy previous messages into a child, and processes with file access can still read project data. Update every host before using targeted rules. Older versions may send the full record and reject the new duration syntax.

  Give each independent requirement its own bullet. Keep wording that determines meaning. Combine only duplicates or refinements of the same requirement. Never merge independent rules just to save space. Follow the project's knowledge policy for reusable procedures (Runbooks), pitfalls (Experience) and explanations (Mechanisms). Shared project contracts belong in project documentation.

  USER has no line limit. Review its token cost at 3,000 and 5,000 tokens per role. The main and worker totals include file framing and visible decisions. Built-in rules count toward instructions instead. An upward crossing for either role gives the main agent one short reminder in the write result or the existing change notice. A drop below a threshold allows another reminder on the next crossing. Opening a large record or resuming a session does not trigger reminders. If the local tokenizer is unavailable, reports label their estimates and automatic reminders stay quiet. Size never blocks a save or shift, truncates a rule or changes recipients. Older clients still enforce 150 lines. Update all clients before growing the record beyond that limit.

  Keep the requirement the user chose. For example, if the user requires a second review before publishing, record that rule. Shift already explains [who can make a shift and what workers can access](workflow.md#client-profiles). Omit that explanation from USER.md.

  Keep decisions about an individual case on its Shift card. Use temporary user rules for project-wide constraints with an observable end condition.

  When closing a case, preserve any lasting project rule in USER.md and useful knowledge according to the documentation rules. Remove expired rules and empty groups without separate approval. If a legacy case section still contains an active decision, keep it until the decision is recorded on the card or its condition expires.

  Before a shift and when a decision changes, review only the affected user rules. Revise the existing rule in place when the user changes it. A card closing fulfills an expiry condition when the rule names that closure. Keep an ambiguous rule in effect and ask the user when its meaning or expiry affects the next action. Remove exact duplicates when revising the record. An existing free-form record can still shift while it matches the most recent snapshot. Setup and shift check this condition. Convert the whole record on edit.
- **GLOSSARY.md** holds project vocabulary and meanings agreed with the user. Shift supplies its own terminology in the instructions and leaves existing entries alone. Give each term a `## <term>` heading and a one-line `Means` definition. Add `Variants` for other spellings, `Avoid` for misleading names and `Where` for scope. Use `Unconfirmed` until the user verifies an inferred meaning.
- **SHIFT.md** contains the user's rules for keeping knowledge and a map. Read the complete current map with `shift_read(name="map", full=true)`. In [Shadow Docs](#shadow-docs), Shift builds it at read time, including when the project has no map record. The rules remain separate from the generated entries.

In Managed mode, Shift refreshes the map at main session start, at a shift and after a document write. Directory scans stop at a link back to an ancestor. Explicitly listed files and separate directory aliases keep their configured paths. Every active document keeps its description and sections regardless of map size. Mark an archived reference with `archived: true` in its frontmatter and describe when to consult it. Its map entry shows its path, archive status, description and any explicit pins. Its full outline remains available through `doc_outline`. Generated tables of contents and checks of changed documents wait until the next prompt so related files can be edited in any order.

After changing code, check the relevant sections in the map and pass the changed paths together to `docs_mentioning(files=["src/a.ts", "src/b.ts"])`. The result lists each matching document once without repeating the input filenames. The search ignores folders and matches whole names. `No matches.` only means the names were absent from the documents visible to the caller. A section can still describe the behavior. The older `file` argument remains available for a single path.

Each active managed document, runbook and experience topic needs a one-sentence hint under every level-two heading. The map lists each hint beneath the section it describes. Put the comment immediately below the heading:

```md
## Delivery
<!-- shift:summary Trace when a reminder reaches the next prompt or tool result. -->
```

When revising a section, reread its hint against the finished text and update it if the meaning has changed. As part of the edit, add any missing hints for sections you create or change. The agent confirms this review once when calling `shift`. The Documents section of `shift_setup` lists all outstanding gaps, including untouched topics in older projects. Open a matching section with `shift_read(path, section)` before acting on the topic. Existing projects get the new layout on the next main-session map refresh. Headings without a hint still appear. Refresh replaces the generated block between its markers and preserves project-authored rules outside them. Read the current map with `shift_read(name="map")` in projects that use the record database.

A new stretch receives the current map for its role and [documentation mode](#documentation-sources-and-modes). Within a stretch, the original session block stays fixed so that edits preserve the cached request prefix. A change notice adds a pointer to the new turn. Use the current record when it supersedes an earlier instruction. Each main and worker session compares mapped documents, local knowledge and its shared records against its own observations. Main sessions also check working records and settings. A change notice identifies a new or deleted path, an affected section or, for short unsectioned files, a range of lines when available. Notices shorten headings longer than 120 characters with a trailing `…`. Use the current short address or open the file by path to see the full heading. Open the current source before acting. Notices omit body text and revision tokens. For an internal record, a notice can identify a direct change through the web editor, CLI, main agent or a worker with [shared edit access](workflow.md#client-profiles). Shift compares the previous and saved revisions in SQLite with the recipient's observations, independently of Git. Skipped revisions, deletions and unconfirmed file edits receive no source label. Hidden rules never trigger a visible change by themselves. Changes to private Shadow Docs hints also prompt a reread. Cases, ideas and generated Managed tables of contents stay outside this check.

A quick check compares file timestamps and sizes. The first check after 20 seconds, a restored checkpoint or a new hook process also compares fingerprints. For Managed documents this reads the current text. The deadline lives only in memory.

Shadow Docs shares a disposable index in `.shift/documents.db` across clients of the same working tree. Each scan discovers visible paths again. It can reuse an outline and fingerprints when the file identity, size, modification and status times, parser version and annotation revision still match. Shift rechecks recently written files by content until the timestamps have settled. On a timestamp-only change it can reuse the outline after checking the digest. A direct document read always opens the current file. A filesystem that silently preserves every tracked attribute across a rewrite can leave the cached map stale.

The index stores navigation data and fingerprints. It never marks a change delivered. When Git exclusions cannot be verified, Shift can build the map without saving the index. No background watcher runs. A missing cache can be rebuilt from the documents and the private annotations in `history.db`. Losing the cache invalidates outstanding document edit revisions.

Reading or saving in one session leaves the other sessions' observations intact. A confirmed write can advance the writer's observation silently. A shell command alone leaves authorship uncertain, so even its own edits can trigger a notice. Checks run at [host delivery points](adapters.md#slots). Changes can coalesce between observations. An edit reverted before the next check can go undetected.

A `> [!IMPORTANT]` block in a Managed document is pinned: the map shows it under the document with its section in every session — for the few lines an agent must always have in front of it without opening the document. GitHub draws the same quote as a highlighted note, so a person reading the document sees the line as important too. Pins are optional, and nothing is pinned until the agent pins it; past `[docs] max_pinned` the map, the report after a shift and the note after a run say so, and never refuse.

## Knowledge and where it goes

Record a procedure or pitfall as soon as you verify something another agent would otherwise have to rediscover. A first occurrence is enough. Search the map and update the closest existing topic before creating one. Editing workers can improve shared knowledge and private navigation hints. Only the main session edits shared annotations. Report overlooked connections to that session with the reason and locations. Keep details specific to one case on its card and unresolved hypotheses in the letter’s `Unverified` section.

For a runbook, identify the trigger, the steps that matter and an observable success check. For experience, describe how to recognize the problem and what you verified resolves it. For example, a procedure for checking a package can link to experience about a resumed session showing old instructions. If every check now needs a fresh session, make that a step in the procedure and remove the duplicate advice.

When a ↳ link stops resolving, check the advice and the reason for the link separately. An ordinary `shift_read` of the affected knowledge topic or its children includes a warning with link IDs. Use the ID from the warning, for example `shift_read(link="k-12")`, to see both ends and the current resolution in one call. Use `link` alone. Helpers can inspect a link only when both ends are visible. A numbered read preserves the original lines. Each observer receives a short notice when a link breaks or resolves again. Helpers report visible issues to main. A returning path can contain different advice.

Shift preparation counts all unresolved links and groups them by knowledge record. When the startup snapshot is available, the new count includes current issues whose IDs were outside the unresolved set at the start of this stretch. Refreshing the map or reading a warning leaves that baseline intact. A new stretch starts a new comparison. Preparation never requires fixing links to shift.

Use [the link review commands](workspace.md#read-the-context) or `shift_setup()` for details. Inspect links affected by your changes and check the evidence before using the advice. If the target may be on another branch or outside current access, preserve the link and record what would allow a recheck. Reading or acknowledging a notification cannot clear a broken link.

Follow the project’s conventions. A new page should tell readers when it applies. Group instructions by task, with the starting conditions, action, observable result and any exception that changes the decision. Keep reference values near their limits. Verify the page still makes sense in a clean checkout. Shadow Docs stores navigation outside project files.

On a substantive edit, replace the affected claim in place. Keep useful search terms, verified exceptions and working links. Recheck dependent examples, commands and outcomes. Distinguish the expected result from what you observed. Remove disproved warnings. Check the title and summary again if the meaning changed, and check affected links and bindings after a rename. A typo needs only a local correction.

Shift stores three kinds of local knowledge independently of those directories. All use working records in SQLite by default and Markdown under `.shift/knowledge/` in file-backed projects. A clean clone without these records cannot supply private procedures.

| Group | Logical record | What to write |
|---|---|---|
| Runbooks | `runbook:<subject>` | When to act, steps, expected results and recovery where relevant |
| Experience | `experience:<subject>` | A symptom or lesson, why it matters, what to do and any limits or evidence |
| Mechanisms | `mechanism:<subject>` | How code behaves, the entry points that matter and how to test the explanation |

**Shadow Code** covers mechanism records and the [source bindings](#check-knowledge-against-project-sources) that connect claims to code. A mechanism works on its own. With the optional CLI, use `sft source` to bind a claim and `sft sources PATH` to find claims affected by an edit. Verify the behavior before confirming the record.

For runbooks and experience, use one file per subject within a group. Set frontmatter `kind` to `runbook` or `experience`, describe its scope in `about` and add a summary under each `##` topic. The topic itself can describe a complete procedure. For individual `###` tasks include a command block or `**Steps.**`, then `**Shows.**` with the expected outcome. An experience entry at `###` needs `**Why.**` and `**Do.**`. Keep project facts in documentation and terms in the glossary. Promote recurring checks to the procedure and remove duplicate advice.

When creating a record with `shift_record`, keep the field labels outside code examples and give each a value on the same line or below it. A new runbook task must show its result after the steps or a nonempty command block. For a new mechanism, a missing explanation or an entry point without a role prompts advice after saving. These extra checks apply only to creation, including new drafts and batch items. Importing older records, editing another topic and making a shift keep the existing checks. A missing topic summary appears in `shift_setup` and does not block a shift.

Older `traps`, `lessons` and `facts` files appear under Experience with their existing validation, links and revisions. No rename or automatic rewrite is required. Upgrade all clients before creating `experience` records or using the new manual task format. Earlier clients can reject unfamiliar entries at shift time.

For runbooks and experience the generated map shows titles, descriptions and level-two topics. Use `shift_read(name="runbook:build", section="Tests")` for a unique heading and its subtree, or omit the section for the whole record. Older groups keep their names, for example `traps:testing`. Connect either kind to a mapped document and experience to a runbook with [sft link](workspace.md#read-the-context). The map points to each related topic without loading its text or modifying either source. Both paths must be visible to the reader. Check `shift_setup` after a rename. Experience can link to runbooks even in Native mode. For a direct route from a guide to experience, use e.g. `sft link experience:build Check docs/guide.md Check`. The first topic identifies the experience. The last heading is where the map shows the suggestion. No runbook is required.

**Mechanisms** save your next stretch from repeating a difficult investigation. Before tracing unfamiliar code, check the map for an existing explanation. If a step is unclear or you verify an exception, refine the same record in place and repeat the verification below. Record one behavior in your own words when following several calls revealed something that would be expensive to rediscover. Skip obvious code and explanations already easy to find. Keep mechanisms self-contained, without documentation links or section hints. Only the title and `about` appear beside the path in the map.

**Three examples.** The title names the subject. Use `about` to distinguish nearby records. For runbooks and experience put a single-line `<!-- shift:summary … -->` on the first nonblank line under each `##` topic. Only use these comments in Shift records when working with Shadow Docs. A reader should recognize the task or symptom without seeing the `###` entries.

**`runbook:guide-review`** puts a stop condition before the action it governs. Include a verified way back when recovery matters. A command block can replace the manual steps.

```md
---
kind: runbook
about: How to check the public guide options in a fresh Shift project.
---
# Checking the guide

## Guide sections
<!-- shift:summary Before documenting a new shift_guide option. -->

### Check the public list
Use the tool definitions for a fresh main session with Shift enabled.

**Steps.** Inspect the section enum on shift_guide. If the option is
absent, stop and check the current schema before recommending it.
Otherwise request that section and compare its content with the task.

**Shows.** The option appears in the enum and returns the intended guidance.
```

**`experience:record-format`** gives a clue that distinguishes a copying problem from a missing step.

```md
---
kind: experience
about: Why a copied Markdown entry can fail validation.
---
# Formatting lost during copying

## Runbook rejected
<!-- shift:summary Shift reports missing steps even though the labels look right. -->

### The preview shows both labels
**Why.** A rendered view can hide the required Markdown. In the raw
entry, the labels read `Steps.` and `Shows.` without the surrounding stars.

**Do.** Restore `**Steps.**` and `**Shows.**` in the manual task, keep
the instructions and expected result, then verify the save succeeds.
```

**`mechanism:knowledge-topics`** checks both what appears and what must stay out of the map. The reader should be able to predict what changes when the input changes.

```md
---
kind: mechanism
about: Which headings appear in the knowledge list for a given record kind.
---
# Knowledge topics on the map

This covers the Markdown list before any startup folding.

## Entry points
- `core/src/records/validation.ts` — knowledgeMap selects rows by record kind.
- `core/src/markdown.ts` — mappedSections extracts level-two topics and summaries.

## Flow
The record title and about identify the subject. For runbooks and
experience, each ## topic adds a row. A ### item stays inside the topic.
Mechanisms omit topic rows even when they have ## headings.

## Verification
Render knowledgeMap with a runbook containing ## Print and ### Margins.
Expect Print but no Margins. Add a mechanism with ## Flow.
Expect its title and about but no Flow row.
```

Use a single `## Entry points` list with a backtick-quoted project path at the start of each bullet. Select ordinary, unlinked files outside `.git` and `.shift`. Explain the role of each file after its path. Under `## Flow`, trace the key branch and what must hold on both paths. Include one `## Verification` with the check and its expected outcome.

1. Save the Markdown as usual. Only the main session confirms a mechanism. For a saved explanation, call `shift_record(action="inspect", name="mechanism:knowledge-topics")` to get an inspection token.
2. Review the whole explanation against the entry points and perform its check. If it holds, call `shift_record(action="confirm", name="mechanism:knowledge-topics", revision="m-...")` with that token. For a mechanism with selected sources, copy the returned `s-` token instead. On conflict reread, inspect again and repeat the check. The same calls work for file-backed knowledge.
3. Open with ordinary `shift_read` for a warning if unverified, changed or unavailable. Numbered reads preserve source lines for editing. Recheck before relying on a warning's affected steps. You can confirm unchanged text after checking new code.

By default, confirmation stores a private baseline in SQLite with the explanation fingerprint, selected file hashes, verification time and available Git context. It uses working tree bytes, including uncommitted and untracked files. There is one baseline across branches. Reading never updates it. Matching files alone cannot prove that dependencies or behavior stayed the same. There is no background scan.

The main session sees the active `knowledge` setting at startup, in `shift_guide()` and after a shift. With the key omitted, `local` applies without asking the user. Shift leaves the example in `settings.toml` commented out. Existing choices stay in effect.

- `local` keeps new knowledge in Shift.
- `project` puts shared knowledge in project documentation. Keep private details local.
- `split` follows the boundary in the configured user record. Keep anything outside a clear sharing rule local.

The map stays inside `.shift` in every project. Agents read it as `map`. Its rules are stored in the working database by default. The placement decision applies to the documents and knowledge it points to. During an [upgrade](#upgrading-an-existing-project), a temporary marker identifies map rules staged for migration until the settings write succeeds. A retry preserves independent edits to the internal map. While an import is pending, session context and snapshots omit uncommitted rules.

## Check knowledge against project sources

Use `sft sources src/auth.ts package.json` before editing code to find claims that rely on either file. Supply one or more paths. A claim appears once even when several paths match. Pass a record path instead to see what supports that record. Use names from the map, e.g. `sft sources experience:build`, or original storage keys. A bare legacy name like `runbook` searches both the name and the literal file. Use `./runbook` for the file alone. Omit the path for all visible bindings. Use `sft sources --review` for claims needing review followed by unverified claims, including mechanisms without explicit bindings. Keep `--focus` separate. Neither filter detects a false claim already present when the evidence was saved. Add `--json` for individual results. Each row gives the last verification time and recorded reason when available, the state of the claim and the current location and state of each source. A match means the selected evidence still agrees with the last check. Undeclared dependencies and behavior still need judgment.

For example, the extension loader can depend on one manifest key and one function. A package version bump leaves both selections intact. After reading the claim, prepare this JSON outside the checkout.

```json
{
  "path": "docs/setup.md",
  "section": "Setup → Loader",
  "reason": "Started a clean profile and checked that the selected entry registered the expected tools.",
  "sources": [
    { "path": "package.json", "pointer": "/omp/extensions" },
    { "path": "src/loader.ts", "symbol": "registerTools", "focus": true }
  ]
}
```

1. Run `sft source --from FILE` or pipe the JSON to `sft source --from -`. Preview the selections and their line numbers.
2. Check the current claim against every source and perform the verification described in the reason. Record what you actually checked. Keep secrets out of the reason.
3. Repeat the same input with `--revision REV` from the preview. A conflict requires a fresh preview and review. Saving replaces the entire source list for this claim. To remove it, preview and apply the same path and section with `"sources": []`.
4. Recheck with `sft sources src/loader.ts`. For a changed source, verify the affected claim, correct it if needed and repeat the preview and confirmation. Reading never confirms.

**Shadow Code starting points.** Choose up to three precise selections per binding with `"focus": true`. Leave this out unless a future reader would benefit from starting there. Use a mechanism or a section of a runbook, experience record or mapped document as the explanation. Keep the other dependencies in the same binding. Every dependency still participates in verification.

An explicit `shift_read` of knowledge or a mapped document section shows up to three distinct starting points per response, direct selections before nested ones. This limit also covers batches. When equally direct claims point to the same selection, the verified claim supplies the link. Each affected claim keeps its own warning. Read a specific section to see its points. Whole project documents omit the list. Source warnings are separate. They include affected parent sections and file-wide claims, skip known siblings and flag a lost section boundary at file level. A stale claim cannot supply a trusted line number. Numbered reads preserve the source. Use `sft sources --focus` for the [code map](workspace.md#read-the-context) or add paths to narrow it. The map comes from these bindings alone. Opening source files triggers no navigation messages. Removing a selection or binding also removes its starting point.

**Claims.** Use the top-level `path` in `sft source` for a knowledge name, the path of a mapped document, a local knowledge key or the configured glossary. If a bare record name collides with a file, use its storage key explicitly. Nested `sources[].path` entries always refer to files. A leading `./` is optional for file paths. Omit `section` for the whole file or use an exact full heading path, including the top heading. Each topic or term can have its own evidence. A whole mechanism must cover every entry point. Its selected sources replace whole-file checks while that binding exists. Section checks supplement the mechanism's own verification. The report also lists older mechanisms by their whole-file entry points. See their Verification section for the original check. For a case, use e.g. `"path": "case:CASE-5", "section": "decision"`. Supported fields are `title`, `description`, `criteria`, `decision` and `summary`. Check them through the CLI. Moving or archiving a case keeps its ID.

**Sources.** Select ordinary UTF-8 project files by relative path. Leave out linked, excluded, private and always-loaded files. Use one selection per source and repeat the path for additional dependencies.

| Selection | What Shift compares |
|---|---|
| Path only | The whole file |
| `pointer` | The exact JSON value at a JSON Pointer such as `/scripts/build`. Duplicate keys are rejected. |
| `symbol` | A unique top-level JS or TS declaration and the file's static imports. Include local helpers separately when they matter. |
| `section` | A full Markdown or MDX heading path, its contents and reference dependencies |
| `lines` | A unique text passage, initially selected by one-based inclusive lines such as `"7-12"`. For JS and TS this includes enclosing top-level statements and static imports. Expand short passages if their context is insufficient. |

A move can keep a match. An unavailable, changed or ambiguous selection calls for review. Shift stores private fingerprints and the explanation without copying source bodies into the map. The ordinary record checks report changes in review state separately to each reader. Direct reads of a record can also warn about pending checks. Source review is independent of the navigation hints shown by `sft docs review`. The CLI checks case fields separately so ongoing work and shifts never require the case database.

## Shared annotations

Use a mark for a connection the next reader could miss. Start with just a passage. Later you can add a question, a code location and a step in a runbook to the same ID. Use one ID per reason. Extend the existing mark when that reason stays the same. A caption can say what to notice or compare from any of its places. Omit paths already visible on the map. Give a note without places enough context to stand alone. Two marks can overlap without merging. Keep separate IDs when the reasons to open a passage differ. Existing section hints, pins, knowledge links and source bindings continue to work independently.

For example, highlight the condition in a manual and then connect it to an implementation. The paths and numbers here are illustrative. Read each place first.

```text
shift_record(action="prepare", annotation="new", places=[{path:"docs/setup.md",lines:"8-9"}])
shift_record(action="annotate", annotation="new", places=[{path:"docs/setup.md",lines:"8-9"}], revision="n-…")
shift_read(annotation="#42")
```

Use the returned ID in place of `#42`. Only main edits shared marks. Include the final caption in `replacement` at preparation and repeat the exact edits with the returned revision. A caption change keeps the previous evidence for retained places. Independent preparations can be saved in any order. Each has a unique revision and receives its ID at the first successful save. Two preparations with identical text and places still create two marks. A preview can abbreviate a selected passage. Check the full source for context. A stale edit requires another preview.

- To make a standalone note, supply a short `replacement` with no places. To highlight a passage, supply a place with no text. Use both to leave a comment. Each mark has one common line of up to 1,000 characters.
- To extend a mark, prepare with its ID and just the additional places. Use a project-relative `path`, a knowledge `name` such as `runbook:release`, or `name:"glossary"`. Choose the entire file or one [source selection](#check-knowledge-against-project-sources). Example additions are `{path:"src/check.ts",symbol:"shouldSkip"}` and `{name:"runbook:release",section:"Release → Checks"}`. A section is a full heading path. Use lines for a passage without a real heading. A whole binary file can be marked by its bytes without interpreting its contents.
- To change the question, supply `replacement`. Omitting it keeps the text. An empty string clears the text when at least one place remains.
- To remove the second place, prepare with `detach=[2]` and the current revision from reading the mark. To replace or recheck it, include its new selection in `places` in the same call. Check the detached and added places. Save using the preview revision. Numbers refer to the order in the current mark, even when lines moved. Changing the text or adding a place leaves the other baselines alone.
- To remove a whole mark, use `shift_record(action="delete", annotation="#42", revision="n-…")` with its current read revision. Removed IDs stay retired.

To connect a document and a term, use `places=[{path:"docs/setup.md",section:"Setup → Retry"},{name:"glossary",section:"Glossary → Retry"}]`. Use the actual full heading path, or omit the top heading if the glossary has none. Give just `{name:"glossary"}` for the whole glossary. The place follows the active glossary across [export](workspace.md#read-the-context) and checks the same saved evidence. The old private copy cannot validate an edited project glossary. A restricted place hides the entire mark.

The map lists a common ID with its places. Use `shift_read(annotation="annotations")` for the visible list and `shift_read(annotation="#42")` to see individual states. Reading the whole file shows all its visible IDs. Reading a section shows marks on the whole file and marks whose current ranges overlap that section. If Shift loses a range, the mark stays available for review on the file and the map. When another place on the same mark changes, matching sections still show the ID with `review`. Numbered reads keep the original lines.

A missing place remains attached even if it was the last one. Readable, unchanged evidence can match again when it returns. After restore to a different working tree, verify each place again. A change calls for checking the relationship. Other matching places can still contain outdated advice. If any place is outside the shared access rules, Shift withholds the common note as well.

To **find a mark again**, choose by place or by state. These queries leave the map history alone, even when the map was already read in full.

- `shift_read(annotation="at", path="src/check.ts")` finds marks attached to that exact file, including lost selections. This query and `sft annotations` also accept a leading `./`. A mention in the caption does not count. A matching line here can still have a problem at another place.
- `shift_read(annotation="at", name="glossary")` or `sft annotations --glossary` lists marks for the active glossary, including individual terms.
- `shift_read(annotation="review")` selects marks with any place outside `match` or `moved`. Shift preparation lists pending IDs when they fit. Go straight to a known ID for the revision and numbered places. Neither query confirms a claim.
- These lists show up to ten rows in numeric ID order within a text budget. An oversized row points to the full mark. Follow the returned call, for example `shift_read(annotation="at", path="src/check.ts", after="#19")` or `shift_read(annotation="review", after="#19")`. Results start strictly after that number, even if the mark was deleted. This is a live list. Start again to catch earlier IDs that entered review while you were working.
- In the CLI use `sft annotations src/check.ts` or `sft annotations --review --after 19`. JSON includes the visible total, review count, items and the last displayed ID as `next` when more remain. Use `sft sources` separately for claims with explicit source bindings.

After a rejected edit, reread the mark and locate the intended place by its path and selector before preparing another detach. Place numbers can change. If the storage process never started, check the runtime. If a creation reply is lost, repeat the same `annotate` call with the same revision. A completed creation returns its original receipt without refreshing evidence or creating another mark. This works while the mark is unchanged in the same working tree and access and settings still match. A later edit or deletion invalidates the retry. Shift retains an operation fingerprint, ID and initial revision even after deletion to prevent an old save from recreating the mark. The receipt contains no caption or source text. If the revision is lost or a retry fails, check by ID or place before preparing another creation. List all marks for a text-only note. For an uncertain edit or deletion, check the mark by ID first.

## Refresh the map

A standalone `shift_read(name="map")` compares current visible entries with the map supplied to this history and subsequent map results. It returns additions, updated entries and removals. With no changes it says `Map is up to date.` A change notice alone never consumes a map update. Each reader has an independent checkpoint. A new history starts with its own map. Without an available checkpoint a read can return the full map.

- To fetch details omitted by the startup budget or a selective outline, use `shift_read(name="map", missing="docs/setup.md")`. A file path, folder ending in `/` or knowledge name also selects outstanding marks explicitly attached to that location. For example, `missing="src/check.ts"` and `missing="runbook:release"` can find the same mark even when the code file has no map entry. The first match delivers the mark once for this history. A mention in the caption alone does not count. Other changes remain available. Use `missing="*"` for all outstanding entries.
- When a collection gains many assets, an ordinary refresh can summarize their names. A single addition stays visible. For several additions Shift compares the character lengths of the list and the summary. A summary such as ``Assets `docs/icons/` +200`` leaves all 200 names available through `missing`. A folder request includes earlier gaps there too. An unchanged refresh does not repeat the summary.
- A refresh names removed paths that this history received and counts unseen files removed from folded asset lists without revealing their names. Replacing files can produce both additions and removals even if the total stays the same. Individually described files and shared marks keep their own updates.
- For the entire current map use `shift_read(name="map", full=true)`. This also refreshes the checkpoint. Section, numbered and mixed batch reads keep their existing results and leave the standalone checkpoint alone.

The generated map puts Knowledge and shared Annotations ahead of the file inventory. Documents with descriptions come first, followed by described assets, documents without descriptions and assets without descriptions. Empty groups can disappear. A description belongs to the whole document. A section hint or a shared mark alone leaves the document in the undescribed group. Its address stays the same when you describe it.

When you understand a file or image you just examined, describe its purpose while it is fresh. Use [file descriptions](#private-hints-and-virtual-sections) for Shadow Docs and frontmatter for Managed documents. To describe an asset or list a path outside the configured sources, main can use these examples.

1. Call `shift_record(action="prepare", entry="docs/icons/")`. Check the existing description and the folder's purpose. Use a project-relative path with a trailing slash for a folder.
2. Call `shift_record(action="annotate", entry="docs/icons/", revision=…, replacement="Status icons for the checkout screen.")` with the returned revision. Use one line of up to 400 characters. Prepare again before correcting the description or removing it with an empty replacement.
3. Give important exceptions their own description, for example `entry="docs/icons/expired.svg"`. Use a folder description for a collection with one purpose. In a documentation tree, describe the documents individually and group only dedicated asset subfolders.

Shadow Docs inventories other visible files as assets in configured folders. Each asset belongs to one group. A file with an individual description counts as **individual**. Otherwise the nearest described folder inside a configured source covers it. Files with neither description count as **undescribed**. Documents always keep their own entries and descriptions. A folder listed manually outside the sources cannot cover a configured subtree.

For example, `1000 assets · 3 individual · 997 covered by folder` means every asset has a description. Only the three exceptions need their own rows under that folder at startup. In an undescribed folder, `240 assets · 5 individual · 235 undescribed` leaves 235 files without a description. The five described files appear in the described group. A nested collection keeps its own count. The [folder outline](#browse-folded-files-and-folders) shows the combined totals.

Use `shift_read(name="map", missing="docs/icons/expired.svg")` or `missing="docs/icons/"` for omitted names. The full map includes individual files. Marks, manual entries and asset rows share a startup allowance of 4,000 characters. Marks needing review come first, then other marks, in numeric order within each group.

For a manual entry, ask whether the label would still help a reader find the answer after it changes. For example, describe `src/payments/retry.ts` as “Payment retry conditions and limits”. A claim like “Retries three times on HTTP 429” can outlive that policy. Shift checks the target when saving the description. Later edits to the file do not flag that description for review. Keep the current rule in the source or in a record with [verifiable evidence](#check-knowledge-against-project-sources).

You can list `src/payments/`, `src/payments/retry/` and `src/payments/retry/check.ts` independently. Each manual entry describes just the named path. Inspect it with ordinary project tools. Adding it grants no file access through Shift and starts no scan of neighboring files. Hidden, excluded, private and linked paths are unavailable. Descriptions live in the private archive. A missing target disappears from the map and can return with the working tree. When you notice an outdated description while working there, correct it using what you verified. Helpers report the path, evidence and suggested wording to main.

At `shift(action="prepare")`, review pending hints and shared marks. Counts of missing document descriptions, individually described assets, folder coverage and uncovered assets come only from the configured Shadow Docs inventory. Files with a pending description have their own review count. The checklist is advisory. Shift does not track file opens for this purpose or require a sweep of the project.

## Settings

Edit `.shift/settings.toml` to change project settings. For a new project, see [Starting a project](#starting-a-project).

Under `[hints]`, `progress = false` keeps periodic context updates off by default. Set it to `true` for a short estimate every 50,000 tokens of growth. The separate `soft` option controls early shift reminders. See [Hints](hints.md#the-rule).

For board order, case defaults and interface language, see [workspace settings](workspace.md#configure-the-workspace).

### Documentation sources and modes

In a new project, edit `[docs] shadow` in `.shift/settings.toml` to change the source list. Keep `dirs = []`. Use `exclude` for translations or other paths to omit. The tool argument `sources` is never a settings key.

Existing settings retain their meaning. Update clients together before using new options. Version 0.63.0 understands both lists and all three Shadow Docs formats. It treats exclusions as exact paths and can remove newer keys such as `startup_tokens`.

- **Native** (`dirs = []`, `shadow = []`). Read and update documents using the project's usual tools and conventions. Shift leaves them out of the map and skips its formatting checks and table of contents updates. Leave existing documents as they are unless the work calls for a change.
- **Managed** (a nonempty `dirs` list, for example `dirs = ["docs", "AGENTS.md"]`). Shift maps the selected paths. Maintain [descriptions and section summaries](#usermd-glossarymd-shiftmd) there. Set `toc = true` to maintain tables of contents automatically. Omitting `dirs` currently selects `["docs"]`.
- **Shadow Docs** maps selected UTF-8 files (`.md`, `.mdx` and `.txt`) in the working tree. Use this mode for existing documentation with its own conventions. Only selected paths enter the automatic inventory.

```toml
[docs]
dirs = []
shadow = ["documentation", "README.md"]
startup_tokens = 12000
```

All three modes allow [manually listed paths](#refresh-the-map) and keep [local runbooks, experience and mechanisms](#knowledge-and-where-it-goes) in the map. User decisions, cases, ideas and shift history work the same way in all modes.

### Shadow Docs

Shift builds the map from visible files in the working tree and headings when needed. It checks for changes during use without a background watcher. The conversation keeps its original startup map and receives change notices. Read `shift_read(name="map", full=true)` for the current full map.

An empty map shows the configured sources that this reader can see. For example, `docs/` means Shift maps that folder, not that new documents must go there. A trailing slash marks a folder. An unavailable source is not an empty folder. With no sources configured, Native mode leaves documentation to the project.

A full session observation can retire a missing file's descriptions, section hints, pins and startup selection. Shift checks for physical absence again before saving. Exclusion, a hidden file, a link or an unreadable source is not proof of deletion. Recreating the file after a confirmed deletion starts with no active hints, even with identical text. Earlier versions remain in private history. A replacement between observations can look like an edit instead.

Switching to a branch without the document does not retire hints saved on another branch. Returning to the original text restores those hints. A staged deletion can be part of a checkout, so Shift waits for a later observation after the index agrees with the commit. Shift also leaves annotations alone when it cannot establish the same working tree and branch. Examples include detached or nested checkouts, hints edited across branches and older annotations without branch information. A project outside Git uses the working tree alone.

Follow the [walkthrough](workflow.md#use-shadow-docs) to find an exclusion rule and leave a shortcut for the next shift. Keep shared facts in the document. Use private hints to explain when to open it. The main agent can call `shift_guide(section="docs")` for examples.

Keep Managed roots empty when Shadow Docs is active. Directory depth and [path exclusions](#exclude-translations-and-other-copies) apply to both modes. Shift skips private records, main-only extras and linked files. It requires no frontmatter or summary comments. [Document checks](#check-documents-and-contents-lists) leave source files unchanged. Use `doc_outline` for heading paths and line numbers. For Markdown and MDX, Shift recognizes ATX headings (`#` through `######`) outside fenced code and leading frontmatter. An unnamed heading marks a boundary and has no address. A unique title or a path such as `Users → Refresh` selects a section. For indistinguishable siblings, open their parent or the file.

Files in `[files] always` load in full for main. The separate **Always** group lists readable project files once, outside the Documents budget. Open a listed file with `shift_read(path=…)` or in the [workspace](workspace.md#edit-documentation-and-user-decisions). Private notes such as `.shift/local-notes.md` can still load for main but stay out of this group. These files have no document addresses or private section hints. Worker and Sub sessions cannot open them.

### Check documents and contents lists

Set optional limits under the existing `[docs]` table. For example, `max_lines = 200` warns at 201 lines, counting the contents list and ignoring trailing blank lines. `max_description = 160` warns above 160 characters in the current private description. Omit either key to disable that check. Missing descriptions and hints awaiting review appear separately in `shift_setup`. Warnings after edits and at a shift never block work.

In Shadow Docs, `toc = true` checks existing contents lists against the document's `##` and `###` headings. It never adds or updates a list automatically. Leave it unset or false to skip routine checks. Run `sft docs check` for a read-only audit, including contents lists, local Markdown links and images, fragments in mapped Markdown and MDX, unclosed code fences and ambiguous full heading paths. The audit skips examples in code and treats TXT as plain text. Add `--json` for paths and line numbers. Check custom anchors and site-specific routes in the project's own renderer.

For [imported Markdown](#move-from-managed-to-shadow-docs), preview `sft shadow-toc` to update a list or `sft shadow-cleanup --toc` to remove it. Examine the proposed lines, especially any hand-written bullets between `<!-- toc -->` and `<!-- /toc -->`. Apply only the reviewed operation with the same command and `--revision REV`. Both commands leave summary comments in place. They skip archives, missing lists and malformed blocks. Removal also skips a list if joining its neighbors would change how Markdown parses the rest of the page. They rebind verified hints and descriptions while keeping existing doubts and affected virtual ranges for review. After an interruption or conflict, preview again.

### MDX and plain text

Shift reads MDX as source. It skips multiline JSX attributes, expressions and module declarations when scanning for headings. It never loads components or runs JavaScript. This is a static scan, so check the source for complex syntax. Use line ranges for MDX and text edits. A section inside a component can include the closing JSX tag. Plain text has no automatic headings. Use a virtual section to name lines in a `.txt` file. A literal U+FFFD character is valid. Malformed UTF-8 and NUL make just that file unavailable.

### Exclude translations and other copies

Set `exclude` under `[docs]` in `.shift/settings.toml`. In both Managed and Shadow Docs, a literal path excludes that file or directory tree. Patterns start at the project root and are case-sensitive. `*` matches within one name. A whole `**` component matches zero or more directory levels. Other characters are literal.

```toml
[docs]
dirs = []
shadow = ["docs"]
exclude = ["docs/draft.md", "docs/fr/", "docs/**/*.de.md", "docs/**/translations/**"]
```

This keeps `docs/guide.md` and `docs/api/guide.md` while skipping their German copies, the French tree, any translations folder under `docs` and one draft. Use `docs/*.de.md` for direct children only. Check the result with `sft map`. Exclusions take precedence over explicitly listed documents. They leave files and private hints intact. Removing a rule makes matching files eligible again. Update all clients before relying on directory rules or patterns. Older clients match individual paths only.

### Short addresses

The agent map groups files by directory. In Shadow Docs a decimal number identifies a document or local knowledge file in this worktree. Append the lowercase code beside a heading, at any depth. For example, `shift_read(ids=["125b", "127c"])` reads two sections in order. Use `doc_outline(id="125")` for the file or `doc_outline(id="125b")` for a subtree. An unavailable address rejects the batch by default. To keep the other results use `shift_read(ids=["125b", "127c"], partial=true)`. For a heading selected by title, use a path and `section` in place of the address. When Git exclusions do not protect the private registry, the map falls back to paths and keeps selective navigation. Refresh the outline or use the existing path forms. Keep paths in shared documentation.

Shift stores issued addresses in private history. Inserting a heading or changing body text preserves the other addresses. Each address requires a unique target and current access. A confirmed removal retires its address. Replacing a section with another of the same name between observations can look like a body edit. File numbers never transfer. A section code can be reused within its file after two more structural changes. Copy any generation suffix in full. An old `125b` cannot open `125b2`. A write returns the revision on the first line and affected addresses below. Other readers receive updates at their next observation.

To find advice that points to a changed section, run `sft docs mentions 125b` with the original ID. The command checks the live destination with shared reader access and searches current and pending private hints across visible Shadow Docs, even outside the startup budget. It returns the target path and line when available. A missing, retired or inaccessible target has the same result (`target: null` in JSON). The search still lists incoming mentions. Check any paths under `unavailable` before treating the list as complete.

Treat each match as a candidate. The words come from a private hint and can include an example or a quoted error. A current hint refers to its own source version. Open the destination and check whether it still supports the recommendation. For declared relationships, check `sft links PATH` and [`sft sources PATH`](#check-knowledge-against-project-sources) separately. Use paths here even if the old ID no longer resolves.

### Selective startup

For a repetitive reference, changelog or archive, use `shift_record(action="inspect", path=…)` for its navigation revision and choose useful entry points with `shift_record(action="selective", path=…, revision=…, sections=["Users → Refresh", "Recovery"])`. Use unique heading paths or verified virtual titles. Pins remain visible. The startup entry includes a hidden count. The [startup budget](#startup-map-budget) still applies. Open the full outline on demand. To remove the private selection, inspect again and use `shift_record(action="automatic", path=…, revision=…)`. Neither operation edits the source.

### Startup map budget

In Shadow Docs, `[docs] startup_tokens` defaults to 12,000 tokens. Use an integer of at least 64. Both visible document groups share one budget, including their headings, links and navigation instructions. Manual paths use the [separate allowance](#refresh-the-map). Knowledge, user decisions, the glossary and other records are separate. Shift measures the joined section with the local o200k_base tokenizer. If unavailable, Shift uses the UTF-8 byte count as a conservative upper bound and labels the estimate in the size report. Changing the setting affects the next start or shift. It leaves the delivered context and change notices intact.

If the map fits, every entry stays intact. Otherwise Shift folds expensive outlines first. A folded book keeps its path, verified description or description status, heading and virtual section counts, and file and outline sizes in characters and tokens when available. Short entries without descriptions may show just a path and heading count in parentheses. Links to knowledge and verified section hints take priority over plain headings. A long source with a short outline can stay open.

Before spending the reserve, Shift can reduce entries to paths alone. It drops small heading counts before size details for large books. When paths still do not fit, **Outside the startup budget** names the remaining files or groups them by folder with counts. A fixed reserve of up to 1,000 tokens pays only for this notice. If even the folders exceed it, the notice gives the total and points to the root. Review noisy roots and suggest better starting points. Check [Context size](workspace.md#read-the-context) for the complete list.

### Browse folded files and folders

- Use `doc_outline(path="docs/icons/")` for a folder summary, even when the folder contains only assets. Document totals distinguish described, undescribed, pending and unavailable files. Asset totals separate individual descriptions, folder coverage and missing descriptions. Formats come from file extensions. The summary includes all visible descendants once and shows up to ten formats and ten nested collections. Open a subfolder for its own totals.
- Use `doc_outline(path="./")` to browse the visible tree. The filter and page select document rows only. Folder totals stay the same. For example, `doc_outline(path="documentation/", filter="token", page=2)` returns the second page of matching paths or descriptions. Folder pages contain up to 50 rows.
- Use `doc_outline(path)` for a full file outline with line numbers. Supply `page` for 50 rows at a time or `section` for a unique heading and its descendants. Read the text with `shift_read(path, section)`. An explicit read of `map` and the workspace map retain the full outline.

### Private hints and virtual sections

When you work on a large or folded document, explain what it contains and when to open it. Check hints marked for review against the source. Add summaries where they improve navigation. If unrelated topics are hard to find together, suggest separate pages and check links. Keep a single reference or generated file intact and use private navigation. Read-only helpers report gaps to the main session. Missing hints never block a shift.

If the right section was hard to find, **which words did you search for that were missing from the map?** Once you have checked the answer, use those words in a hint. Skip the hint if the heading already suffices.

A file description explains its scope and when to open it. A section hint helps find one passage. Improve only the route that was hard to find. A [shared annotation](#shared-annotations) explains why places belong together. If the connection is already clear, leave it alone.

For example, a test fails only in a group. If the setup and reproduction sections are both easy to find but their relationship is easy to miss, one shared mark can say “Fails only in a group? Compare setup order with the reproduction steps.” If only the reproduction steps were hard to find, improve that hint. Add a mark as well only if the connection still needs explaining.

**If the answer changes tomorrow but this is still the right section, will the hint help someone find it?** Name a symptom or task. Keep distinctive search terms such as `E[42]`. Prefer “Session ends on retry? Check token renewal and reuse.” to “Retrying an old token ends the session.” Leave the current cause and instructions in the source. After an edit, consider new reasons to open the section even if the old hint is still true.

The main agent and workers with edit access can prepare a hint with `shift_record(action="prepare", path="documentation/backend/auth.md", sections=["Users → Refresh"])`. Check the numbered `source` and copy the entire `h-` revision from the same result. Use `shift_record(action="annotate", path=…, revision=…, section="Users → Refresh", replacement=…)`. The revision covers the returned ranges, including nested sections and passages entirely inside them. A section revision cannot authorize a file description.

If you intend to annotate, start with `prepare` instead of reading the same sections twice. Even for one heading, pass `sections` as a list. If you have a short address, use the path and full heading from `shift_read` or `doc_outline`.

- **You know the targets.** List them together, including nested headings: `sections=["Users", "Users → Refresh"]`. Shift returns the overlapping text once and reports both hints. Preparing just `Users` covers the nested text but may not show the hint for `Refresh`.
- **You notice another target later.** If you still have its complete, current source from the preparation and need only its hint details, use `shift_record(action="inspect", path="docs/auth.md", sections=["Users → Refresh"])`. Use the original covering `h-` to save, not the inspection's `a-`. Inspecting does not refresh a stale preparation. Prepare again if the target is outside the range, the source is missing or the context is incomplete. Resolve any ambiguous heading or missing dependency before saving.
- **You need the file description.** Prepare with the path alone. Compare the current purpose with `previousDescription` when a change needs review.

Before replacing a hint, check `summary` or the `unverified` wording and the reason for review. Keep useful search terms from the old hint. For example, if a section still helps recover a renamed heading, keep that route when adding a symptom about a missing link. Save related hints together in one request.

Use `shift_read` for mapped documents and named records. `shift_record(action="confirm")` checks a named mechanism, not a document hint.

Each named section can have up to 4,096 lines and 262,144 UTF-16 units, including the heading and internal line breaks normalized to LF. Shift checks sections separately before combining ranges. If a section is too large, `prepare` returns the size and limit instead of source or revision for that file. Choose smaller headings with `doc_outline`. To read the entire parent for nested hints or pins, explicitly set `allowLarge=true` with `sections` on the request or its target. This does not raise the limit for a saved passage.

Prepare again after a save or conflict. Changes elsewhere in the file also invalidate the preparation. The revision ties the write to the response Shift formed. It cannot prove the host displayed every line or the reader understood it. A save receipt, a numbered source edit revision and an inspection alone cannot authorize a new hint. Do not use manual CLI confirmation to bypass a failed preparation.

Use `shift_record(action="prepare", path="docs/guide.md")` for the description alone. This returns the description, its review state and previous text when pending, counts and a revision without sending the source. Save with `action="annotate"`, the path, revision and `replacement` alone. In a batch give just the path for that target and save one description hint. This revision cannot authorize changes to sections, pins or heading selection.

For a planned description, prepare before reading the file with your usual tools. A change to the file or hints after preparation invalidates the revision. If you read first, the revision cannot detect a change before preparation. Reopen the current source when the purpose may have changed or you only know it from a handover. If you already know the document, you can save without reading it again.

Use `shift_record(action="prepare", path="docs/guide.md", full=true)` for the entire numbered source, including when saving a description and section hints together. Choose either `full=true` or `sections` on each request or batch target.

Use `shift_record(action="inspect", path=…)` for the description, navigation revision (`a-`), counts and pending hints without the source. With `inspect` or `prepare`, pass `sections` for just those entries and file-wide counts, including `counts.review`. For all sections and earlier hints use `inspect` with `details=true` on a single document, or add `details=true` to a full preparation. Only current checked hints belong in the map.

An inspection revision still works for [startup selection](#selective-startup) and removal. Use an empty replacement to clear a hint. If a heading disappeared, use its full title from the review list.

Prepare several documents with `shift_record(action="prepare", targets=[{path:"docs/auth.md",full:true},{path:"docs/recovery.txt",full:true}])`. Each result gives the requested preparation and revision or a file error. Save a description and several hints with one revision per file.

For one hint use `replacement`. For a batch, put `hints` inside each entry of `targets`, even for a single file. A top-level `hints` or `ids` passed to `shift_record` is invalid. If Shift rejects the arguments before saving, correct the request and reuse the preparation only if the source and hints are still current.

```json
{
  "action": "annotate",
  "targets": [
    {"path":"docs/auth.md","revision":"h-…","hints":[
      {"replacement":"Check session renewal."},
      {"section":"Users → Refresh","replacement":"Find token expiry rules."}
    ]},
    {"path":"docs/recovery.txt","revision":"h-…","hints":[
      {"section":"Retry","lines":"7-12","replacement":"Check recovery limits."}
    ]}
  ]
}
```

Use each section and description once per file. A failed hint leaves that file's entire selection unchanged. Other files can still succeed. Check the [individual results](#layout). Keep pinning, startup selection and mechanism checks separate.

To name a passage in plain text, prepare with `full=true` and pass a unique title and inclusive lines. For example, use `shift_record(action="annotate", path="documentation/manual.txt", revision=…, section="Token renewal", lines="7-12", replacement="Check before changing expiry.")`. The same title works in the map, outline, web reader and `shift_read`. Use the current lines and an empty replacement to keep just the title. Use `lines="remove"` and an empty replacement to delete the virtual section. For a source edit, use the [document revision](#layout) from a numbered read. If the edit moves lines, refresh the numbers before another edit or annotation.

### Review a changed hint

After a source edit, run `shift_record(action="inspect", path=…)` again. A file description covers the entire version. A section hint can stay verified when a passage moves.

Inspection reports the location (`exact`, `moved`, `changed`, `ambiguous` or `missing`) and hint state (`verified`, `empty` or `review`). Exact passages can survive line shifts and CRLF changes when their context and referenced definitions still match. A moved virtual passage needs at least one matching neighbor from the original selection. Without one, the only surviving copy could be an old example. Check the proposed lines before using the advice. A changed value, negation or link destination needs review. Each recipient gets a notice when a hint enters or leaves review. A fresh Shadow Docs map shows pending counts beside the affected files. If the budget hides details, use `shift_read(name="map", full=true)` to find the files. A child without Shift tools can report the pending review to the main agent. Reading a passage does not clear its review. Open `doc_outline` for the reason and any candidate lines. A `candidate` only suggests where to look. A virtual section under review cannot be read by name. Prepare the whole file to check its current lines. A real heading remains readable when its summary needs review. Use the prepared revision to [annotate](#private-hints-and-virtual-sections) or [pin](#pin-a-passage) the checked passage again. Ambiguous or missing passages never redirect a read. Returning to a previously annotated version restores its hints in the same tree. A restore elsewhere requires review. Identical text can have a different purpose on another branch.

Use `sft docs review` for all visible documents or `sft docs review docs/guide.md` for one. If a useful hint disappeared from the map, try `sft docs review --search "retry delay"`. This matches a literal phrase in pending titles and previous advice, ignoring case. It does not search the current source or older history. The `previous` field is **unverified advice**, not a quotation from the current document. Open the source before using it.

Inspection and CLI review include `checks` on pending section hints without needing the earlier file:

- `text` and `dependencies` compare the section and its recorded context separately. Dependencies include the heading path and referenced definitions, not external code. Missing or ambiguous ranges and suggestions for virtual passages give `unknown`. A legacy hint with no anchor reports `baseline: unknown`.
- `neighbors: changed` means the passage no longer matches its saved surroundings. A short answer between blank lines can need review even if only another section changed. With no saved neighbors to compare, it reports `neighbors: unknown`.
- `extraLines` means removing one group of `count` consecutive lines would reproduce the saved section text. `within` gives the inclusive line range to read. It can be wider than the group when repeated lines allow several placements. Check whether the addition changes the advice, even if the old words all survived.
- One addition can explain several nested hints. Shift checks each section against its own saved text fingerprint. `insertion: limit` means the search could not run to completion. Try just the section of interest or request it together with a smaller changed subsection.
- `wrapping: equivalent` means the same section matched after joining soft line breaks in plain Markdown paragraphs. Other lines and recorded dependencies must still match. New section hints can keep a private fingerprint for this check, not a copy of the text. An older hint may lack that fingerprint. Changes elsewhere in the file need not prevent this local match.

When `text` matches but `dependencies` changed, check the heading context, code blocks and referenced definitions. For example, `[steps]: local.md` can change to `[steps]: ci.md` outside the section. For a single unambiguous Markdown reference, a scoped preparation can show the current external `definition` with line numbers. Long definitions show only the range. This context does not extend the writable range. Check the current destination before repeating advice that depends on it.

These optional clues do not confirm a hint, move its baseline or put it back on the map. An absent clue proves nothing. You can still review the current source and update the hint normally.

To measure a change, supply the **complete earlier file** that the hint was saved against. Shift does not keep that file for you. Use a local copy or pipe the original bytes with `--from -`.

```sh
sft docs review docs/guide.md --from earlier.md --json
```

Compare `previousLines` with `candidate`. Each pending hint has its own baseline, even in one file. A missing baseline in an older record, a mismatch, a missing range or a comparison limit gives `change.unavailable`, not zero. A file description compares the entire text, including the final newline. Section comparisons use the same line ranges and CRLF normalization as the anchors. For a virtual passage the measurement describes a candidate only. The report does not store the supplied text or change the map.

- `tokenEdits` counts insertions, deletions and replacements in order. `tokenChangePercent` divides that distance by the longer token count and multiplies by 100. Words, numbers and punctuation count; whitespace does not. Check `textChanged` and `dependenciesChanged` separately.
- `shingles.jaccard` compares the distinct overlapping nine-token sequences, from 0 to 1. Short passages omit it. Reordering or dropping repeated paragraphs can leave this score at 1. Neither score verifies advice.
- Comparisons accept files up to 1,048,576 UTF-16 units each, passages up to 262,144 each and a combined passage budget of 1,048,576 per report. If the differing token spans multiply to more than one million, the edit distance and percentage are `null`.

If `change.reflow` is true, the only change was soft line wrapping in a single plain Markdown paragraph under a heading. To carry forward the existing hint, use its full heading path and the revision from that preview:

```sh
sft docs confirm docs/guide.md --from earlier.md --reflow 'Guide → Setup' --revision REV
```

This rechecks both versions and confirms only that hint. It cannot confirm a file description, virtual passage, pin, MDX or plain text file. Review changes to wording, markup, code, references and other paragraphs manually.

### Confirm several hints

Run `sft docs review --json` for pending entries with prior text, reasons, candidate lines when available and a navigation revision per file. An empty title denotes the description. Read the current sources and select only entries you verified. Pass a JSON array to `sft docs confirm --from FILE` or pipe it with `--from -`. Use one object per file.

```json
[{"path":"docs/auth.md","revision":"a-...","description":"Check session renewal.","sections":[{"title":"Users → Refresh","summary":"Check token expiry."}]}]
```

Use the exact title. For virtual sections and pins, include current inclusive `"lines":"7-12"` and a `summary` string, possibly empty. A pin stays pinned. Resolve ambiguous matches separately. Omitted entries stay pending. Shift checks the settings, source and annotations again and saves each file's selection together without editing the source. A conflict leaves that selection unchanged and returns a nonzero exit status. Check `confirmed` and `conflicts`, reread the affected files and submit only outstanding work.

### Pin a passage

Check the numbered source from `shift_record(action="prepare", path=…, full=true)`. Use its revision in `shift_record(action="pin", path="documentation/manual.md", revision=…, section="Recovery rule", lines="7-8")` with a unique virtual title. The map shows the verified lines from the working tree. Pin only short rules needed on every task. The startup map keeps pins ahead of other hints and reports if even the paths and pins cannot fit together. Read the full map for omitted pins. The `max_pinned` setting warns about their combined length without removing them. Shift keeps the anchor private and leaves the file untouched. An optional `replacement` supplies a short outline hint. Check the location with `doc_outline` or `inspect`. If the passage changes or becomes ambiguous, check the source and pin it again. To keep the virtual section without pinning it, use `annotate` with its current lines and a summary. To delete it, use `annotate` with `lines="remove"` and an empty replacement.

### Move from Managed to Shadow Docs

Try the migration on an isolated copy first. Keep Managed if you need automatic tables of contents or private documentation roots such as `.shift/docs`. Check the Managed roots in `.shift/settings.toml` before using `--clean`. Create the file first if missing. Back up the checkout and private records together. Pause other editors during the switch.

| Goal | Preview | Apply the reviewed plan |
|---|---|---|
| Copy hints only, keeping settings and files unchanged | `sft shadow-import` | `sft shadow-import --revision REV` |
| Import, switch public Managed roots to Shadow Docs and clean Markdown | `sft shadow-import --clean` | `sft shadow-import --clean --revision REV` |
| Clean previously imported files after switching | `sft shadow-cleanup` | `sft shadow-cleanup --revision REV` |

Use the revision from the same preview. Add `--json` to inspect paths, descriptions, section hints, conflicts and the original line numbers of comments to remove or retain. Resolve conflicts and preview again. With a copy-only import, switch manually by setting `dirs = []` and putting the same public roots in `shadow`. Only `.md` files qualify for import and cleanup. Shadow Docs can also map `.mdx` and `.txt` files under those roots.

Cleanup removes a standalone `<!-- shift:summary ... -->` on the first nonblank line under an eligible `##` heading. It skips archived documents, ambiguous headings and examples in code. A comment added or revised since import stays in place. For older imports without a per-comment receipt, Shift needs a matching saved hint. It preserves private edits and deletions. It rebinds verified hints to the cleaned text. Existing doubts and passages crossing a removed line still need [review](#review-a-changed-hint). If you already stripped comments manually, restore the original bytes before previewing or check the affected hints individually.

Read the remaining markup in context. Keep metadata, tables of contents and public warnings that readers or other tools use. Move private advice to [navigation hints](#private-hints-and-virtual-sections) or [pins](#pin-a-passage) where appropriate. Imported files still use the archive flag and public pins from the checkout. Compare `sft map`, `sft links` and section reads.

Shift saves annotations for both versions before switching settings and replacing files individually. If interrupted, check which mode is active. Preview again with `sft shadow-import --clean` in Managed or `sft shadow-cleanup` in Shadow Docs. Review the remaining changes before applying the new revision. Switching the settings back alone cannot restore removed comments.

When an open chat switches between Managed and Shadow Docs, Shift announces the new mode once. Reread the map for the current section names. For documents visible in both modes, the notice lists files whose text changed during the switch. It ignores the generated table of contents and differences in heading paths. Later edits identify sections as usual. Each observer keeps its own place, and the map already in the conversation stays intact.

### Settings upgrades and defaults

Starting Shift creates `.shift/settings.toml` with project defaults; a session start upgrades it. The top-level integer `schema_version` describes the file format independently of the plugin release. An unversioned file and an explicit version 0 use the same migration to schema 1. It retains supported values, fills missing defaults, transfers a former external map as described above and drops unsupported keys and tables, including the obsolete `[docs] max_chars`. Existing choices such as `enabled = false`, an explicit user path and `knowledge = "split"` keep their meaning. Optional examples in the generated file are comments: uncommenting a user or glossary path selects a physical file, and choosing a knowledge placement records the user's decision.

Schema 2 replaces `history_limit` with `[history] full` and `brief`. The old effective limit N (1 through 10) becomes one full letter and N minus one descriptions. New projects start at 1 + 9. Schema 3 removes the retired tracker preparation setting. An unversioned project runs all migrations. Shift places an English help comment immediately above each setting and commented example. Existing values and user comments are retained.

An already current file may omit defaults. At the next session start unknown settings are removed and missing help comments are supplied. Repeated starts preserve the resulting file byte for byte. A newer schema, an unreadable file, a malformed line or an invalid supported value leaves the file in place and reports the problem. Ordinary tool calls read settings without upgrading them. Paths are project-relative. The syntax supports flat tables, booleans, numbers, quoted strings and single-line string arrays. The default `shift_setup` report shows effective values and which settings are explicit.

A future schema change with a rename or a change in meaning must translate the previous schema before removing retired keys. Apply each missing version in order, validate the resulting document and write its final version only after its storage changes succeed. Never infer a file version from the installed release.

By default, Shift adds `.shift/` to the project repository’s local exclude file, including during migrations in disabled projects. The `commit` setting controls project Git visibility. [Private memory backups](#private-memory-versions) use a separate repository.

## Saved shifts

After saving the letter, call `shift(after="wait", review="updated")` if you changed reviewed material and need user input. See [the shift loop](concept.md#the-loop) for the other cases. The tool reads the current working letter automatically. Older calls can still pass `action="execute"` and an explicit letter name or project path. A missing or invalid selected file stops the shift.

The opening paragraph of “Where I am” supplies the history description. Put the essential work and result in two or three sentences (up to 400 characters). Following paragraphs and block elements stay in the full letter. Older clients can still supply an explicit description through `about`. A restore includes the current opening once in that letter and preceding history according to the project settings.

An explicit restore picks the letter waiting for that chat, even if another chat saved a newer shift. With no waiting letter it picks the latest saved shift in the project, which can be unfinished. Check the outcome before continuing.

If the first user message in a new main chat arrives without a restore or local delivery, Shift can offer the most recent completed shift by ID. It must still be waiting in another chat with an explicit `after: wait`. A more recent completion rules out all older offers, even if that completion is later deleted. No letter text enters the hint.

Use `shift_history(action="take", id="…")` to read that letter alongside the current board. The archive checks the exact ID and records this read once per receiving chat in one transaction. It leaves the original wait and delivery receipt alone. A concurrent change can invalidate the offer. If the response was lost, use `read` with that ID while the snapshot is retained. Reconcile Next with the current board and the user's latest request.

`shift_history` lists retained IDs, including unsuccessful attempts. Each page reads up to 50 entries. On pages with multiple entries, each header shows the position on that page, such as `[2/5]`. Pass its oldest ID as `before` for the preceding page. Use `shift_history(action="read", id="…", name="board")` for a saved record. The default is `letter`; `about` and `settings` select metadata and configuration. Use `compare` with two retained IDs in either order, `export` to retrieve the ID and `records` keyed by name as JSON, or `search` with text to find saved shift records. `delete` removes an eligible shift.

Acceptance saves the letter and records before the harness lets go. The file list stays fixed from then on. Use `sft history ID` or `shift_history` for these records. The [Shifts view](workspace.md#read-the-context) shows the startup context that the adapter prepared separately. Shift records the outcome and available token counts before and after the shift in `about.md`, alongside the agent’s `review` value. The host keeps its own digest. Earlier snapshots can contain `summary.md` and `summary_chars` or lack `review`. If a running adapter still sends the previous format after an update, the archive discards the digest and its length while preserving the shift ID, token counts and delivery state.

A single transaction records completion, protects waiting letters and rotates the oldest completed shifts. The history window holds ten completed shifts by default. When shift 11 completes, the window contains shifts 2 through 11. The agent receives letter 11 in full and short descriptions of shifts 2 through 10, oldest first. Their full records can be opened by ID. Set `[history] full = 2` and `brief = 18` to retain twenty shifts. After shift 21, descriptions 2 through 19 appear first, followed by the full text of letter 20 as historical context, then the current letter 21. Only the current board and session records are delivered. Only completed shifts fill earlier full and brief slots. With a short history the most recent available letters fill the full slots first. An explicit wait expires when a full window of later shifts has completed. The first window after upgrade also protects preexisting waits. Time spent idle, failed attempts and acknowledgments do not advance the grace period. Before expiry the returning chat receives its own letter with a caution if other shifts have completed. After expiry it receives a short notice once. Expiry never counts as delivery and never deletes a working letter.

Pending and unsettled shifts, unconfirmed continuations and waits with an unknown mode stay protected from automatic rotation. Only the user should [discard an interrupted snapshot](workspace.md#read-the-context), after stopping the original session. Identical record contents share a SHA-256 key. Every retained snapshot names all its contents, so deleting a shift leaves the others independently readable. If settings cannot be read, including when a parent directory denies access, settlement and delivery receipts still succeed with rotation deferred. Rotation resumes at the next completion or receipt with valid settings. Freed database pages are reused for future writes.

To transfer a project, stop writers and copy the whole `.shift/` directory along with any project files selected by settings. The next session restores the saved letter. Use `sft case list` to open the transferred case board. Diverged copies have independent histories.

## What the mod refuses

In a project that has not started Shift, every tool but `shift_start` is refused, whatever the harness registered.

Preparation takes only `action="prepare"`. Submitting a shift requires `review="updated"` or `review="no_changes_needed"`. The agent [reviews the affected material](concept.md#the-loop) once for the stretch, including newly verified procedures and pitfalls. Shift validates the supplied value and record formats. The agent judges whether anything is missing. If an upgraded client still shows the old arguments, reload its tools before retrying. A shift accepted by an earlier version can finish with its original metadata.

Omit the legacy `about` argument. A missing or blank string uses the opening paragraph of **Where I am** for the history description. A nonblank description must fit on one line. The same 400-character limit applies to either source.

Before saving a letter, Shift checks its four sections, the board, user rules, glossary, knowledge files, settings and git exclusion. A refusal identifies the affected record. The archive compares the snapshot with the same chat's last completed shift to detect unchanged work. A failed attempt can be retried. `shift_setup` checks the current project records on demand.

Shift checks changed records individually during work. It uses database revisions or file modification stamps to identify candidates, then compares fingerprints to skip unchanged text. A validation warning names the record and the problem so the agent can finish an edit in several steps. Checks across records run before the shift. [Change notices](#usermd-glossarymd-shiftmd) separately tell each session which sources to reread, including when the author of an edit is unknown.
