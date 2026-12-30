# Working memory and saved shifts

- Board and project tasks
  - Case reads and the board snapshot
  - Current focus
- Decisions, glossary and map
  - Map and annotation titles
  - Change notices and the document cache
- Saved shifts
  - Restore a waiting letter
  - Retention and transfer

[Project records](records.md) belong to the project. The working letter follows the current chat. Use [cases](cases.md) for the outcome of an individual task.

## Board and project tasks

Start a working letter when a result would be costly to reconstruct. Copy the four level-two headings exactly as shown, without a trailing colon. Put the content on the next line. Put the [result and evidence](#saved-shifts) in `## Where I am`, the next action and completion check in `## Next`, remaining uncertainties in `## Unverified` and constraints in `## Hold`. Write `none` for an empty section. For unfinished work, use the letter’s existing sections to record what has been verified, what to do or observe next, and which result will finish the task. Track cases on the Shift board and keep case-specific decisions on the card. A shift can proceed without a case. Put the card ID and next concrete step in the working letter when a chat needs to resume a tracked case.

### Case reads and the board snapshot

To read a case or epic, use `shift_read(case="CASE-1")` with its actual ID. Use the selector alone. If you need to find the ID, `shift_read(case="list")` gives current cards and `shift_read(case="archived")` gives archived cards. Lists show the ID, kind, status, title and parent. A single card includes its details, decisions, sources and comments. Follow `parent` to the epic or `children` to its cases. Reading a missing collection returns an empty list. An unknown ID returns an error.

The main chat sees up to five unarchived In Progress cards beside the board on a whole, unnumbered `shift_read(name="board")` and when a shift returns. Each row gives an ID and a short title. The order carries no priority. Use `shift_read(case="list")` for the rest. This snapshot stays outside the board text and revision. Numbered and section reads, saved boards and the editor show only the authored text. If the case store is unavailable or no cards qualify, the list is absent.

Workers and Sub sessions with tools can read cards on demand. They never receive card contents automatically. They must send findings to the main chat without commenting or changing cards.

For an edit the main agent reads the current revision with `shift_tasks(args=["case","show","CASE-1"])` using the actual ID. The terminal equivalent is `sft case show ID --json`. Ideas and their points stay separate from tracked work. An epic groups related cases by ID. Each case keeps its sources, criteria, decisions, comments and final summary under a stable project-local ID. [Workspace guide](workspace.md)

### Current focus

The shared board returns in full. Keep it within 150 lines, omit dates and write `none` for an empty section. Read it when starting work in an existing project. Under `## Goal`, use an unordered list by default, one stage outcome per bullet. A single goal in prose is also valid. Under `## Current focus`, describe what is underway toward those goals, including temporary conditions that affect other chats. Explain why this work matters now. Keep status lists on the case tracker. During preparation Shift flags closed card IDs mentioned in Current focus. Check whether the linked condition still applies before removing it. Shift never edits the focus automatically. Remove completed work and expired conditions. Record outcomes on the relevant case and keep release history in the changelog. The letter carries the individual next step. Durable design belongs in its document, user policy in the user record, and reusable lessons with project knowledge.

Before shifting, give the board both required sections. When revising an older board, carry forward any constraints that still affect current work and move lasting knowledge to its destination. Saved snapshots retain their original board text.

## Decisions, glossary and map

The main session receives the available records at startup. The next opportunity to deliver a fresh block after a shift depends on the [host](adapters.md#slots). Workers receive the map, glossary and applicable decisions. Only main can change decisions, map rules, the board and letters. Extra files selected through `[files] always` stay private to main.

Read the full record with `shift_read(name="decisions")` before editing. Workers receive only rules for their role, without an editing revision.

The [built-in rules](workspace-context.md#read-the-context) live in the startup instructions. Shift counts them separately from the decisions record.

- **decisions** holds the user's project decisions. Write each rule as a bullet with a second line of `Permanent` or `Until <observable outcome>`. Group permanent rules by recipient. To target one role, use the same `Permanent main` or `Permanent worker` on each permanent rule in that group. Plain `Permanent` defaults to `all`, so existing shared groups need no conversion. Temporary decisions always go to both roles. The optional prefix `[tasks ID, ID] · ` links a rule to related cards.

  Shift filters new session blocks. The complete record remains available for editing and in saved shifts. A host can copy previous messages into a child, and processes with file access can still read project data. Update every host before using targeted rules. Older versions may send the full record and reject the new duration syntax.

  Give each independent requirement its own bullet. Keep wording that determines meaning. Combine only duplicates or refinements of the same requirement. Never merge independent rules just to save space. Keep procedures in skills and reusable findings in project annotations. Shared project contracts belong in project documentation.

  The `decisions` record has no line limit. Review its token cost at 3,000 and 5,000 tokens per role. The main and worker totals include file framing and visible decisions. Built-in rules count toward instructions instead. An upward crossing for either role gives the main agent one short reminder in the write result or the existing change notice. A drop below a threshold allows another reminder on the next crossing. Opening a large record or resuming a session does not trigger reminders. If the local tokenizer is unavailable, reports label their estimates and automatic reminders stay quiet. Size never blocks a save or shift, truncates a rule or changes recipients.

  Keep the requirement the user chose. For example, if the user requires a second review before publishing, record that rule. Shift already explains [who can make a shift and what workers can access](workflow.md#client-profiles). Omit that explanation from decisions.

  Keep decisions about an individual case on its Shift card. Use temporary user rules for project-wide constraints with an observable end condition.

  When closing a case, preserve any lasting project rule in decisions and useful knowledge according to the documentation rules. Remove expired rules and empty groups without separate approval. If a legacy case section still contains an active decision, keep it until the decision is recorded on the card or its condition expires.

  Before a shift and when a decision changes, review only the affected user rules. Revise the existing rule in place when the user changes it. A card closing fulfills an expiry condition when the rule names that closure. Keep an ambiguous rule in effect and ask the user when its meaning or expiry affects the next action. Remove exact duplicates when revising the record. Convert free-form decisions to scoped rules before a shift.
- **glossary** holds project vocabulary and meanings agreed with the user. Shift supplies its own terminology in the instructions and leaves existing entries alone. Give each term a `## <term>` heading and a one-line `Means` definition. Add `Variants` for other spellings, `Avoid` for misleading names and `Where` for scope. Use `Unconfirmed` until the user verifies an inferred meaning.
- **map** contains the user's rules for keeping knowledge and a map. Read the complete current map with `shift_read(name="map", full=true)`. In [Shadow Docs](shadow-docs.md#shadow-docs), Shift builds it at read time, including when the project has no map record. The rules remain separate from the generated entries.

### Map and annotation titles

Shift computes the current map in memory. It preserves authored rules outside the generated block. It never writes the computed entries back to the record or the source documents.

After changing code, check the relevant sections in the map and pass the changed paths together to `docs_mentioning(files=["src/a.ts", "src/b.ts"])`. The result lists each matching document once without repeating the input filenames. The search ignores folders and matches whole names. `No matches.` only means the names were absent from the documents visible to the caller. A section can still describe the behavior. Pass even one path in `files`.

For [annotations](annotations.md), lead with a useful question or short finding. The same ID remains on the map when the text grows. Heading paths are available on request. Open a linked file to verify its details.

### Change notices and the document cache

A new stretch receives the current map for its role and [source list](shadow-docs.md#documentation-sources). Within a stretch, the original session block stays fixed so that edits preserve the cached request prefix. A change notice adds a pointer to the new turn. Use the current record when it supersedes an earlier instruction. Each main and worker session compares mapped documents, local knowledge and its shared records against its own observations. Main sessions also check working records and settings. A change notice identifies a new or deleted path, an affected section or, for short unsectioned files, a range of lines when available. Notices shorten headings longer than 120 characters with a trailing `…`. Use the current short address or open the file by path to see the full heading. Open the current source before acting. Notices omit body text and revision tokens. For an internal record, a notice can identify a direct change through the web editor, CLI, main agent or a worker with [shared edit access](workflow.md#client-profiles). Shift compares the previous and saved revisions in SQLite with the recipient's observations, independently of Git. Skipped revisions, deletions and unconfirmed file edits receive no source label. Hidden rules never trigger a visible change by themselves. Changes to private Shadow Docs hints also prompt a reread. Cases and ideas stay outside this check.

A quick check compares file timestamps and sizes. The first check after 20 seconds, a restored checkpoint or a new hook process also compares fingerprints. The deadline lives only in memory.

Shadow Docs shares a disposable index in `.shift/documents.db` across clients of the same working tree. Each scan discovers visible paths again. It can reuse an outline and fingerprints when the file identity, size, modification and status times, parser version and annotation revision still match. Shift rechecks recently written files by content until the timestamps have settled. On a timestamp-only change it can reuse the outline after checking the digest. A direct document read always opens the current file. A filesystem that silently preserves every tracked attribute across a rewrite can leave the cached map stale.

The index stores navigation data and fingerprints. It never marks a change delivered. When Git exclusions cannot be verified, Shift can build the map without saving the index. No background watcher runs. A missing cache can be rebuilt from the documents and the private annotations in `history.db`. Losing the cache invalidates outstanding document edit revisions.

Reading or saving in one session leaves the other sessions' observations intact. A confirmed write can advance the writer's observation silently. A shell command alone leaves authorship uncertain, so even its own edits can trigger a notice. Checks run at [host delivery points](adapters.md#slots). Changes can coalesce between observations. An edit reverted before the next check can go undetected.

Previously imported documents retain their recorded archive and public pin behavior. Use [private pins](document-hints.md#pin-a-passage) for new highlights.

## Saved shifts

A saved shift identifies its mode with one `after` field. Only an explicit `after: wait` can offer an unread letter to a different chat. Duplicate or unknown fields cannot authorize recovery.

On confirmed automatic replacement, a valid private working letter can become a completed snapshot marked `after: native`. An unchanged letter revision does not generate repeated entries. Shift never creates a wait for this snapshot. It offers the matching letter only to its own main session and branch, with the current board. A changed board, later letter or competing wait can prevent automatic delivery. Check current records with `shift_read`. Use an explicit restore to inspect a saved snapshot.

The [window summary on Home](workspace-context.md#read-saved-shifts) records counts by annotation ID and the paths of described files in the same transactions as the writes. Each client and private letter session has its own counts. Accepting a shift sets the cutoff. A definite failure rolls the counts back into the open window. An uncertain replacement keeps them separate. Automatic replacement ends the window even when a missing letter prevents a snapshot.

Tracking keeps up to 64 recent open windows and 1,024 distinct IDs and file paths each per window. A missing baseline for an existing letter, an unresolved earlier shift or a truncated set can leave a partial window. Completed counts follow snapshot retention and the history backup option. Open counts stay local. Neither the letter nor the prepared prompt includes the summary.

For a [user-requested shift](concept.md#the-loop), the agent prepares, reviews the records and saves the letter. It submits `shift(after="wait", review="updated")` if it changed reviewed material, or `review="no_changes_needed"` otherwise. A missing or invalid letter stops this request.

An [early continuation](adapters.md#slots) uses `after="continue"`. The archive protects the letter until delivery. If the next turn cannot start, send a message in the same chat or restore the saved shift. A pending continuation never becomes an offer to take a wait from another chat.

The opening paragraph of “Where I am” supplies the history description. In two or three sentences (up to 400 characters), give the task, result and key decision. Put transient details such as running processes in later paragraphs and the next action in “Next”. Treat prior descriptions and letters as history when restoring a shift. Following paragraphs and block elements stay in the full letter. A restore includes the current opening once in that letter and preceding history according to the project settings.

### Restore a waiting letter

An explicit restore picks the letter waiting for that chat, even if another chat saved a newer shift. With no waiting letter it picks the latest saved shift in the project, which can be unfinished. Check the outcome before continuing.

If the first user message in a new main chat arrives without a restore or local delivery, Shift can offer the most recent completed shift by ID. It must still be waiting in another chat with an explicit `after: wait`. A more recent completion rules out all older offers, even if that completion is later deleted. No letter text enters the hint.

Use `shift_history(action="take", id="…")` to read that letter alongside the current board. The archive checks the exact ID and records this read once per receiving chat in one transaction. It leaves the original wait and delivery receipt alone. A concurrent change can invalidate the offer. If the response was lost, use `read` with that ID while the snapshot is retained. Reconcile Next with the current board and the user's latest request.

When there is no eligible letter, the first user message in a new main chat can carry a short notice about the newest unfinished explicit wait. A `pending` attempt has no recorded outcome. An `unsettled` attempt lacks confirmation of replacement or settlement. The notice gives the ID and state without the letter or its description. A newer completed shift does not resolve an earlier interruption.

If the attempt matters to the current task, inspect its status with `shift_history(action="read", id="…", name="about")`. The notice leaves the snapshot intact. It cannot authorize `take` or start a turn. Workers and Sub receive no recovery notices.

### Retention and transfer

Copy the shift ID from the letter or history list. Shift shows the hexadecimal counter without leading zeros. For example, `s-7` opens the same snapshot as `s-0000000000000007`, and `s-10` follows `s-f`. Use either exact form in `shift_history` or `sft history`. A partially padded ID such as `s-07` is invalid. Exports, JSON from the CLI and delivery receipts keep the full archive key.

`shift_history` lists retained IDs, including unsuccessful attempts. Each page reads up to 50 entries. On pages with multiple entries, each header shows the position on that page, such as `[2/5]`. Pass its oldest ID as `before` for the preceding page. Use `shift_history(action="read", id="…", name="board")` for a saved record. The default is `letter`; `about` and `settings` select metadata and configuration. Use `compare` with two retained IDs in either order, `export` to retrieve the ID and `records` keyed by name as JSON, or `search` with text to find saved shift records. `delete` removes an eligible shift.

For either explicit action, acceptance saves the letter and records before the host replaces history. The file list stays fixed from then on. Use `sft history ID` or `shift_history` for these records. For either action, the [Shifts view](workspace-context.md#read-saved-shifts) can also show the startup context prepared separately by the adapter. Shift records the outcome and available token counts before and after the shift in `about`, alongside the agent’s `review` value. The host keeps its own digest. Old snapshots keep their original files. Use the preserved copy with its matching release for earlier formats.

A single transaction records completion, protects waiting letters and rotates the oldest completed shifts. The history window holds ten completed shifts by default. When shift 11 completes, the window contains shifts 2 through 11. The agent receives letter 11 in full and short descriptions of shifts 2 through 10, oldest first. Their full records can be opened by ID. Set `[history] full = 2` and `brief = 18` to retain twenty shifts. After shift 21, descriptions 2 through 19 appear first, followed by the full text of letter 20 as historical context, then the current letter 21. Only the current board and session records are delivered. Only completed shifts fill earlier full and brief slots. With a short history the most recent available letters fill the full slots first. An explicit wait expires when a full window of later shifts has completed. The first window after upgrade also protects preexisting waits. Time spent idle, failed attempts and acknowledgments do not advance the grace period. Before expiry the returning chat receives its own letter with a caution if other shifts have completed. After expiry it receives a short notice once. Expiry never counts as delivery and never deletes a working letter.

Pending and unsettled shifts, unconfirmed continuations and waits with an unknown mode stay protected from automatic rotation. Only the user should [discard an interrupted snapshot](workspace-context.md#read-saved-shifts), after stopping the original session. Identical record contents share a SHA-256 key. Every retained snapshot names all its contents, so deleting a shift leaves the others independently readable. If settings cannot be read, including when a parent directory denies access, settlement and delivery receipts still succeed with rotation deferred. Rotation resumes at the next completion or receipt with valid settings. Freed database pages are reused for future writes.

To transfer a project, stop writers and copy the whole `.shift/` directory along with any project files selected by settings. In a new chat, [request a restore](workflow.md#start-in-a-project) to pick up a saved letter. Use `sft case list` to open the transferred case board. Diverged copies have independent histories.
