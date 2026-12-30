# Inspecting project context

- Read the context
- Records and knowledge
- Annotations and the code map
- Follow and review links
- Find a record by name
- Read saved shifts
- Context size
- Session context and activity

[Open the workspace](workspace.md) to compare what a role can receive with the record of an actual session.

## Read the context

Use the arrow beside **Decisions** on the canvas and select **Instructions** to preview the built-in text for the current project settings. **At startup** shows the main agent’s instructions at the selected [support level](../README.md#support-levels) (Full or Full + Exp) or a worker’s instructions with read access, shared edits or no tools. **On request** opens with `shift_guide()`, the same main instructions without the startup wrapper. Look there for the record formats. The four topics cover document controls, advanced edits, recovery and saved history, and project upgrades. Use **Source text** to see the original text, including any message wrapper.

The Full + Exp preview shows a host with continuation support. OMP offers only the requested wait. The selectors change only the preview. For the block prepared for a particular session, open **Session context**. For the start after a particular shift, open **Shifts**.

## Records and knowledge

Use the arrow beside **Documents** to open the interactive project map. The related views show the project glossary and the agent’s goals and current focus. These are the read-only records `map`, `glossary` and `board`. The working letter stays with the agent. Open **Decisions** to read or edit user rules.

Select **Annotations** on the canvas to read the shared notes. Each note has the same ID on the canvas and the project map. A title can change without moving the record.

## Annotations and the code map

Use `shift_read(name="#42")` for the explanation and `shift_read(annotation="#42")` for the full list of places alongside the text. [Skills](knowledge.md#supplement-an-installed-skill) remain in their client locations.

Use the arrow beside **Annotations** to open **Code map**. It lists [selected starting points](source-checks.md#starting-points). A navigation-only entry shows the route without a verified excerpt. Check a broken route separately from changes to the evidence. Search by file, symbol, topic or note. A lost line route shows the former selection, marked as historical. Open a point to read the selected source beside its explanation, then choose **Open record** to visit the full record. The record also lists its own starting points below the text. Closing a preview there returns you to the same place. On a phone the explanation appears above the code. Scroll the code horizontally to read long lines.

The preview checks the binding again when you open it. A verified move shows the current lines. If the explanation or any dependency needs review, Shift withholds the excerpt and line numbers. Source text stays in the working tree.

## Follow and review links

Use `sft annotations docs/guide.md` to find related notes. Inspect the reason for a warning with `sft annotations --review` and the claim's evidence with `sft sources --review`. Read [the same connections in either direction](annotations.md#read-the-graph).

## Find a record by name

Run `sft records` for the top-level records, `sft records board` for the board and `sft glossary` for terminology. Use `sft map` to find an annotation ID and `sft document '#42'` to read the note. Quote the ID in shell commands.

Compare `sft map --startup main` and `sft map --startup worker` for the current projections. Use `shift_sizes(role="main",details=true)` for a breakdown. The full map includes individual assets.

## Read saved shifts

Open the full **Shifts** view from the canvas to browse letters. Select **Session context** to inspect a prepared block or **Memory versions** to inspect the local backup. The reader stays centered and adapts to the width of the window.

The browser renders tables, lists and code, skips embedded HTML and shows image descriptions without fetching images. Glossary fields appear on separate lines with bold labels in project records, session context, the activity log and saved shifts. Numbered glossary reads keep the original Markdown, line numbers and blank lines when copied. Long inline commands can wrap at punctuation without adding characters. New snapshots keep the glossary path from the time of capture. Older snapshots use the default path and the current glossary setting. This formatting leaves the Markdown sent to the agent unchanged. The generated map and historical snapshots are read-only. Use the CLI for exact Markdown, including frontmatter and map hints. Relative Markdown links in a project document use the same mapped-file reader as the CLI. The working map includes headings, named passages and pinned advice. Open a path or use `sft document PATH HEADING` to read the mapped source.

On Home, the line below a completed shift counts new annotations, edits and explicit source confirmations by the main chat. The next line counts distinct annotations and files. For example, creating a note and editing it twice gives three actions on one annotation. Saving a whole-file description twice counts one file. Passage labels, folder descriptions, reads, previews, rejected writes and retries of a successful creation contribute nothing. The workspace, CLI, workers and other chats have no share in this chat’s totals.

Select a shift and expand **During this window** above the letter to see the actions by annotation and the files described. Titles come from the saved snapshot. Unavailable entries can contribute to the totals without appearing in the list. Zero means tracking was active and saw no changes. Older and unfinished shifts show **No data for this window**. A [partial window](project-memory.md#saved-shifts) shows only the recorded part.

**Shifts** marks snapshots taken at native history replacement as **Host shift**. Open one to read the saved letter. This is the archive copy. Its existence says nothing about later prompt delivery.

**Shifts** lists the newest saved shifts first, with their descriptions, [short shift IDs](project-memory.md#retention-and-transfer), times and token counts when available. Copy the displayed ID directly into `sft history`. For an explicit shift, open the entry to inspect what Shift prepared for the next stretch. The session block holds the instructions and files supplied by the adapter. A link to a knowledge file in the map costs only the text of the link. The continuation shows the board, earlier history and letter as assembled for this shift. Records can change while a letter waits. The adapter's receipt covers only the letter.

The view identifies missing parts. An older shift, an unregistered project or an expired observation may have no startup snapshot. Shift leaves that gap visible. Later reads appear in **Activity log**. For the full [archive at acceptance](project-memory.md#saved-shifts), use `sft history ID`.

For an abandoned pending or unsettled shift, open the snapshot and select **Delete snapshot**. This is also available for an unconfirmed continuation or an unknown delivery mode. First stop the original session and check the letter with `sft history ID`. Confirming permanently removes that snapshot and its pending delivery. A changed status requires reopening the snapshot. Current records and other shifts stay intact. [Explicit waits](project-memory.md#saved-shifts) expire automatically.

## Context size

Open **Context size** in the Home header. On a wide screen, compare the token breakdown on the left with the startup map budget on the right. The meter shows the share of the configured map budget used at the next start. The path reserve is separate.

**Context size** estimates the text Shift supplies, excluding the host’s own instructions, tools and conversation. Switch between main and worker. Expand the map for each file’s contribution and `decisions` for the selected role’s groups. Group counts are approximate because the tokenizer measures the whole delivered file separately. Full documents and local knowledge available on request and archived letter sizes are listed separately outside the total. Use the arrow beside a file to open it. The map and user decisions open with the selected role’s filters. Expand previous shifts to see the cost of each included description or letter. The working letter stays private. The workspace estimates it from the last completed shift when available.

In the Shadow Docs preview, a numbered file opens the whole document, even when another folder has a file with the same name. Use the working map for headings and named ranges. An annotation ID opens the current record. The worker preview is read-only. Use **Back** to return to the size report.

The view opens while Shift calculates the report. You can leave and come back during the calculation. On return, Shift reuses a calculation in progress or shows the previous report while updating it. If you save changes in the same tab, Shift discards pending results and starts a fresh calculation when you return. The browser keeps separate reports for main and worker in memory until you leave the project. If the calculation fails, select **Try again**.

The size view pairs character and token counts. For [Shadow Docs](map.md#startup-map-budget), compare the next startup list with the full map outside the total. Both figures include visible annotation rows, manual paths and assets alongside the documents. The report counts omitted annotation rows, manual paths and assets separately from document paths outside the budget. The filters below the budget count documents only. The map entry in the session tree also includes the map markers and any always-loaded paths. The startup figure includes the actual cost of any overflow notice. The project budget and fixed path reserve have separate counters. Select a group to see all visible files, folded files, paths outside the budget, files with current descriptions or named range descriptions, pending reviews or files with no description or navigable sections. Filter by missing description, exceeded limits or a contents list that needs attention. Each row shows the line count and current description length. See [document checks](shadow-docs.md#check-documents-and-contents-lists) for settings and the audit command. Open a path to inspect the source. File and outline costs are separate. These are estimates for the next delivery. See **Session context** for a previous delivery.

The main agent can call `shift_sizes` at any time. Set `role="worker"` for the worker view with read tools and `details=true` for the file tree. This estimate uses the read-only instructions. The instruction preview also shows workers with shared edits and workers without tools. The main estimate can use that agent’s working letter. Both reports count rendered text locally with o200k_base and label the fallback estimate of four characters per token. A host’s own tokenizer and the next letter may give different totals.

## Session context and activity

After registration, **Session context** shows the Shift blocks a host prepared for identified sessions and their main or worker role. Open a snapshot to read the instructions and each prepared file in separate panels. Internal record labels use logical names. Saved paths and captured text stay intact. A worker snapshot shows its short instructions and the available map, user decisions and glossary. Both roles use the same snapshot format. Keep an [earlier session log](upgrade.md#upgrade-the-archive) with its matching client.

**Activity log** lists successful `shift_read` calls separately. Each entry records the resolved record or document path, optional section and exact text the tool returned for the identified session. Opening a document in the user view does not count as an agent read. An explicit letter receipt identifies the session whose adapter acknowledged delivery. Reading a copy in another chat or acknowledging an expiry notice does not create this receipt. Entries without a receipt have unknown delivery status. A snapshot alone does not record a model's reading or reasoning.

From Home, open **Activity log** to browse reads by day. Search the loaded entries by path, section, host, role or full session ID. Select a session beside the timeline or above it on a phone. The filter distinguishes hosts and roles even if they share a session ID. Open a read for its saved text. **Back** keeps the search and session selection while the session remains in the log.

Registered projects retain up to eight prepared blocks, eight shift starts and eight successful reads per session, host and role, with a shared project limit of 100 entries or 32 MiB. Repeated reads have distinct entries and count in full toward the limits. Identical results share one stored copy until the last entry using it expires. Identical consecutive prepared blocks and individual entries larger than 4 MiB are skipped. Update the CLI and restart the local workspace server alongside the plugin so both can open shared results. Use `sft contexts --json` to list recent observations and `sft contexts ID` to inspect the saved text.
