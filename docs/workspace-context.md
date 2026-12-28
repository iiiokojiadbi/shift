# Inspecting project context

- Read the context
- Records and knowledge
- Mechanisms and the code map
- Follow and review links
- Find a record by name
- Read saved shifts
- Context size
- Session context and activity

[Open the workspace](workspace.md) to compare what a role can receive with the record of an actual session.

## Read the context

Open **Shift → Instructions** to preview the built-in text for the current project settings. **At startup** shows the main agent’s instructions at the selected [support level](../README.md#support-levels) (Full or Full + Exp) or a worker’s instructions with read access, shared edits or no tools. **On request** opens with `shift_guide()`, the same main instructions without the startup wrapper. Look there for the record formats. The four topics cover document controls, advanced edits, recovery and saved history, and project upgrades. Use **Source text** to see the original text, including any message wrapper.

The Full + Exp preview shows a host with continuation support. OMP offers only the requested wait. The selectors change only the preview. For the block prepared for a particular session, open **Session context**. For the start after a particular shift, open **Shifts**.

## Records and knowledge

The **Shift** group also lists readable project records. Links to the working letter or user decisions are excluded. `map` opens the interactive map, `glossary` defines project terms and `board` holds the agent’s goals and current focus. The working letter stays with the agent. These views are read-only. **Decisions** remains the place to read and edit user rules. **Documentation** lists mapped documents.

**Runbooks**, **Experience** and **Mechanisms** open independently in the sidebar. Each section has its own icon and record count. Within a group, look for the short name, such as `adapter` under **Mechanisms**. Links, search and entries with matching names use the full name, such as `mechanism:adapter` or `experience:testing`. Empty sections stay hidden. Open **Runbooks** for procedures or **Experience** for lessons, traps and observations. From either side, follow a link, add a connection or remove it without editing the text.

## Mechanisms and the code map

**Mechanisms** contain standalone explanations of code in every documentation mode. Open one to compare its selected files with the last verification. The status shows changed or unavailable paths and any recorded Git context. Saving an edit leaves the explanation unverified until the agent [checks it again](knowledge.md#knowledge-and-where-it-goes). Mechanisms have no links panel. Agents can open the [source map](source-checks.md#check-knowledge-against-project-sources) for the full set of places, including routes with no verification role.

**Code map** lists [selected starting points](source-checks.md#starting-points). A navigation-only entry shows the route without a verified excerpt. Check a broken route separately from changes to the evidence. Search by file, symbol, topic or note. A lost line route shows the former selection, marked as historical. Open a point to read the selected source beside its explanation, then choose **Open record** to visit the full record. The record also lists its own starting points below the text. Closing a preview there returns you to the same place. On a phone the explanation appears above the code. Scroll the code horizontally to read long lines.

The preview checks the binding again when you open it. A verified move shows the current lines. If the explanation or any dependency needs review, Shift withholds the excerpt and line numbers. Source text stays in the working tree.

## Follow and review links

For runbook and experience links, the first name supplies a topic. The map lists linked documents under that topic with a left arrow and the link ID. A runbook points to related experience with a right arrow. Use exact, unique `##` headings. Shadow Docs saves the full heading path, such as `Auth → Users`. Adding that path again for an existing, unambiguous short link preserves the link ID. Omit the last argument to suggest the topic for the whole target. From a runbook you can connect an experience topic to a step or connect a procedure to documentation. Each link is visible from both ends in the workspace.

```sh
sft link runbook:releases "Prepare the release" docs/development.md Release
sft link experience:releases Releasing runbook:releases "Publish the npm release"
sft link experience:build Cache docs/build.md
sft links runbook:releases
sft links k-12
sft links --review k-12
sft links --review
sft links --review docs/development.md
sft links --json
sft unlink k-1
```

Use `sft links k-12` with the ID from a warning to inspect one connection, even after the target returns. With `--review`, text output distinguishes a resolved ID, an unknown ID and an unmatched path. JSON contains only matching rows, so omit `--review` to distinguish a resolved row from an unknown ID. Project paths in `sft link` and `sft links` can start with `./`.

Use `sft links --review` for counts by target, then supply a path or knowledge name to see individual IDs, topics and reasons. With `--json` the result stays an array of individual rows. Each group can include several unrelated reasons to follow a link. Check them separately. A missing or inactive document can be temporarily unavailable.

Use the ID from your own list for removal. Adding the same link twice returns its existing ID. If a file or section disappears, inspect the unresolved connection with `sft links`, add the corrected link and remove the stale one. The metadata stays in the project's private history database.

## Find a record by name

Use `sft records --knowledge` to list just the available knowledge names. Add `--json` for an array of names.

Run `sft records` to list the top-level records and `sft records board` to read one as Markdown. Use `sft glossary` or `sft map` for direct access. Use `sft document runbook:releases "Prepare the release"` to open a knowledge topic. Find knowledge names under Knowledge in the startup map or `sft map`. The latter prints the full map, including individual assets. Compare the `map` row in `shift_sizes(role="main", details=true)` or use `role="worker"` to estimate startup cost. The Documents figure excludes asset listings. Describe a common asset folder when its contents serve one purpose. Exclude unwanted caches explicitly, e.g. add `"docs/cache/"` to `docs.exclude`. Use the same knowledge name in `sft document`, `sft link`, `sft links`, `sft sources` and `sft annotations`. Their current map, link and source results use these names in text and JSON. Saved snapshots, internal link targets and recorded paths keep their original identities. Use [annotation queries](annotations.md#shared-annotations) to find related marks by path or review state. The browser shows logical names for internal records, which live in SQLite. Project documents keep their paths. For the version prepared at a particular time, open a shift or session context.

## Read saved shifts

Ideas, shifts, session context, the activity log, project records, documents and decisions share a reading column. It stays centered in the window when there is room for the sidebar and adapts to the available space on narrower screens.

The browser renders tables, lists and code, skips embedded HTML and shows image descriptions without fetching images. Glossary fields appear on separate lines with bold labels in SHIFT, session context, the activity log and saved shifts. Numbered glossary reads keep the original Markdown, line numbers and blank lines when copied. Long inline commands can wrap at punctuation without adding characters. New snapshots keep the glossary path from the time of capture. Older snapshots use the default path and the current glossary setting. This formatting leaves the Markdown sent to the agent unchanged. The generated map and historical snapshots are read-only. Use the CLI for exact Markdown, including frontmatter and map hints. Relative Markdown links in a project document use the same mapped-file reader as the CLI. The working map includes headings, named passages and pinned advice. Open a path or use `sft document PATH HEADING` to read the mapped source.

**Shifts** marks snapshots taken at native history replacement as **Host shift**. Open one to read the saved letter. This is the archive copy. Its existence says nothing about later prompt delivery.

**Shifts** lists the newest saved shifts first, with their descriptions, stable IDs, times and token counts when available. For an explicit shift, open the entry to inspect what Shift prepared for the next stretch. The session block holds the instructions and files supplied by the adapter. A link to a knowledge file in the map costs only the text of the link. The continuation shows the board, earlier history and letter as assembled for this shift. Records can change while a letter waits. The adapter's receipt covers only the letter.

The view identifies missing parts. An older shift, an unregistered project or an expired observation may have no startup snapshot. Shift leaves that gap visible. Later reads appear in **Activity log**. For the full [archive at acceptance](project-memory.md#saved-shifts), use `sft history ID`.

For an abandoned pending or unsettled shift, open the snapshot and select **Delete snapshot**. This is also available for an unconfirmed continuation or an unknown delivery mode. First stop the original session and check the letter with `sft history ID`. Confirming permanently removes that snapshot and its pending delivery. A changed status requires reopening the snapshot. Current records and other shifts stay intact. [Explicit waits](project-memory.md#saved-shifts) expire automatically.

## Context size

**Context size** estimates the text Shift supplies, excluding the host’s own instructions, tools and conversation. Switch between main and worker. Expand the map for each file’s contribution and `decisions` for the selected role’s groups. Group counts are approximate because the tokenizer measures the whole delivered file separately. Full documents and local knowledge available on request and archived letter sizes are listed separately outside the total. Use the arrow beside a file to open it. The map and user decisions open with the selected role’s filters. Expand previous shifts to see the cost of each included description or letter. The working letter stays private. The workspace estimates it from the last completed shift when available.

In the Shadow Docs preview, a numbered file opens the whole document, even when another folder has a file with the same name. Use the working map for headings and named ranges. The startup preview still includes knowledge topics. Follow a document link under a topic to see the relevant passage. The worker preview is read-only. Use **Back** to return to the size report.

The view opens while Shift calculates the report. You can leave and come back during the calculation. On return, Shift reuses a calculation in progress or shows the previous report while updating it. If you save changes in the same tab, Shift discards pending results and starts a fresh calculation when you return. The browser keeps separate reports for main and worker in memory until you leave the project. If the calculation fails, select **Try again**.

The size view pairs character and token counts. For [Shadow Docs](map.md#startup-map-budget), compare the next startup map to the full Documents section outside the total. The startup figure includes the actual cost of any overflow notice. The project budget and fixed path reserve have separate counters. Select a group to see all visible files, folded files, paths outside the budget, files with current descriptions or named range descriptions, pending reviews or files with no description or navigable sections. Filter by missing description, exceeded limits or a contents list that needs attention. Each row shows the line count and current description length. See [document checks](shadow-docs.md#check-documents-and-contents-lists) for settings and the audit command. Open a path to inspect the source. File and outline costs are separate. These are estimates for the next delivery. See **Session context** for a previous delivery.

The main agent can call `shift_sizes` at any time. Set `role="worker"` for the worker view with read tools and `details=true` for the file tree. This estimate uses the read-only instructions. The instruction preview also shows workers with shared edits and workers without tools. The main estimate can use that agent’s working letter. Both reports count rendered text locally with o200k_base and label the fallback estimate of four characters per token. A host’s own tokenizer and the next letter may give different totals.

## Session context and activity

After registration, **Session context** shows the Shift blocks a host prepared for identified sessions and their main or worker role. Open a snapshot to read the instructions and each prepared file in separate panels. Internal record labels use logical names. Saved paths and captured text stay intact. A worker snapshot shows its short instructions and the available map, user decisions and glossary. Older worker snapshots show only the map that was prepared at the time.

**Activity log** lists successful `shift_read` calls separately. Each entry records the resolved record or document path, optional section and exact text the tool returned for the identified session. Opening a document in the user view does not count as an agent read. An explicit letter receipt identifies the session whose adapter acknowledged delivery. Reading a copy in another chat or acknowledging an expiry notice does not create this receipt. Entries without a receipt have unknown delivery status. A snapshot alone does not record a model's reading or reasoning.

Registered projects retain up to eight prepared blocks, eight shift starts and eight successful reads per session, host and role, with a shared project limit of 100 entries or 32 MiB. Repeated reads have distinct entries and count in full toward the limits. Identical results share one stored copy until the last entry using it expires. Identical consecutive prepared blocks and individual entries larger than 4 MiB are skipped. Update the CLI and restart the local workspace server alongside the plugin so both can open shared results. Use `sft contexts --json` to list recent observations and `sft contexts ID` to inspect the saved text.
