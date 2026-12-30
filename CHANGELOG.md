# Changelog

The adapters share the project's version number. Newest first.

## 0.98.0

### Upgrade note

- If you use the browser workspace, install `@iiiokojiadbi/shift-web` alongside [the updated CLI](docs/install.md#workspace-cli). Restart the workspace server and reopen the page. Shift 0.97.0 projects need no data conversion.
- Start a fresh conversation after updating so the client loads the new case tools. Existing conversations can retain their previous tool definitions.

### Added

- Record a decision as an annotation in a [designated global chat folder](docs/knowledge.md#share-annotations-from-a-global-chat). Project agents can read its annotations by `C#` ID without importing the original chat, board or letters. All accessible annotations in that folder are shared.
- Main agents can [manage cases and ideas](docs/cases.md#work-on-a-case) with `shift_tasks`, including from a client without a global CLI installation. Helpers retain read-only access.
- The [standard input and output interface](docs/stdio.md) supports external integrations, including the separate Pi Roam adapter. A trusted coordinator can check project status, open questions and recent shifts without waking a project agent.

### Changed

- The plugin and CLI work without browser assets. [Shift Web](docs/workspace.md#open-a-project) is optional. The CLI finds a compatible installation and explains how to add it when it is missing.

### Fixed

- In OpenCode, starting Shift in a new project no longer sends a second copy of the full instructions and records in the tool result.

## 0.97.0

### Upgrade note

- [Update the CLI](docs/install.md#workspace-cli) and the plugin, restart the workspace server and reload Home. Projects on 0.95.x and 0.96.x need no conversion. Older saved shifts have no activity counts.
- To show earlier notes on an installed global skill, run `sft skill /path/to/SKILL.md` and reload Home.

### Added

- Under each completed shift, see how many annotations the main chat created, edited or confirmed and how many files it described. Select the shift to [review the work by annotation and file](docs/workspace-context.md#read-saved-shifts). The summary distinguishes repeated actions from distinct annotations.
- Use **Skills** in the **Annotations** heading on Home to find [project and shared notes on installed global skills](docs/knowledge.md#supplement-an-installed-skill). Open a note to see where it applies and whether it needs review.

## 0.96.0

### Upgrade note

- To use the new workspace, [update the CLI](docs/install.md#workspace-cli) and reload any open workspace tabs. Projects on 0.95.x need no conversion. For 0.94.0 or earlier, [prepare a separate project](docs/upgrade.md#upgrading-an-existing-project) before switching.

### Added

- The [Home canvas](docs/workspace.md#open-a-project) brings cases, documents, shifts, annotations, ideas and decisions together. Search across the lists, select a heading to browse a section, or open a row to read it beside the list. The arrow beside each heading opens the full view.
- Drag from a row or the background to move the canvas freely. On larger screens, use the toolbar to zoom or return to the starting position.
- Open the [case board](docs/cases.md#board-and-list-views) right on Home. Edit a case alongside its properties or switch between the text and properties on a phone.

### Changed

- Select the project name in the header to switch projects. Outside a project, `sft web` opens the last project used in that browser or the first registered project.
- Open [Context size](docs/workspace-context.md#context-size) and the [Activity log](docs/workspace-context.md#session-context-and-activity) from the header. Search the log and filter by session, then return to your selection on Home.
- Long lists render the rows near the screen. Use the canvas search to find entries beyond the rows available to the browser's Find command.

## 0.95.3

### Upgrade note

- Finish any pending shift before updating. [Restart the client](docs/install.md#upgrade-an-existing-project) to load the new plugin. Projects on 0.95.0 through 0.95.2 need no conversion. For 0.94.0 or earlier, [prepare a separate project](docs/upgrade.md#upgrading-an-existing-project) first.
- If a script reads shift IDs from messages, accept short hexadecimal IDs such as `s-7`. JSON from `sft history` and exports from `shift_history` keep the full archive key.

### Changed

- Letters, continuation prompts, history lists and the [workspace](docs/workspace-context.md#read-saved-shifts) show shift IDs without leading zeros. Copy the displayed ID into [`shift_history` or `sft history`](docs/project-memory.md#retention-and-transfer). The full 16-digit ID also works. A partially padded ID such as `s-07` is rejected.

### Fixed

- The workspace preserves examples of Shift message tags inside fenced code blocks in a saved continuation.

## 0.95.2

### Upgrade note

- [Restart each client in a fresh conversation](docs/install.md#upgrade-an-existing-project) to load the new instructions and tool definitions. Projects on 0.95.0 or 0.95.1 need no conversion. For 0.94.0 or earlier, [prepare a separate project](docs/upgrade.md#upgrading-an-existing-project) before switching.
- If you automate annotation edits, pass the `r-` revision you read when preparing a full [text replacement or detach](docs/annotations.md#edit-a-mark). Confirm with the returned `n-` revision. For [source bindings](docs/source-checks.md#bind-and-recheck-a-claim) on an annotation, start `bind`, `sft source --from` and `sft source --recheck` with `r-` and confirm with `s-`. This also applies when clearing the source list.

### Fixed

- An intervening edit now stops a full rewrite or source check before it can overwrite another editor’s work or confirm a claim you have not read.
- Working [bookmarks](docs/annotations.md#find-and-review-marks) no longer crowd the review queue. Changed claims and broken routes come first. Reading an independently checked section no longer shows an unrelated warning about a navigation link on the whole note.
- Related annotations favor an exact text and place match over a shared link to a file. The growth warning counts individual places consistently, including several symbols in one file.

### Changed

- Previews warn before an edit removes the [last supporting source](docs/source-checks.md#check-knowledge-against-project-sources) or a first skill attachment [narrows access](docs/annotations.md#visibility-and-missing-places) to the whole note.
- The instructions show how to read an explanation or a single section before requesting every numbered place. A source map with no binding on the whole note points readers to the outline for section names.

## 0.95.1

### Upgrade note

- Projects on 0.95.0 need no conversion. If you still use 0.94.0 or earlier, keep the matching clients and a complete backup. [Prepare a separate project](docs/upgrade.md#upgrading-an-existing-project) before switching. When [moving a project](docs/upgrade.md#private-memory-versions), compare the original and restored maps, including local files and skill access.

### Fixed

- The [startup map](docs/map.md#startup-map-budget) now fits document descriptions, annotation rows, manual paths and assets into one token budget. A separate 4,000-character limit could hide annotations even with room left. The default remains 12,000 tokens.
- [Context size](docs/workspace-context.md#context-size) shows omitted rows separately from document paths outside the budget. Refreshing an unchanged map with an empty documentation folder no longer reports an update just because the source list was shortened.

### Changed

- [Hint inspection and preparation](docs/document-hints.md#batch-edits-and-virtual-sections) return only `title` for ordinary headings. Keep search terms in the file description. Named ranges can still have a private summary.

## 0.95.0

### Upgrade note

- **Before updating a project from 0.94.0 or earlier, keep its matching clients and a complete backup.** The archive and private backup formats have changed. Settings schema 4 alone does not establish compatibility. [Prepare and verify a separate project](docs/upgrade.md#upgrading-an-existing-project) before switching clients. The new version leaves incompatible archives and session logs untouched. There is no in-place conversion.

### Changed

- [Annotations](docs/annotations.md) now hold observations and explanations in Markdown. One ID connects a note to documents, code, glossary terms and skills. The map and the workspace use those same connections. Follow them in either direction with [graph queries](docs/annotations.md#read-the-graph).
- Keep procedures in [ordinary skills](docs/knowledge.md#supplement-an-installed-skill). Project notes stay local. Additions to a specific user skill can follow it across projects when the client confirms its identity.
- [Mixed reads](docs/record-edits.md#batch-reads-and-partial-results) share one snapshot per document. With partial results enabled, errors keep their position in the batch.
- [Working letter instructions](docs/project-memory.md#board-and-project-tasks) show the four headings exactly as the validator expects them.

### Fixed

- An edit to an unrelated annotation no longer prevents a waiting letter from reaching its reader.
- OpenCode waits for the matching compaction to settle before preparing the next context. A missed cancellation can release the reserved notice after reload.
- In pi, a skill note can reach the first request after automatic continuation.

## 0.94.0

### Upgrade note

- If you installed [the terminal plugin `shift@iiiokojiadbi`](docs/install.md#claude-code), start a new chat after upgrading from 0.93.0 to use `continue`. In client 2.1.341 a resumed chat can keep the old instructions and offer only `wait`. Existing schema 4 projects need no conversion.

### Added

- [Automatic continuation between stages](docs/workflow.md#start-in-a-project) is back. In Full + Exp the main agent can choose `after="continue"` after saving its progress, even before a reminder. For example, it can finish an investigation and start implementing the plan with fresh context. The save reminder alone never requires a shift.
- The [adapter table](docs/adapters.md#slots) lists the actions each client supports. Codex requires a [shared App Server](docs/adapter-codex.md#replacement-and-delivery-receipts) for explicit shifts. [OMP](docs/adapter-omp.md#turn-completion-and-recovery) keeps `wait` only so its automatic compaction can use a summary already in progress.

### Changed

- If you write during a shift, your input takes priority. Shift requests a single continuation only after confirmed history replacement. If the next turn cannot start, the [saved letter](docs/project-memory.md#saved-shifts) stays available. Asking for a shift still makes the agent wait for your next message.
- [OpenCode](docs/adapter-opencode.md#compaction-and-pending-letters) matches a manual compaction to its queued input before continuing. Keep the server running through the shift. A one-shot standalone process can exit before delivery.

## 0.93.0

### Added

- A new main chat can report an [unfinished shift](docs/project-memory.md#restore-a-waiting-letter) on the first user message. The notice shows the ID and status without opening the letter. A waiting letter takes priority. Workers and Sub receive no recovery notices.

### Fixed

- [Verified Codex terminal workers](docs/adapter-codex.md#installed-hooks-and-the-active-thread) can read edit revisions and save shared records through MCP when the hooks grant edit access. Sub and built-in child sessions remain read-only.
- [OMP](docs/adapter-omp.md#roles-and-tool-access) remembers the first input across compaction and restart. Opening a chat with `/unshift` also counts, so the next message skips the startup notice.
- [OpenCode](docs/adapter-opencode.md#prompt-admission-and-reminders) reserves the recovery notice for one queued message. If that message is cancelled or the notice is stripped, another input can carry it.

## 0.92.0

### Upgrade note

- [Update and restart your client](docs/install.md#upgrade-an-existing-project). Existing schema 4 projects need no conversion. Shift ignores the old `hints.soft` setting. If a resumed chat still gives the old two-reminder instructions, start a new chat.

### Changed

- The main agent gets [one reminder](docs/hints.md#the-rule) to update the board, save its working letter and keep working. Optional progress estimates remain separate. `shift_status` shows when the reminder is due.
- With a known automatic compaction threshold, Shift uses the earlier of 92% of that threshold and the full-window target. In [OMP](docs/adapter-omp.md#activation-and-context-limits), a confirmed background preparation marker takes priority. With a 262,144-token window and a 222,822-token threshold, the reminder comes at 204,996 tokens without that marker or at 194,970 with it.
- [OpenCode](docs/adapter-opencode.md#opencode) counts output and reasoning from the last completed step. Without a terminal report, Shift estimates input space from the model limits and the default buffer.

### Fixed

- On [resume](docs/hints.md#the-gauge), Shift checks whether the agent received a save reminder before the restart. A changed threshold alone cannot establish delivery. Refreshing the instructions from 0.91.0 preserves the original document map and pending change notices.

## 0.91.0

### Upgrade note

- Finish pending shifts with your current client and confirm that the letter arrived. [Update and restart the clients](docs/install.md#upgrade-an-existing-project). Existing schema 4 projects need no conversion. In [Claude Code](docs/install.md#claude-code), start a new chat so the client uses the new instructions and tool definitions. Remove custom instructions that call `shift` on a reminder or pass `after="continue"`. In the updated client, ask the agent to check `shift_status` and `shift_guide()`.

### Changed

- The host now controls routine history replacement and continuation. A [reminder](docs/hints.md#delivery) asks the main agent to update its board and private letter, then keep working. Shift no longer starts an extra turn after compaction.
- [Full and Full + Exp](README.md#support-levels) replace the numbered support levels. Both support automatic recovery. Full + Exp also lets you [ask for a shift and wait](docs/workflow.md#start-in-a-project) with `after="wait"`. Sub remains a separate helper role.
- When the host installs a new history, Shift can [save the current letter](docs/project-memory.md#saved-shifts) even if the agent updated it while the host was preparing its summary. The agent gets the matching letter on an eligible prompt or a reminder to read the records. The workspace labels these snapshots **Host shift**.
- In [OMP](docs/adapter-omp.md#turn-completion-and-recovery), normal work can use a background summary without triggering a second manual pass. Open tasks can stay on the list during an explicit wait. The returning agent gets a reminder to check them.
- Agent tools display [shorter record revisions](docs/record-edits.md#read-a-revision) and distinguish a malformed revision from a concurrent edit. Existing full revisions still work.
- The [verification plan](docs/development.md#commands) reuses independent results after edits to individual tests and ordinary manuals.

### Fixed

- Shift refreshes incompatible cached instructions when the client lets the plugin rebuild the session block. `shift_status` reports the active mode even before the first context reading.
- [Delivery after a restart](docs/adapter-codex.md#replacement-and-delivery-receipts) accounts for a changed transcript. The source launcher supplies a waiting letter before a queued submission starts.

## 0.90.0

### Added

- Use `shift_read(sources="review")` to find [pending source checks](docs/source-checks.md#check-knowledge-against-project-sources). Add `path` to filter those checks by source file. Each result shows how to open the claim's code map.

### Changed

- When one source file triggers the same warning for three or more claims, Shift groups them and shows how to inspect the details. Claims with independent causes keep their own warnings. Several recoveries now share one line.
- Shift distinguishes claims that need another check from those without verified evidence. A broken [code route](docs/source-checks.md#navigation-and-evidence) has its own warning.
- Moving a passage without changing it no longer triggers a [shared annotation notice](docs/annotations.md#find-and-review-marks). Editing the note and restoring its sources produce distinct messages.

### Fixed

- [Worker notices in OpenCode](docs/adapter-opencode.md#prompt-admission-and-reminders) survive cancellation when a tool delivers a different change while a prompt is queued.
- A worker sees a changed file description even when someone also confirms a named passage.
- Batch reads report a broken route once per affected claim, even if you request the same section twice.

## 0.89.0

### Upgrade note

- If you use private heading hints, copy any distinctive search terms into the [file description](docs/document-hints.md#prepare-and-save-hints) before updating. Shift no longer displays or reviews those hints. The `selective` and `automatic` actions and `sft docs confirm --reflow` have been removed. Existing [named passages and pins](docs/document-hints.md#batch-edits-and-virtual-sections) still work.

### Changed

- The [startup map](docs/map.md#choosing-a-document) now shows one row per document. Read the file with any tool or request its outline. Verified pinned passages appear together under **Pinned**. Previously issued section addresses still work while their targets remain valid.
- Knowledge topics now show where they apply with `←`. An ordinary `shift_read` of a document or passage lists related topics and link IDs. Numbered reads keep the source lines clear of these notices.
- The built-in instructions show how to describe a file and when to use a [shared annotation](docs/annotations.md#shared-annotations) to explain why several places belong together.
- The [manuals](docs/records.md) now group instructions by task. Each [host adapter](docs/adapters.md) has its own page.

### Added

- Filter a [file or knowledge outline](docs/map.md#browse-folded-files-and-folders) with `doc_outline`. Copy a heading path into `shift_read` to open a nested knowledge entry when several sections share a title.

## 0.88.0

### Upgrade note

- Update all clients that share a project before moving a mechanism’s `Entry points` list into its [source map](docs/records.md#knowledge-and-where-it-goes). Older clients expect that list in the text. Existing lists keep working.

### Added

- Open a [code map](docs/records.md#check-knowledge-against-project-sources) with `shift_read(name="mechanism:example", sources="map")`. Search paths, selectors and notes, then open a place by ID. When the whole phrase is absent, the map labels partial results. A checked selection can show an excerpt while its claim still matches.
- Main can use `shift_record` to bind sources, label a place or extract an existing list. A navigation-only route can break independently of the evidence. Editing a label or extracting a list preserves outstanding reviews.
- A full [board read](docs/records.md#board-and-project-tasks) and a returning shift show main up to five active cards without changing the board. Shift preparation flags completed cards still listed in Current focus.

### Changed

- Mechanisms can offer up to three labeled starting points after the explanation. [Shared annotations](docs/records.md#shared-annotations) and source previews point out overlaps and prompt a review when a group grows beyond five places.
- Save a file description together with [prepared section hints](docs/records.md#private-hints-and-virtual-sections). Preview an existing check with `sft source --recheck PATH [SECTION]` without resending the list of sources.
- [Development checks](docs/development.md#commands) follow the scope of a change. Commits and releases reuse successful checks on matching inputs, including completed suites from a failed run.

## 0.87.1

### Changed

- The [built-in instructions](docs/concept.md#how-the-model-sees-it) now tell agents to decide when to update Shift records without asking for routine permission. Role limits and explicit approval requirements still apply. Read-only helpers report findings to the main agent.

## 0.87.0

### Upgrade note

- **Existing projects need an offline migration, including projects already using Shadow Docs.** Keep 0.86.0 available. [Review the project with 0.86.0](docs/install.md#upgrade-an-existing-project), finish pending shifts and backups, stop all writers and take an independent snapshot. If you still use Managed documents, complete their conversion with 0.86.0 first.
- Rehearse the [archive export and settings upgrade](docs/records.md#upgrading-an-existing-project) on a copy using the 0.87.0 source checkout. Verify recovery before repeating the steps on the original project. Update all clients together and start fresh histories. Restoring the old settings alone does not roll back the archive.

### Changed

- [Shadow Docs](docs/records.md#documentation-sources) now uses one list, `[docs].sources`, in settings schema 4. Set `sources = []` to turn off automatic document discovery. New projects map `docs/` by default.
- Shift keeps [working records](docs/records.md#layout) in SQLite. Decisions and glossary entries live in Shift. Former external files stay in place. [Private Git backups](docs/records.md#private-memory-versions) remain optional.
- Use [knowledge names](docs/records.md#knowledge-and-where-it-goes) such as `runbook:build` in tools and CLI commands. The supported kinds are `runbook`, `experience` and `mechanism`.
- When [requesting a shift](docs/records.md#what-the-mod-refuses), pass only `after` and `review`. Remove `letter`, `about` and `action="execute"` from older calls.

## 0.86.0

### Upgrade note

- If you use `shift_record(action="prepare", path=...)` to read an entire document, add `full=true`. A path alone now prepares just the [file description](docs/records.md#private-hints-and-virtual-sections) without sending the document again. Use `sections` for selected passages.
- If you previously exported a glossary with source checks, run [`sft glossary-export`](docs/records.md#choose-the-glossary-location) again. Compare the private and project copies before applying the preview revision. Shift can transfer outstanding checks when the copies match.

### Added

- Preview the [startup map](docs/workspace.md#edit-documentation-and-user-decisions) and its estimated cost with `sft map --startup main` or `sft map --startup worker`. List [knowledge names](docs/workspace.md#read-the-context) with `sft records --knowledge`.
- Use names from the map in `sft source` and `sft sources`. Find changed or unverified claims with [`sft sources --review`](docs/records.md#check-knowledge-against-project-sources). Reading a document section can now show where to start in the code.
- Attach a [shared annotation](docs/records.md#shared-annotations) to the glossary or a term with `name:"glossary"`. The mark follows the active glossary through export.

### Fixed

- Independent preparations for new annotations can both be saved. If a reply is lost, retry the same save with the same revision to recover the original result without creating a duplicate.
- Glossary export keeps visible source checks, including outstanding warnings, with their original evidence and verification time.
- Source warnings stay with the affected passages. When two equally direct readings point to the same code, a verified link takes precedence in either order.

## 0.85.0

### Added

- Open a [knowledge link](docs/workspace.md#read-the-context) directly from a warning with `sft links k-12` or `shift_read(link="k-12")`. Both show the two endpoints and the current status. Helpers can inspect a link only when both endpoints are visible to them.

### Changed

- `sft link` accepts knowledge names from the map at either end. Adding the same connection by name or storage key returns the same ID.

### Fixed

- `sft links --review k-12` distinguishes a resolved link from an unknown ID in text output.
- A leading `./` works in link commands and [annotation queries](docs/records.md#shared-annotations), including when the target has disappeared.

## 0.84.0

### Added

- [Review knowledge links](docs/workspace.md#read-the-context) with `sft links --review`. See unresolved links grouped by target, then supply a path or knowledge name for individual IDs, topics and reasons.
- Shift preparation counts unresolved links and highlights how many are new since the start of the current stretch. Refreshing the map leaves that comparison intact.

### Changed

- Agents receive a notice when a knowledge link breaks or resolves again. Reading an [affected topic](docs/records.md#knowledge-and-where-it-goes) or one of its subsections flags unresolved links. Numbered reads preserve the original lines.

## 0.83.1

### Fixed

- [Change notices](docs/records.md#usermd-glossarymd-shiftmd) shorten long headings to 120 characters. If a file loses its line breaks, Shift no longer repeats the whole page when the change appears or when the line breaks return. Short addresses still open the full section.

## 0.83.0

### Added

- Find [shared annotations](docs/records.md#shared-annotations) on a file with `shift_read(annotation="at", path="src/check.ts")` or pending checks with `shift_read(annotation="review")`. Continue with `after="#19"` even after resolving earlier marks. The CLI offers `sft annotations PATH` and `sft annotations --review` with `--after 19`.

### Changed

- Shift preparation names pending marks when the IDs fit. Manual map entries explain that a label alone grants no access.
- Copy knowledge names from `sft map` or `sft links` into `sft document`. Old storage keys still work. The CLI distinguishes plain comments from replies with a quote.

### Fixed

- Conflicting read selectors in pi and OMP no longer silently turn a request for a shared mark into a document read.
- Shared annotation saves distinguish a rejected edit, a failure to start storage and an uncertain result. Check the saved state before repeating a creation or detaching a renumbered place.

## 0.82.0

### Added

- Use one [shared annotation](docs/records.md#shared-annotations) to explain why passages in documentation, code and project knowledge belong together. Each place keeps its own evidence so you can review a changed passage without replacing the others.
- [Refresh the map](docs/records.md#refresh-the-map) with `shift_read(name="map")` to see what changed since this chat last received it. Use `missing="docs/icons/"` for omitted entries in one folder or `full=true` for the entire map.
- Describe an asset collection once and give important files their own descriptions. [Folder outlines](docs/records.md#browse-folded-files-and-folders) and shift preparation count individual descriptions, folder coverage and remaining gaps separately. You can also list a file or folder outside the configured sources without scanning its neighbors.
- Helpers with Shift tools can [read cases and epics](docs/records.md#board-and-project-tasks) by ID and follow their links. Card contents stay out of startup context. Only the main chat can change cards.

### Changed

- The map puts knowledge and shared annotations first, then groups documents and assets by whether they have descriptions. Large batches of new assets can appear as counts, with names available on demand.
- Helpers get guidance on applying project knowledge. When you [create a record](docs/records.md#knowledge-and-where-it-goes), Shift checks runbook steps and results, checks experience fields and suggests ways to clarify a mechanism. Existing records keep their previous checks.

### Fixed

- The `--stdio` launcher splits long main context into ordered parts so default output limits no longer cut out the middle. On resume it checks that the entire block arrived before skipping a repeat delivery.

## 0.81.0

### Added

- Run [`sft docs mentions 125b`](docs/records.md#short-addresses) with a local address to find private hints that mention it. The command shows the current destination when accessible and keeps incoming mentions visible when the address stops working. Check each recommendation against the source.
- In the [workspace size preview](docs/workspace.md#read-the-context), open a numbered document or a section by its short code. The editor keeps changes within the selected section.

### Changed

- Fresh [Shadow Docs maps](docs/records.md#review-a-changed-hint) show how many hints need review beside each affected file. A folded map points to the full list. Reading a passage leaves its review open.
- The workspace shows short knowledge names within their groups and logical record names in the activity log. Numbered glossary entries align across lines, and long commands wrap between arguments without changing the copied text.
- [Case cards](docs/workspace.md#work-on-a-case) show a count of completed criteria. Progress bars now belong to epics and count all linked cases, including archived ones.

### Fixed

- A moved virtual passage without a saved neighboring line now needs review. The last surviving copy can be an outdated example.
- A saved pi child session keeps its original context on resume and picks up a fresh map after compaction. Children without Shift tools get directions they can follow.
- The visual editor respects Home before the first Backspace after a click. A late navigation response can no longer replace the current view after an unsaved draft blocks a switch.

## 0.80.0

### Changed

- The [startup instructions](docs/concept.md#how-the-model-sees-it) include the formats for decisions, glossary entries, knowledge, the board and the working letter. Helpers with shared edits get the formats they can use. The [workspace](docs/workspace.md#read-the-context) and `shift_guide` offer four topics for advanced document operations, editing, recovery and project upgrades. Errors point to the relevant topic when a procedure needs more explanation.
- Use `shift(action="prepare")` for the review checklist and letter format. After saving the letter, pass `after` and `review` to shift. Shift selects the [working letter for this chat](docs/records.md#saved-shifts) and uses its opening paragraph for history. Older calls still work.
- `shift_setup()` shows project settings and status. Its two topics cover backups and migration. Use `sft case list` for cases. Pass changed paths together in `files` when calling `docs_mentioning`.

### Fixed

- `shift_read` accepts `partial=true` with `ids` to keep successful reads when a short address fails. Editing instructions explain how to use a single `find` or several disjoint edits.

## 0.79.0

### Upgrade note

[Update the plugins and CLI](docs/install.md#upgrade-an-existing-project), then restart clients. Start a fresh chat to see the new introduction. Existing conversations keep their earlier instructions until the host replaces the history. No records need to move.

### Changed

- A new chat gets [one introduction before the project records](docs/concept.md#how-the-model-sees-it). Examples show how to check an earlier finding, save a useful diagnosis and help readers find related passages. Helpers get instructions for their own permissions.
- In the main chat, `shift_guide()` now repeats that introduction for the current settings and support level instead of returning the full reference. Use a section such as `shift_guide(section="editing")` for details. The [workspace](docs/workspace.md#read-the-context) previews both views. Built-in rules no longer count toward the size of user decisions.
- Read project files with any tool. [Shadow Docs](docs/records.md#shadow-docs) no longer asks for navigation hints just because someone opened a file. It still reports changes and flags hints that need review. An empty map shows the sources visible to the reader.
- When preparing a shift, the main chat sees a question about the value of a short description only if some documents lack one. The count is not a writing target.

### Fixed

- After a confirmed deletion, recreating the document at the same path no longer brings back its old annotations. Switching branches still lets you recover hints when the original document returns. Shift keeps annotations when it cannot establish what happened.

## 0.78.0

### Upgrade note

[Update the plugins and CLI](docs/install.md#upgrade-an-existing-project) and restart clients to load the new tool definition. Existing shift calls and saved records need no changes.

### Added

- Before writing a letter, the main chat can call [`shift(action="prepare")`](docs/concept.md#the-loop) to see pending reviews, knowledge and source checks without starting a shift. When the host reports an automatic compaction threshold, the estimate helps the agent decide what to check first.
- [Shadow Docs](docs/records.md#project-records-and-settings) can ask when a new or edited document is worth opening, or flag missing navigation hints on a direct read. Creating, editing and rereading the same file share one reminder. A new review warning still reaches the agent.

## 0.77.0

### Upgrade note

[Update the plugins and CLI together](docs/install.md#upgrade-an-existing-project), then restart clients to load the new tool definitions. If you call Shift tools directly, replace `shift_record(action="read", name="BOARD.md")` with `shift_read(name="board")` and use `letter="letter"` when requesting a shift. No records need to move. Existing history, revisions and short addresses still work.

### Changed

- Use [Shift names](docs/records.md#layout) such as `board`, `decisions` and `experience:build` for records, and paths for project files. The session map now shows which names to use instead of suggesting that internal records are files on disk.
- `shift_read` can read records, documents and short addresses in one request. Set `partial=true` on a batch to keep successful results alongside errors. Use `numbered=true` to get source lines and a revision for editing.

### Fixed

- When a record is missing, Shift explains how to create it with the actions available to the current role.
- In the workspace, links from the session map in **Sizes** open the intended knowledge record or topic. The reading journal keeps numbered glossary entries and batch headers separate.
- Reading a mechanism listed in `always` now shows the same source warning as reading it by name. Numbered reads still return only the source and its header.

## 0.76.0

### Added

- The [session copy of USER.md](docs/records.md#usermd-glossarymd-shiftmd) now starts with built-in rules for the main agent's support level or the worker's permissions, even in a project with no user decisions. Your saved decisions stay separate. No migration is needed.
- In the [workspace](docs/workspace.md#edit-documentation-and-user-decisions), open **Decisions → Built-in** to preview the rules for each profile. Switching profiles changes only the preview. The USER token totals include the rules each profile receives.

### Fixed

- On narrow screens, decision group headings use the full line. The recipient and token count sit below the text instead of forcing words to split.
- Restarting the [Codex source launcher](docs/adapters.md#codex) with `--stdio` and resuming a thread no longer repeats the map and user decisions when they are still in the conversation. Shift reports changes made while disconnected and restores the current context after history replacement.

## 0.75.1

### Changed

- [Shadow Docs](docs/records.md#private-hints-and-virtual-sections) now guides hint authors to name related headings together, including nested ones, and keep useful search terms when revising a hint. If the current preparation already covers the source, `inspect` can supply a missing hint without returning the text again. Save with the original prepared revision.

### Fixed

- `shift_record` now explains how to read a mapped document, select one heading for preparation and distinguish mechanism confirmation from a hint update.
- A misplaced `hints` list or short address passed to `shift_record` no longer silently turns a request into a single edit or a whole-file preparation. Use `shift_read` for short addresses and put `hints` inside each `targets` entry for a batch.

## 0.75.0

### Upgrade note

Stop Shift clients and background services, [update all plugins and the CLI together](docs/install.md#upgrade-an-existing-project), then restart them before saving hints. For new or updated Shadow Docs hints and pins, start with `shift_record(action="prepare", path=…, sections=…)` and use the revision it returns. `inspect` still supports review, startup selection and removal. Updating does not recheck existing hints.

### Added

- [Review a changed hint](docs/records.md#review-a-changed-hint) by section or find pending advice by symptom with `sft docs review --search TEXT`. Check whether the text, dependencies or surrounding lines changed. A possible insertion or soft line break is a clue, not confirmation.
- Compare a document with its earlier version using `sft docs review PATH --from BEFORE --json`. If the preview reports `change.reflow: true`, you can confirm just that section's hint with `sft docs confirm PATH --from BEFORE --reflow TITLE --revision REV`.

### Changed

- [Prepare related sections together](docs/records.md#private-hints-and-virtual-sections) to review the numbered source once and save several hints per file. A preparation for one section covers nested passages but not its neighbors. For a file description, omit `sections`.
- If a requested section is too large for a hint, preparation returns its size and limit instead of the full text. Choose smaller sections or use `allowLarge=true` to read a parent for nested hints. A changed reference can show its current definition without extending the range you can annotate.

### Fixed

- A fresh inspection or save receipt no longer suffices to mark advice based on an earlier document as verified. The archive checks the preparation again when saving a hint or pin, including requests from older clients.

## 0.74.3

### Upgrade note

Let any pending shift finish and check that its letter arrived before [updating Shift](docs/install.md#upgrade-an-existing-project). Save open drafts before restarting the workspace server and reloading its tabs.

### Fixed

- In pi, opencode and Claude Code, a second `/shift` or `/unshift` can no longer interrupt a shift in progress. You can still send a normal message. A late callback from an earlier attempt cannot complete a later shift.
- In [Oh My Pi (OMP)](docs/adapters.md#oh-my-pi-omp), finish other tools and call `shift` on its own. OMP refuses nested or batched calls and checks for open tasks when `todo` is active. Mark only finished tasks done. Move unfinished work to **Next** in the letter, then drop those items from `todo`.
- If a new prompt interrupts a shift in OMP, the agent can handle it before retrying. If the summary hits its output limit, Shift explains how to retry without changing settings automatically.
- A blank `about` argument now uses the opening paragraph of **Where I am** for the [history description](docs/records.md#saved-shifts), just like an omitted argument.
- In [opencode](docs/adapters.md#opencode), displaying a reminder no longer sends the agent a duplicate message or triggers an extra reply.
- When you return to a disconnected [workspace](docs/workspace.md#open-a-project), you can reconnect without reloading the tab or losing an open draft. Shift never resends a save automatically. If the reply was lost, check the result in another tab before retrying.

## 0.74.2

### Fixed

- In [Oh My Pi (OMP)](docs/adapters.md#oh-my-pi-omp), agents can again read a topic by ID or read several records together without supplying unrelated arguments. Some services made every optional argument mandatory, causing valid requests to fail with `Supply ids alone.` or `Expected an object with only action, targets.`

## 0.74.1

### Fixed

- [Shift reminders](docs/hints.md#the-rule) now use the active session's automatic compaction threshold when the client exposes it. For example, with a 1M window and a 690K threshold, the final reminder is due at 579,600 tokens. Previously it could arrive after the client had already replaced the history.
- `shift_status` distinguishes a known threshold, disabled automatic compaction and an unknown threshold. If the [client](docs/adapters.md#slots) cannot report the threshold, reminders use the reported window and warn that compaction may happen earlier.
- A lower threshold can bring the final reminder forward after a soft reminder. Changing models or settings keeps a delivered final reminder from repeating. A canceled prompt releases its pending reminder so a later tool result can deliver it.

## 0.74.0

### Upgrade note

Shift 0.74.0 changes the license from MIT to [MITNC-1.0](LICENSE). Before upgrading, review Section 2 for the excluded parties and restrictions on use, redistribution and derivative works. Shift 0.73.0 remains available under MIT. Third-party components retain their own licenses.

This release makes no changes to runtime behavior or project data formats.

## 0.73.0

### Upgrade note

After [updating Shift](docs/install.md#upgrade-an-existing-project), restart the local workspace server and reload open tabs. The installed package still supports Bun 1.4.5. [Development checks](docs/development.md#tooling) now require Bun 1.5.0 or later.

### Changed

- [The workspace](docs/workspace.md#open-a-project) now shares one archive process across tabs and projects. Repeated requests such as **Context size** reuse the loaded tokenizer. The helper exits with the server and restarts on demand after unusually high memory use.
- Hidden tabs pause live updates and connection checks. Visible tabs keep the server running while you edit a draft. When the [session context and journal](docs/workspace.md#read-the-context) lists are unchanged, the browser skips downloading them again.

### Fixed

- In the [document editor](docs/workspace.md#edit-documentation-and-user-decisions), clicking back into a heading after selecting text in a protected block now places the cursor in time for the first keystroke.

## 0.72.1

### Upgrade note

Let any pending shift finish and check that its letter arrived before [updating the plugin](docs/install.md#upgrade-an-existing-project). If your client requests approval for changed hooks, review them and resume the same session.

### Fixed

- A [continuation signal](docs/concept.md#the-loop) now names the expected shift. If its letter is missing, the signal tells the agent to stop and report it. This prevents a lone signal from directing the agent to follow an earlier letter.
- When the private working letter has changed since the shift was accepted, Shift keeps the original snapshot and asks the agent to read the updated letter. On return, the agent is instructed to check the board, actual results and your latest request before acting, and to skip completed steps.

## 0.72.0

### Added

- Open [Shift → Instructions](docs/workspace.md#read-the-context) in the workspace to compare the built-in startup instructions for the main agent and workers using your project settings. **On request** shows the 12 guide sections the main agent can request separately. **Source text** shows the exact wording and any message wrapper. These controls change only the preview.

## 0.71.0

### Upgrade note

[Update the plugins and workspace CLI](docs/install.md#upgrade-an-existing-project), then restart the clients and the local workspace server. Registered projects capture startup context for new shifts. Earlier shifts keep their archives, but Shift cannot reconstruct a missing startup snapshot.

### Added

- With [Shadow Code](docs/records.md#check-knowledge-against-project-sources), choose up to three starting points in a source binding. Agents see them when they read the linked mechanism, runbook, experience entry or documentation section. All bound sources still count toward verification.
- Open the [Code map](docs/workspace.md#read-the-context) or run `sft sources --focus` to find selected locations. The workspace shows a verified code fragment beside its explanation. If a source changes, it asks for a check before showing the fragment again.
- Every role receives a [short glossary of Shift terms](docs/concept.md#how-the-model-sees-it) with its instructions. The main agent can reopen the glossary and its work cycle with `shift_guide(section="terms")`.

### Fixed

- [Shifts](docs/workspace.md#read-the-context) now shows the instructions, records and continuation prepared for the selected shift. Previously, the view also showed full knowledge files that the agent might have received only as links. The view identifies missing parts and shows the letter receipt separately. The full [archive](docs/records.md#saved-shifts) remains available through `sft history ID` and `shift_history`.

## 0.70.0

### Added

- Open [Shadow Docs annotations](docs/workspace.md#edit-documentation-and-user-decisions) beside a document. Select a note to find its passage or use a margin marker to open the note. The text stays centered. On smaller screens, notes open in a bottom sheet.

### Changed

- [Context size](docs/workspace.md#read-the-context) opens immediately and shows the previous report while updating it. The bars line up across nested rows, and the token heading stays in place when the count arrives.
- [Runbooks, Experience and Mechanisms](docs/workspace.md#read-the-context) have separate sidebar sections. The [sidebar toggle](docs/workspace.md#open-a-project) stays within reach as you scroll.
- On wide screens, [New case](docs/workspace.md#work-on-a-case) sits beside the case list and [idea search](docs/workspace.md#capture-an-idea) sits beside the first group. Board cards show progress on acceptance criteria and display **Moving…** until the server confirms a move.

### Fixed

- The [theme you choose](docs/workspace.md#configure-the-workspace) applies to both the project catalog and project pages in the same browser. Reloading a dark page no longer flashes white.

## 0.69.0

### Upgrade note

[Update all clients](docs/install.md#upgrade-an-existing-project) before creating a loose `USER.md` file. Existing archives keep their records and revisions. A lone `.shift/OWNER.md` stays in place. If both names exist, [review both files before importing](docs/records.md#usermd-glossarymd-shiftmd).

### Added

- Run [`sft usage`](docs/workspace.md#check-tool-usage) for local tool and CLI counts or `sft usage --project .` for one project. Calls and requested items are counted separately. The counters store no arguments, documents or responses.

### Changed

- Project decisions now appear as `USER.md`. Use `shift_guide(section="user")` for guidance. The record name `OWNER.md` still works in `shift_record` and `shift_history`. Workers using `shift_read` should use the configured `[files] owner` path, now `.shift/USER.md` by default.
- The [Shadow Docs map and navigation hints](docs/workspace.md#edit-documentation-and-user-decisions) in the workspace and the output of `sft map` show nested headings without repeating parent names. Links and `sft map --json` keep full paths. Agents keep their short addresses.
- Shift explains [which roles can make a shift and edit shared records](docs/workflow.md#client-profiles) even when the project has no user decisions.

## 0.68.1

### Changed

- [Batch reads](docs/records.md#layout) in `shift_read` and `shift_record` now separate text blocks with headers such as `--- [2/3] docs/auth.md → Refresh ---`. In `shift_read(reads=…, partial=true)`, a failed read keeps its place in the response. Header lines do not count toward source line numbers.
- When `shift_history` lists several [saved shifts](docs/records.md#saved-shifts), each header shows the entry’s position on the current page.

## 0.68.0

### Upgrade note

If you use private Git backups, [update the CLI and all clients together](docs/install.md#upgrade-an-existing-project) before saving your first source binding. Stop older workspace servers and backup publishers. An older publisher can omit source bindings from the next snapshot. Existing SQLite projects need no conversion.

### Added

- [Check knowledge against project sources](docs/records.md#check-knowledge-against-project-sources) with `sft source`. Link a claim in a knowledge file, document, glossary or case to a file, a JS or TS declaration, a JSON value, a heading or a passage. Preview the selection, then confirm it with the reason you trust it. Run `sft sources PATH...` to find affected claims and see what needs review.
- Use `targets` in `shift_record` to [replace several records or documents](docs/records.md#layout) or [inspect and annotate several files](docs/records.md#private-hints-and-virtual-sections). Save multiple hints with one revision per file. A revision conflict leaves that target unchanged while other targets can succeed.
- Mix [short addresses](docs/records.md#short-addresses) and paths in `shift_read(reads=[…])`. Set `partial=true` to keep successful reads alongside individual errors in request order. The `ids` form still requires every address to resolve.

### Changed

- Shadow Docs inspection now shows the description, counts and pending reviews by default. Request specific sections with `sections` or use `details=true` on one document for the full list and earlier versions.

## 0.67.0

### Added

- Shadow Docs now warns when a file exceeds `max_lines` or a verified private description exceeds `max_description`. Set `toc = true` to check existing contents lists without rewriting files. Filter warnings in the [workspace](docs/workspace.md#read-the-context).
- Run [`sft docs check`](docs/records.md#check-documents-and-contents-lists) for a read-only audit of local links, images, fragments, code fences and ambiguous heading paths.
- Preview updates to existing contents lists in imported Markdown with `sft shadow-toc`, or preview their removal with `sft shadow-cleanup --toc`. Apply the reviewed plan with `--revision REV`. Shift preserves verified hints where possible and leaves uncertain ones for review.
- [Review and confirm hints in batches](docs/records.md#confirm-several-hints) with `sft docs review --json` and `sft docs confirm --from FILE`. A conflict in one file leaves the other selections unaffected.
- Readable project files outside `.shift/` listed in `[files] always` now have a separate group in the main map and [workspace](docs/workspace.md#edit-documentation-and-user-decisions). They stay private to the main agent and owner and do not count against the documentation budget.

## 0.66.0

### Added

- Preview a [move from Managed to Shadow Docs](docs/records.md#move-from-managed-to-shadow-docs) with `sft shadow-import --clean`. Apply the reviewed plan with `--revision REV` to copy hints, switch public documentation roots and remove matching `shift:summary` comments. Plain `sft shadow-import` still leaves settings and Markdown unchanged.
- Already switched after importing hints? Run `sft shadow-cleanup` to preview the remaining comments and `sft shadow-cleanup --revision REV` to apply. Use `--json` to see which lines Shift will remove or keep. Cleanup preserves private edits and rebinds verified hints so removing the comments alone does not send every section back for [review](docs/records.md#review-a-changed-hint).
- Cleanup leaves metadata, tables of contents and public warnings for manual review. It skips archived documents, ambiguous headings and examples in code.

## 0.65.2

### Changed

- Both READMEs now link to a [Shadow Docs walkthrough](docs/workflow.md#use-shadow-docs). It shows how to find a rule in a folded manual, leave a private hint and check it after an edit.
- The [settings reference](docs/records.md#settings) now has 13 topics. Open [translation exclusions](docs/records.md#exclude-translations-and-other-copies), [short addresses](docs/records.md#short-addresses) or [private pins](docs/records.md#pin-a-passage) directly. When the reference is on the project map, `shift_read` can read each topic by heading.

## 0.65.1

### Changed

- The startup instructions explain how [Shadow Docs](docs/records.md#settings) builds the map and how private hints save the next reader a search. Use `shift_guide(section="docs")` for examples of virtual sections, pins, selective navigation and hint review.
- [Line editing guidance](docs/records.md#layout) now explains when to reread with `numbered=true`. After a save that moves lines, refresh the numbers before another edit. In a single `edits` batch, use the original numbers for every range.

### Fixed

- Updating settings now removes the obsolete built-in [`max_pinned` help](docs/records.md#settings) while preserving the configured value and custom comments.

## 0.65.0

**Upgrade note** — [Update all clients and the workspace CLI](docs/install.md#upgrade-an-existing-project) together before using short addresses, selective startup or private pins. Existing paths and section names still work.

### Added

- In Shadow Docs, use [short addresses](docs/records.md#settings) for documents, local knowledge and their sections. For example, `shift_read(ids=["125b", "127c"])` reads two sections in order. Open a file or subtree with `doc_outline(id="125")` or `doc_outline(id="125b")`. A stale or unavailable address rejects the whole batch.
- [Choose startup sections](docs/records.md#settings) for a long changelog or repetitive reference with `shift_record(action="selective")`. The map shows how many sections are hidden. The full outline stays available. Use `automatic` to clear the selection.
- [Pin a short passage](docs/records.md#settings) with `shift_record(action="pin")` to include its verified text in the map without editing the source. If the passage changes or becomes ambiguous, Shift asks for review.
- [Private backups](docs/records.md#private-memory-versions) include the address registry and startup selections.

### Changed

- The Shadow Docs map groups files by directory and nests headings under their parents. Edits return affected addresses to the author. Other readers see the changes at their next check.

## 0.64.0

**Upgrade note** — If any project or shared catalog still uses bbolt or LMDB, [convert it with Shift 0.63.0](docs/records.md#upgrade-the-archive) before updating. This release opens SQLite only and removes `sft migrate`. Existing SQLite stores keep their current paths. [Update all clients and the workspace CLI](docs/install.md#upgrade-an-existing-project) together before setting `startup_tokens` or excluding folders and wildcard patterns.

### Added

- [Choose documentation sources](docs/records.md#starting-a-project) with `shift_start(sources=["manual", "README.md"])`. New projects use Shadow Docs on `docs/` by default. Use `sources=[]` for local knowledge only. Existing projects keep their settings.
- [Exclude translations or other files](docs/records.md#settings) by path, folder or wildcard pattern. Removing the exclusion makes saved navigation hints available again.
- In Shadow Docs, [Context size](docs/workspace.md#read-the-context) shows characters and tokens side by side, compares the startup map with the full map and points to documents that need navigation.

### Changed

- In Shadow Docs, the [startup map](docs/records.md#settings) now budgets 12,000 tokens by default for the Documents section. Set `[docs] startup_tokens` to change it. Long outlines fold individually. If paths still do not fit, a separate notice uses up to 1,000 extra tokens to identify them. Use `doc_outline` to browse a folder or a section.
- Switching documentation modes gives each reader one short notice. Changes to individual files still reach readers, including changes outside the startup map.

## 0.63.0

**Upgrade note** — [Update all clients and the workspace CLI](docs/install.md#upgrade-an-existing-project) together and restart the workspace server. Older clients can drop the Shadow Docs setting or disable Shift when they encounter the new [terminal roles table](docs/workflow.md#named-terminal-workers). Existing projects keep their documentation mode and glossary location.

### Added

- [Shadow Docs](docs/records.md#settings) maps existing Markdown, MDX and plain text without adding markup to the files. Save descriptions, section hints and named passages privately in each working tree. Use `sft shadow-import` to preview a move from Managed documentation.
- Virtual sections follow a passage when it moves. If the text changes or the match becomes ambiguous, Shift asks each reader to review it. `doc_outline` shows the reason and any candidate lines.
- New projects use [a project glossary](docs/records.md#choose-the-glossary-location) when the root path is free. The first term creates `GLOSSARY.md`. Use `sft glossary-export` to preview a private glossary before sharing it.
- The [terminal mod](docs/workflow.md#named-terminal-workers) can assign shared editing or read-only access by launch name. Built-in helpers remain read-only.

### Changed

- Sessions in the same working tree reuse document outlines. The editor stores content digests in place of full document copies. The [workspace activity log](docs/workspace.md#read-the-context) stores identical results once while retaining separate read events.

## 0.62.0

**Upgrade note** — Update Shift in every client sharing your home directory before [adding the OMP roles table](docs/workflow.md#named-omp-workers) to `~/.shift/clients.toml`. Version 0.61.0 disables Shift when it encounters this table.

### Added

- [Named OMP workers](docs/workflow.md#named-omp-workers) can use `worker` for shared edits or `sub` for reading. The mapping works with `omp --agent-name` even without a launcher. Built-in tasks remain read-only regardless of their name.
- [Standalone workers](docs/workflow.md#client-profiles) with a named grant or a verified Herdr terminal can edit knowledge, the glossary and mapped documents in `auto`. The main chat retains control of the board, owner decisions, letters and shifts.

### Fixed

- The [terminal mod](docs/adapters.md#claude-code) now supplies filtered context when a built-in helper starts. Both the mod and the [App Server adapter](docs/adapters.md#codex) restore that context after a helper’s history is replaced. Workers receive change notices without an extra notice for their own confirmed edits.
- Batch reads in pi and OMP accept empty single-file fields and a repeated first selection. Conflicting selections still fail.

## 0.61.0

### Added

- [Oh My Pi](docs/install.md#oh-my-pi-omp) now supports level 3 in the main terminal when both host APIs are available. Use `wait` to pick up the letter with your next message or `continue` to resume automatically. Input arriving during the shift takes priority over an automatic wake.
- [Client profiles](docs/workflow.md#client-profiles) let you keep one installation for main sessions and helpers. Choose `auto`, `sub` or `off` per host, or start a dedicated helper with `SHIFT_PROFILE=sub omp`. Sub receives shared knowledge and worker decisions without the board, letters or shift controls.

### Changed

- Adapters can enable knowledge, memory, shifting and continuation in stages. The available actions follow the current session's role and the host's capabilities. Worker restrictions persist on resume and follow forks when the host identifies their origin.

## 0.60.0

**Upgrade note** — With an embedded App Server, Shift provides memory at level 1. To use `wait` and `continue`, run `codex app-server daemon start`, [reopen the terminal on the shared server](docs/install.md#codex) and check `shift_status` for level 3.

### Added

- [Three support levels](README.md#support-levels) distinguish project memory, shifting with a wait, and automatic continuation. The agent now sees which actions are available in the current session.
- [Oh My Pi](docs/install.md#oh-my-pi-omp) has experimental level 1 support. It loads project memory, scopes access for workers and refreshes records after the host compacts the conversation.

### Changed

- Shift targets interactive terminals and stays off in [recognized noninteractive launches](docs/adapters.md#slots). OpenCode keeps Shift available to every client of its shared server.
- If the host cannot confirm that it replaced the history, Shift retains the snapshot for recovery and leaves continuation to the user.

### Fixed

- Editing a record now appends a notice without rewriting previously delivered memory in the request prefix. Main sessions and workers keep their own snapshot while the same history is retained. A new history or a confirmed compaction loads current records.
- Workers receive visible changes during a task and after resuming it. A cancelled queued message no longer consumes the pending notice.

## 0.59.1

### Fixed

- The [compaction hook](docs/adapters.md#claude-code) now passes recovery instructions to background summaries. Preparing a summary leaves the context gauge and waiting letter untouched. When the host confirms an automatic replacement, Shift reloads the records and reminds the agent to check for a working letter.
- The recovery hint can reach the agent before the first token count arrives. A tool finishing at the same time no longer repeats it.

## 0.59.0

**Upgrade note** — Existing projects need a [storage migration](docs/install.md#upgrade-an-existing-project). Stop all Shift clients and background services. Back up each project, including its private `.shift/` directory, and the workspace catalog. Install Bun 1.4.5 or newer, update the CLI and plugins, then run `sft migrate --project PATH --json` for each project. Check for `verified: true` before reopening clients. See [conversion and recovery](docs/records.md#upgrade-the-archive) for Windows, rollback and the two-release migration window.

### Added

- [Private memory versions](docs/records.md#private-memory-versions) are optional. Run `sft backup enable` to save records, cases and ideas in a separate local Git repository for each project. Letters, shift history and remote backups are opt-in. Restore into an empty destination to verify a backup.
- Change notices identify the source of an internal edit when Shift can verify the exact change. Each agent still sees only records available to its role.

### Changed

- Shift runs on Bun with built-in SQLite across all four hosts. Shift no longer needs a separate Node.js runtime. Hosts and installers may have their own requirements.
- The migration command converts LMDB and bbolt data, retains the original files and verifies the converted stores. After an interruption, keep the files in place and rerun the command.

## 0.58.0

**Upgrade note** — [Update Shift in every client](docs/install.md#upgrade-an-existing-project) before growing `OWNER.md` beyond 150 lines. Older clients still enforce the line limit.

### Added

- At startup and after a shift, the main agent sees one line with the number of cases in To Do, Hold and In Progress and the number of idea groups.
- [Decisions](docs/workspace.md#edit-documentation-and-user-decisions) shows the saved token totals for main and worker. Each heading shows the cost of the entire group across both decision pages. Expand `OWNER.md` in Context size for a breakdown by role.

### Changed

- [Owner decisions](docs/records.md#usermd-glossarymd-shiftmd) now have advisory budgets of 3,000 and 5,000 tokens per role. The main agent gets a short reminder when a total crosses a threshold upward. All active rules still reach their recipients, and size never blocks saving or shifting.

### Fixed

- Editing a group with mixed recipients preserves each rule’s audience until you explicitly choose a shared recipient.
- Switching between permanent and temporary decisions protects unsaved edits and prevents a pending save from leaving the other page with a stale revision.

## 0.57.0

**Upgrade note** — If you registered a local checkout as a marketplace, run `bun run build` and [register its `dist/` directory](docs/development.md#other-development-installs) to keep testing local code. The root catalogs now install the published npm package. Existing npm users can update as usual.

### Added

- Open Context size in the workspace to inspect Shift’s token contribution by role, group and file. This replaces the sizes picker command. The agent retains the `shift_sizes` tool.
- A new main chat can recover the latest waiting letter once with `shift_history(action="take", id="…")` after a short hint. The original chat keeps its wait.
- The workspace can remove an interrupted snapshot after confirmation. Stop the originating session first. Current records stay intact.

### Changed

- Explicit waits expire after a history window of later completions. Existing waits get a full window after upgrade. If you return late, check the board before continuing.
- All four adapters now build from one shared source tree. The npm package includes one TypeScript core, archive and workspace.

## 0.56.0

**Upgrade note** — If your project uses a bbolt archive or older settings, [back up the entire project before reopening it](docs/install.md#upgrade-an-existing-project). Refreshing the map at startup can trigger archive conversion. Use one main session per working directory. Workers can share that directory.

### Added

- The main agent gets a one-time [upgrade checklist](docs/records.md#upgrading-an-existing-project) in older projects. `shift_setup(section="migration")` identifies record sources and conflicts without quoting their contents. After verification the agent writes a letter and makes an early shift to resume your request.
- Batch reads in `shift_read` and `shift_record` fetch whole sections with their subheadings. `shift_record` can return one record’s revision, append to a section or apply several edits to one record or document at the same revision. If any edit fails, the original stays intact.
- [Case commands](docs/workspace.md#work-on-a-case) accept Markdown descriptions and comments via `--from` and results via `--summary-from`. Pass a file path or `-` for standard input.
- Optional [context estimates](docs/hints.md#the-rule) tell the main agent how many tokens remain after each 50,000 tokens of growth. Set `progress = true` in `[hints]` to enable them. The default is off.

### Changed

- Agents keep a short working letter as plans change. After an unexpected context reset, Shift can suggest checking a private letter that differs from the last confirmed delivery. A waiting letter takes priority.
- Agents refine existing [mechanisms](docs/records.md#knowledge-and-where-it-goes) in place and verify them again after changes.

### Fixed

- Updating the generated help for documentation settings preserves the project's own comments and avoids duplicate guidance.
- The knowledge guide uses the configured owner file when knowledge placement is split.

## 0.55.0

**Upgrade note** — [Update Shift in every client](docs/install.md#upgrade-an-existing-project) before creating your first mechanism. Older clients can refuse a shift when they encounter this new record format.

### Added

- [Mechanisms](docs/records.md#knowledge-and-where-it-goes) preserve an agent’s explanation of hard-to-trace code. Check selected files against the last explicit confirmation when opening the explanation.
- [Native and Managed guidance](docs/records.md#settings) follows the existing documentation settings. Use `[docs] dirs = []` to keep project documentation outside the map while retaining local knowledge.

### Changed

- Agents can pass all changed paths to `docs_mentioning` in one `files` array. Each matching document appears once, without repeating the input filenames. The single `file` form still works.
- The main session sees where to keep knowledge from the first prompt. Projects without a placement setting use `local` automatically.
- Agents record [reusable procedures and pitfalls](docs/records.md#knowledge-and-where-it-goes) when verified. The existing `review` also covers affected knowledge and discoveries from the whole stretch.
- [Saved shifts](docs/records.md#saved-shifts) keep the letter, project records and available token counts without copying the host’s digest into `summary.md` or recording `summary_chars` in `about.md`.

### Fixed

- Resuming a session retries a missing instruction update, including changes to knowledge placement, without repeating the saved project files.
- Moving a heading in [Decisions](docs/workspace.md#edit-documentation-and-user-decisions) moves its group with all rules and their recipient or conditions. Editors show the insertion point during a drag, and the board highlights the destination column.

## 0.54.0

**Upgrade note** — [Update all clients](docs/install.md#upgrade-an-existing-project) that share a project before creating `experience` records or writing manual runbook steps. Older clients can reject those records during a shift. Existing files need no migration.

### Added

- Link [experience to a runbook step](docs/workspace.md#read-the-context) from the workspace or with `sft link`. The session map points to related topics even when the project has no mapped documentation.
- Runbook entries can describe manual steps and their expected result without including a shell command.

### Changed

- The workspace and session map group [local knowledge](docs/records.md#knowledge-and-where-it-goes) into Runbooks and Experience. Existing traps, lessons and facts appear under Experience with their original content, revisions and links.

## 0.53.0

### Added

- Browse [Knowledge separately from Documentation](docs/workspace.md#read-the-context). Connect a local topic to a document or section from either page, or use `sft link`, `sft links` and `sft unlink`. Both pages show the connection.
- The [session map](docs/records.md#knowledge-and-where-it-goes) points to related topics the reader can access. The agent can open a topic on demand. Links stay private and leave both Markdown files unchanged. Run `shift_setup` to find links that need attention after a rename.

### Changed

- The shared board now appears as [`BOARD.md`](docs/records.md#board-and-project-tasks). Existing files, revisions and saved shifts remain usable. Commands still accept `board.md`.

## 0.52.1

### Changed

- The main instruction now opens with how project records and a letter help the agent [resume work after a shift](docs/concept.md#how-the-model-sees-it). Worker instructions and permissions stay the same.

### Fixed

- [Session context, activity and saved shifts](docs/workspace.md#read-the-context) now show glossary fields on separate lines with bold labels, just like the current glossary. The original Markdown and saved snapshots stay unchanged.

## 0.52.0

### Added

- Open the current map, glossary and shared board in the [SHIFT section](docs/workspace.md#read-the-context) of the workspace. Only existing records appear. Use `sft records` to list them and `sft records board.md` to read one. Owner rules stay in Decisions and the working letter stays with the agent.
- New projects start with a shared rule to write owner decisions in the user's language until explicitly revoked. Existing projects and revoked rules stay unchanged. See [Starting a project](docs/records.md#starting-a-project).

### Changed

- The main agent receives shorter standing instructions. It can request one [guide topic](docs/records.md) at a time with `shift_guide`. The full guide remains available. The final hint and explicit shift command now include the same letter checklist.
- The document editor marks metadata, annotations and generated tables of contents as read-only. Moving blocks keeps frontmatter at the top. Manual tables of contents remain editable.

### Fixed

- Backspace and Delete at the edge of a decision keep group headings and rules separate. Saving an empty heading or rule focuses the field that needs attention.

## 0.51.0

### Upgrade note

Update the global CLI and the host plugins together. If a browser tab still uses the 0.50.0 server, save open edits, close the tabs and let the server exit before reopening [the workspace](docs/workspace.md#configure-the-workspace). Move any durable information from the old linked shift field to the case before editing it. The next edit removes that field. Markdown links to retained shifts still work.

### Added

- Main and worker sessions receive independent [change notices](docs/records.md#usermd-glossarymd-shiftmd) for documentation, local knowledge and shared records visible to them.
- Edit [mapped Markdown](docs/records.md#layout) by line with a revision shared by the agent and the browser. An external change invalidates the old revision.
- Edit numbered criteria, case decisions and idea points with `sft case item` and `sft idea item`.
- Replace a line, a range or a whole letter with `shift_record` without sending the previous text back. All replacements return only the record name and revision. [Numbered reads](docs/records.md#layout) and revision checks keep edits tied to the version the agent saw.
- Capture [ideas](docs/workspace.md#capture-an-idea) as groups of notes before creating cases. Search and edit them from the browser or with `sft idea`.
- Group cases under epics, choose a project prefix for future IDs, attach multiple sources and quote, edit or remove comments. Use `sft` for a grouped command list, then open a command’s help for examples.
- Edit Markdown visually on cards, in mapped documents and in owner decisions. Choose a recipient for each permanent group. Existing groups without a recipient and new groups default to `all`.
- Set [workspace defaults and project overrides](docs/workspace.md#configure-the-workspace) and switch between English and Russian. Browse prepared session context by file and find document reads in the activity log.

### Changed

- CLI writes return compact receipts. Scripts that read the saved card or idea should pass `--json`. Batch idea saves return only the requested changes, in input order.
- Shift directs agents to its own board for cases and ideas. Task help shows how to open the board with `sft web` or list cases with `sft case list`. The main agent checks the current revision and records the verified result on the card.
- Workers receive short instructions, applicable owner decisions and the project glossary alongside the map. Their Shift tools remain read-only. See [worker context limits](docs/workflow.md#optional-herdr-integration).
- The board keeps its filters and scroll position when cards move. Each column scrolls independently. All cases nests visible cases under their epic.

### Fixed

- Worker tools and map entries respect private records even when documentation settings overlap them. Active sessions also check for edits that preserve file size and timestamp.
- When a message starts a turn immediately after a shift in Codex, Shift lets that turn take the letter before queuing an automatic continuation. This avoids a redundant “Hook stopped” notice.
- Concurrent workspace edits to the same Markdown revision report a conflict. Reloading a tab with unsaved card edits prompts for confirmation.
- Links from letters open the referenced case. A link to another section can open the full document from a section view.

## 0.50.0

### Upgrade note

Install Node.js 22.12 or newer, close older Shift clients and back up the project including its private `.shift/` directory before updating. Reload the plugin in every host. Use independent backups without hard links. On Linux with glibc and on macOS the first write to a bbolt archive converts it to LMDB and preserves the original as `history.db.bbolt`. Users on Windows or Linux with musl who have a bbolt archive need to [convert a copy offline](docs/records.md#upgrade-the-archive) before resuming writes.

Bundled Beads support has been retired. Existing `.shift/beads/` data stays in place. The new board starts empty. Keep a compatible Beads installation if you need to revisit those tasks.

### Added

- Install `@iiiokojiadbi/shift` globally to get `sft`. Run `sft web` in a project to open its [local workspace](docs/workspace.md#open-a-project) or outside a project to see the catalog. The loopback server is shared, requires no login and stops after ten minutes of inactivity.
- Use the optional [case board](docs/workspace.md#work-on-a-case) from the browser or `sft case`. Cases keep stable IDs, criteria, decisions, comments and summaries through edits and archiving. Open a case from a saved letter or follow its linked shift.
- Browse owner decisions, mapped documents and saved shifts. For registered projects, [session context](docs/workspace.md#read-the-context) distinguishes blocks prepared for a session from text returned by successful `shift_read` calls.

### Changed

- All four hosts use the same Node.js archive runtime. The release no longer ships separate platform builds of Shift or requires Go to build.
- Keep decisions about a case in the project's chosen tracker. Without a tracker, temporary owner rules can live in a case section until the work ends.

### Fixed

- Codex retries a reminder when the transcript shows that the turn was interrupted before the agent responded, including after a restart with a new transcript.

## 0.45.0

### Upgrade note

Reload the plugin or reopen your session after updating. New `shift` calls require `review="updated"` or `review="no_changes_needed"` for the documentation, section summaries and owner decisions affected by the work. A shift accepted before the update can finish with its original metadata. [Upgrade guide](docs/records.md#upgrading-an-existing-project)

### Changed

- The project map lists sections under each file and shows when to open them. Add a one-line `<!-- shift:summary … -->` below a `##` heading in a mapped document or local knowledge file. Existing maps adopt the layout on their next refresh and preserve project-authored rules.
- `shift_setup` lists missing section summaries on request. A saved shift records the agent's review in `about.md`.
- Before shifting, the agent revisits affected owner decisions and removes rules whose end condition has been met. For unfinished work, its letter records the verified result, next action and how to tell when that action is complete.

## 0.44.1

### Fixed

- Workers receive the saved project documentation map with their first task. Independently launched workers receive the current map again after compaction in all four hosts.
- Built-in Codex subagents receive the map at startup and can reopen it after compaction with `shift_read(path=".shift/SHIFT.md")`.

## 0.44.0

### Added

- Recognize [Herdr workers](docs/workflow.md#optional-herdr-integration) from their launch context and native subagents from their host. Workers can read project documentation through compaction and resume. The main chat owns shifts and record changes.

## 0.43.0

### Upgrade note

If Codex still uses the old Shift marketplace, switch once to `iiiokojiadbi/agent-plugins` by following the [Codex migration instructions](docs/install.md#codex).

### Changed

- One npm release serves Claude Code, Codex, pi and opencode. The two marketplaces can follow `latest` from a catalog without the source checkout.
- Shift uses the matching platform runtime from the package manager or a verified local cache. The first operation that needs an uncached runtime downloads the exact release for that platform.

## 0.42.3

### Fixed

- opencode keeps a waiting letter when it rejects a prompt during preparation. Shift retries the letter on the next prompt, including after a restart, and recognizes an accepted letter even when another plugin adds text around it.
- Claude Code keeps Shift inactive in an empty project whose path contains `EACCES` or `EPERM`. A genuine permission error still counts as a directory that may contain project records.

## 0.42.2

### Fixed

- Claude Code no longer takes unreadable settings for absent ones when a folder on the path is named ENOENT. The reason of a failed stat is read where it stands, and a code on the error decides first.

## 0.42.1

### Fixed

- Claude Code recognizes a project without Shift settings as one that has not started. The engine words a missing path as `$.fs.stat(<path>) failed: ENOENT`; the adapter took it for unreadable settings and kept the mod on with a warning, so a new project still showed every Shift tool and the doctrine.

## 0.42.0

### Added

- Start Shift in a project on request. The agent calls `shift_start`: it writes the settings, keeps `.shift/` out of Git, creates an empty board and returns the instructions.

### Changed

- Shift stays out of a project until it is started. It writes nothing there, adds nothing to the agent's prompt and sends no reminders; the agent sees only `shift_start`. A project counts as started when it keeps any Shift record or its settings hold a choice of the owner's. Settings at their defaults with no record are what earlier versions wrote by themselves.
- `shift_start` in a project that already runs writes nothing. With a board it says so; without one it says the board is missing and leaves it to the agent.
- Every Shift tool but `shift_start` is refused in a project that has not started or is turned off. Codex shows the tool names in every project; only the calls are refused.
- Open chats follow a project that starts or loses Shift while they are open.

### Fixed

- pi no longer installs the task command or touches the Git exclude when `/shift-tasks` is typed in a project where Shift is off or not started.

## 0.41.1

### Changed

- Install Shift through `@iiiokojiadbi/shift` on all five supported platforms. The stable release pins runtime builds published as platform-suffixed versions of the same package. npm installs the build for the current OS and CPU.

## 0.41.0

### Added

- Edit internal Markdown through `shift_record`, with version-checked replacements, drafts and a working letter per chat. Use `shift_guide(section="migration")` to adopt existing internal Markdown and retire older files safely.
- Use the optional project command `./.shift/bin/shift-task`. Its `prime` shows Shift's conventions and the bundled Beads workflow. Tasks live in a private workspace separate from shift records.
- Configure how many full letters and earlier descriptions to receive, when to prepare the tracker, whether to show early reminders and how deeply to scan documentation. Startup creates or upgrades commented settings and preserves supported choices.
- Browse mapped knowledge by topic with `shift_read`. Owner decisions can specify when they expire and link to relevant tasks.

### Changed

- The board carries stage goals and the current shared focus. The letter carries the next step, and its opening paragraph supplies the description used in later restores.
- By default Shift retains ten completed shifts and delivers one full letter and nine earlier descriptions. The working records, documentation map and retained snapshots live in `.shift/history.db` by default. Read complete snapshots by ID with `shift_history`.
- The agent's startup instructions explain when to maintain project documentation and how to use the optional tracker.

### Fixed

- Preserve and deliver a waiting letter to its own chat across restarts. Keep undelivered shifts recoverable and preserve saved history when settings cannot be read.
- Preserve project-authored map text across interrupted upgrades and keep private records out of Git. Subagent restrictions on shifting leave other plugins available.

## 0.40.0

### Changed

- Each chat receives the full documentation map when it starts or shifts. During retained history, including resume, external edits report only the affected documents, sections, descriptions and pins. Known edits by the same agent advance its checkpoint silently.
- The single final reminder for a reported window of 258,400 tokens in Codex moves from 184,800 to 205,632. A chat that already received its final reminder keeps it across the upgrade.

## 0.39.0

### Added

- Mark a document with `archived: true` in its frontmatter to show a short reference in the documentation map. Its path, description and pins stay visible, and `doc_outline` provides its full outline.
- The records section of `shift_guide` explains how to maintain documentation during work, reconcile owner decisions in place and keep the board useful after a shift.

### Changed

- Active documents keep their descriptions and sections at every map size. Existing `[docs] max_chars` values remain valid and no longer truncate the map.
- Codex users can follow the `codex-stable` marketplace branch and upgrade between sessions with `codex plugin marketplace upgrade shift`.

## 0.38.2

### Changed

- Size reports now show the combined token count first, followed by aligned counts for the session and continuation. The documentation map is marked as part of its parent file. Up to three saved letters appear separately.
- The Codex update instructions cover upgrading between sessions so active hooks can finish using their installed version.

## 0.38.1

### Fixed

- Type `$shift` in the Codex terminal to choose from four actions. Select `unshift` to restore the latest letter with your request, or `shift` to start a shift. The `sizes` and `tasks` entries display their reports without a model call. The typed double-slash aliases still work.

## 0.38.0

### Added

- In the Codex terminal, `//unshift review the project` restores the latest letter alongside your request. `//shift` asks the agent to prepare and perform a shift. `//shift_sizes` and `//shift-tasks` print reports without calling the model.
- The `shift_sizes` tool estimates the context cost of each entity, including up to three saved letters. From a checkout, `bun run shift:sizes [project]` counts the rendered text with the o200k_base tokenizer.

### Changed

- Shift reminders follow the window Codex reports. A 475,000-token window gets a soft hint at 300,000 and a final reminder at 410,000. A 258,400-token window gets one final reminder at 184,800.
- The standing instructions keep the documentation map and direct the agent to update records and documentation during the work. Record formats are available on demand in `shift_guide`.
- Restored trackers include every open item, the closed count and up to ten recent closures. The full tracker stays on disk. New items record creation and closure times. Older entries retain their file order.

### Fixed

- Codex restores the session files once after a shift and checks saved history before resending them on resume. Changed documentation entries and record warnings are delivered separately. Concurrent hooks deliver a threshold reminder once.
- The waiting letter is parked before the adapter announces that the shift is waiting. Completed patch evidence distinguishes the agent's own edits from external edits, including mixed edits to one file. Links between task notes and trackers are checked after the writing turn.

## 0.37.0

### Added

- Codex joins the shared release. Install `shift@shift` from the tagged marketplace and start the usual CLI. The plugin loads SHIFT.md with its documentation map, and the agent can shift and continue from its letter or wait for the owner.

### Fixed

- Shift history shows an unknown token count when the harness has no reading for the transition. A missing reading previously appeared as zero.

## Codex plugin 0.1.0

- Install `shift@shift` from the tagged Git marketplace and launch the standard CLI with `codex`.
- Load SHIFT.md and the documentation map at session start, refresh changed documents, and use the shared work record tools.
- Request a shift in the current thread, continue from the letter or wait for the owner using the local app server.

## 0.36.1

### Fixed

- In Claude Code, an `Edit` or `Write` that the harness held for the machine's owner to review wrote nothing, yet the mod counted it as a written file: it wrote the toc of a document nobody touched and told the agent that the file had changed. Such a call is no write now, so nothing follows it.

## 0.36.0

### Fixed

- In Claude Code, a prompt let in while a shift was letting the history go — a task notification, another plugin's message — started a turn before the shift's message: the agent worked without its letter for minutes, and the harness drew the queued shift prompt twice. The message after a `continue` shift now goes into the history the compaction leaves, so everything let in after the compaction reads the letter first, and the turn starts from one line. A compaction the mod did not ask for never takes the message or stands for the shift's let-go; a refused command or a skipped compaction falls back to the whole message as the prompt.
- The session block — `SHIFT.md`, `OWNER.md`, `GLOSSARY.md`, `TASKS.md` and the doctrine — is read again before the shift's message enters the history, so a turn let in right after the compaction never reads stale files under a letter that says they were read.

### Changed

- In Claude Code the transcript shows the `/compact` the shift runs and its "Compacted" row, and the letter arrives as a plain history message, without the "The shift plugin sent a message" frame. The shift is the agent's decision; those rows are not typed by the person. pi and opencode are unchanged.

## 0.35.0

### Fixed

- A message the owner sent while a shift was letting the history go reached the agent before its letter: the harness ran the queued message first and the letter's prompt only after that turn, so the agent answered without its records. Now, while a shift waits for its turn to end or lets the history go, the owner's message is held and goes to the agent after the letter, in the same prompt and marked as written during the shift; its attachments go with it. A held message is never lost: if the next turn does not start it waits with the letter for the owner's next message, and if the shift is not made it goes with that news. Slash commands are not held.
  - Claude Code: the message is taken back from the queue, and the owner sees a row that it waits for the shift.
  - pi: input typed during the let-go is held the same way; the let-go no longer runs inside pi's settled handler, which made pi keep the owner's input until the shift was over.
  - opencode: the message waits before it enters the session, then carries the letter; several messages sent during one shift keep their order, and only the first carries the letter.
- The npm package's tests left a folder in the system's temporary directory for every test on every run; they now keep them under one folder and remove them.
