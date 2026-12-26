# Local workspace

- Open a project
- Configure the workspace
- Capture an idea
- Work on a case
- Edit documentation and user decisions
- Read the context
- Check tool usage

Agents maintain project knowledge while they work, even with the workspace closed. Open it when you want to see [annotations beside a passage](#edit-documentation-and-user-decisions), browse [procedures, experience and explanations](#read-the-context) or check what an agent received. Editing tools and the case board are optional.

## Open a project

Install the shared npm package globally to expose `sft`. Run `sft web` from a project using Shift or pass `--project PATH`. Outside a project the command opens the global catalog. The catalog records the project UUID in `.shift/workspace-id`. After moving a project, run the command in its new location to reconnect the same ID. Use `--no-open` when a graphical browser is unavailable. Run `sft projects --json` for registered locations.

Select Projects at the top of the sidebar to open another registered project in the same window. The catalog uses the full window and keeps open project tabs in the header. Returning to a project restores the sidebar.

You can open or close the sidebar without scrolling back to the top. On small screens, use the menu button in the pinned header. On desktop, use the arrow on the edge of the sidebar. The icons stay visible when the sidebar is collapsed. Hover over an icon or focus it with Tab to see its group over the current view. A document folder shows just that folder and its files. Select an item directly from the preview or press Escape to dismiss it. Previewing a folded section leaves it folded.

The project tabs remember the last section you visited. In the expanded sidebar, indentation groups files under their folders. Opening a document from the map marks its file in the sidebar. If the folder is closed, its name changes color until you open it. When you switch projects, the current view stays available while the next one loads. Finish or discard card edits before switching projects.

The default catalog address is `http://127.0.0.1:42583/`. The project URL includes its ID in `?project=...`. Bookmark either address and reopen it while the server is running. The terminal prints the same URL it opens in the browser. With `--json`, use the `url` field.

The server runs as a detached process bound to IPv4 loopback. Local clients can read registered projects and edit cases without signing in. The first client starts the server and further clients reuse it. The catalog lives in the user's private state directory. `SHIFT_WORKSPACE_HOME` selects a separate catalog with its own port. Set `SHIFT_WEB_PORT` to override the port. `sft web enable` opts the current project into startup with a main session.

A visible tab keeps the server running, even while you edit a draft. It checks the connection every four minutes unless other requests keep the server active. Hidden tabs pause both health checks and live updates. The server exits ten minutes after the last request finishes.

When you return, the tab checks the connection. If it cannot reach Shift, leave the tab open, run `sft web --no-open` in the same environment and select **Check again**. The board refreshes in place. An open editor keeps its draft instead of reloading it. Shift never resends a save automatically. If a save lost its reply, check the result in another tab before trying again.

The first archive request starts one helper process for all tabs and projects on that server. It keeps the tokenizer ready and reopens each project’s databases for each operation. It exits with the server. After a crash or unusually high memory use, the next request starts a replacement.

A worker can use the documentation while the workspace is closed.

Open **Memory versions** to check [private backups](records.md#private-memory-versions), inspect queued work and see the most recent local commit and push. Select a commit to read its changes as plain text. Reopen the page to refresh it after a sync. Configuration and recovery are available through `sft backup`.

## Configure the workspace

Run `sft settings --json` outside a project for the global defaults or inside a started project for its effective settings. Use `--project PATH` to select another project. Shift reads two optional files in order. `~/.shift/workspace.toml` sets your defaults and `<project>/.shift/workspace.toml` overrides only the fields you specify. The web catalog uses the global settings. Reopen the project or reload the page after editing a file.

After an in-place upgrade, a server started with 0.50.0 may serve the new browser client without the settings API. The client displays a warning and uses the built-in defaults. Save open edits, close the workspace tabs, allow eleven minutes for the idle server to exit and run `sft web` again. Invalid settings on a current server still produce an error.

Each file must declare its own `schema_version`. The workspace has a separate format because the plugin upgrades `settings.toml` and removes keys it does not know. Reading workspace preferences never creates, upgrades or rewrites a file. An unsupported version, unknown key or invalid value reports the file and stops loading the affected settings and creating cases. CLI reads of existing cases remain available except for `sft case list --order title`, which needs the configured sorting language.

These are the built-in defaults.

```toml
schema_version = 1

[ui]
language = "ru"
theme = "light"

[cases]
language = "ru"
default_status = "todo"

[board]
statuses = ["hold", "todo", "in_progress", "done"]
```

For an English interface in one project, keep just these lines in the project file.

```toml
schema_version = 1

[ui]
language = "en"
```

- Select RU or EN in the upper-right corner of the header to change the interface language. The switch updates labels in place and keeps your current filters and document view. The browser remembers the language separately for each project and for the catalog.
- Choose a light or dark theme in the header. Your choice applies to the catalog and all projects in the same browser at this workspace address. The browser applies it before the page appears on reload. After an upgrade, the first project or catalog you open with a saved theme supplies the shared choice. Until you choose a theme, each view uses its configured default. Neither switch edits the settings files.
- `cases.language` tells an agent reading `sft settings --json` which language to write in. It does not translate existing content or enforce the language of text entered by a user.
- Include every status once when reordering columns. The IDs above correspond to the stored and CLI values `Hold`, `To Do`, `In Progress` and `Done`. Existing cards retain their status. An explicit new case status takes precedence over `default_status`.

Open Project settings next to the theme control to set the prefix for future cards. Run `sft case prefix` to see it and `sft case prefix SHIFT` to change it. Use `--previous CASE` when setting a prefix to check the expected old value. This project-local value lives with the sequence in the case database. Use 1–12 ASCII letters and digits, starting with a letter. Shift uppercases the prefix. The default is `CASE`. Changing it after `CASE-4` gives the next card `SHIFT-5`. Existing IDs, links and the numeric sort order stay intact.

## Capture an idea

Open **Ideas** in its own sidebar section below Archive. The page contains headings and bullet lists. Each existing idea keeps its ID, title and points. Groups appear in creation order. Type in **New group** at the bottom and press Enter to begin the list, or save just the heading. Enter after a plain point inserts the next point. Enter on an empty point takes you to the next group heading. Click **New point** under a group to add to it. Click any text to edit it in place. The visual editor supports Markdown formatting and slash commands. Search matches the group title and its points. On wide screens, the search field sits to the right of the first group. On narrower screens, it sits above the groups. Search and draft actions stay in view as you scroll.

**Save** or Ctrl+Enter (Cmd+Enter on macOS) applies all edits together, including changes hidden by the search. You can restore a removed group or point until you save. If another window changed a group you edited, the whole save is rejected and the draft remains open. Copy the edits before reopening Ideas to see the new revision.

Ideas live in a separate SQLite database under `.shift/ideas/`. They have no status, case ID or effect on the board. The CLI and browser use the same IDs, revisions and atomic save.

```sh
sft idea create "Release" --point "Check notes" --point "Test install"
sft idea list --search install
sft idea item 1
sft idea item 1 1 "Verify upgrade" --revision 1
sft idea item 1 new "Check links" --revision 2
```

Use the ID and revision returned in your project. `sft idea item ID` lists numbered points. Supply a number and text to replace one, `new` to append, or a number and `--delete` to remove one. Pass the group revision for every change. Repeated `--point` values replace the list in order. Rename with `--title` alone to keep all points, use `--clear-points` to empty the list, or delete a group with `sft idea delete ID --revision N`. For a multi-group edit, run `sft idea save --help` for the JSON format. Use `--from FILE` or pipe the array to `--from -`. A conflict rolls back the entire batch. The CLI returns one result per operation in input order. Even with `--json`, unrelated groups are omitted. Use `sft idea list` to read the whole page.

## Work on a case

Run `sft` without arguments for a command map, `sft case` or `sft idea` for a group, and `sft case edit --help` for individual flags. For agent work, use the following entry points.

| Browser | Agent |
|---|---|
| Board, All cases and Archive | `sft case list`, `--archive`, `--open`, `--status "In Progress"`, `--criteria any\|todo\|none`, `--order number\|recent\|title` |
| Case or epic, linked cases, sources, checklist, decisions and result | `sft case show ID --json`, then `sft case edit ID --revision N` with the changed fields |
| Comments | `sft case comment`, `edit-comment`, `delete-comment` |
| Ideas | [`sft idea`](#capture-an-idea) |
| Documentation map and sections | `shift_read`, `doc_outline`, `docs_mentioning`. Edit [mapped files](#edit-documentation-and-user-decisions) at their project paths. |
| Decisions and internal knowledge | `shift_read(name)` to read and `shift_record` to edit [internal records](records.md#layout). Edit configured file sources directly. |
| Saved shifts | `shift_history` |
| Session context and Activity log | `sft contexts --kind prepared` and `sft contexts --kind read`. Open either with `sft contexts ID`. |

Drag a case to another column. The destination changes color as you drag over it. The card shows **Moving…** while the server handles the request. Once confirmed, the card changes columns and both counts update together. To move a case with the keyboard, focus the card, press Enter, choose **Status** and save. You can use the same selector on a phone.

Each column scrolls independently, keeping its status and count visible. Case cards show how many acceptance criteria are complete. An epic with linked cases shows a count and a progress bar. Each linked case marked **Done** counts once, including archived cases. Filters do not change that total. On phones the columns stack vertically. The board, list and archive share a filter bar that wraps as text grows. The list and archive also offer a status filter. **Reset filters** follows the last filter and can use the space to the right of the list. Sort by ID, last update or title. Older cases have no update timestamp until their next edit.

In **All cases**, look for **New case** to the right of the first row on wide screens or above the list on smaller screens. On the board, it stays in the filter bar.

The list groups each visible epic with its matching cases. The selected order applies at the top level and within each group. When the epic is archived or a filter hides it, its matching cases appear at the top level with the parent ID. The board and archive keep their flat layout.

The board, list and archive request card summaries. Each refresh sends the last view’s ETag. If the SQLite board generation is unchanged, the server skips the case scan and replies with an empty HTTP 304 response.

A case can stand alone or belong to one epic in the same project. Set Kind to Epic to group work. Choose unassigned cases directly on a new or existing epic, or select a saved epic on a case. Saving an epic applies its pending links and removals in the same transaction. A conflicting child edit cancels the entire save. Criteria and comment writing are for ordinary cases. Changing a case into an epic hides existing criteria and comments without deleting them. Open a linked case from its epic or follow the reverse link from a case. Archiving preserves existing links and does not archive the children. Archived epics cannot accept new children. Detach all children, including archived ones, before changing an epic into a case. Existing cards without a kind are ordinary cases.

Click the title or focus it and press Enter to rename it. Enter finishes the title edit and Escape cancels it. Use Save to commit changes to the card. On desktop the two columns scroll independently. The browser shows formatting as you write, with no separate preview or source mode. The CLI and browser share one Markdown string per field. Opening and closing an unchanged card preserves its source. Unsupported blocks, including frontmatter, HTML comments and paragraphs with footnotes, keep their original text behind a read-only label or rendered representation. A visually edited block may change its Markdown spacing.

Click the faint line at the end of a description, summary or comment to keep writing, or use **+** there to choose a new block. Hover over an existing block to show its controls beside the first line. Use **+** to insert a block, drag the grip to move it or click the grip to duplicate, move or delete it. A line in the theme’s accent color shows the insertion point while you drag a block or list item. Select text for formatting. Ideas and their points have the same block controls. Acceptance criteria use the editor’s task list and decisions use its bullet list. Both allow inline formatting. They have no block picker or slash commands. The comment editor offers the same block controls and slash commands as the description. Paste reads plain-text Markdown. Use Ctrl+Z or Cmd+Z to undo within the visual editor.

Slash commands are English in every locale. Type `/` and a command, then press Enter. Use `/text`, `/h1` through `/h3`, `/bullet`, `/number`, `/task`, `/quote`, `/code`, `/table` or `/divider`. Use `/case`, `/epic`, `/idea`, `/doc`, `/section` or `/shift` to choose a project reference. The alias `/ideas` also opens the idea picker. These links are local to the project. In Markdown from the CLI, use `[CASE-1](#case/CASE-1)`, `[Idea](#idea/1)`, `[Guide](#doc/docs%2Fguide.md)` or `[Letter](#shift/s-0000000000000001)`. Encode document paths and optional section names separately with a slash between them. Save edits before following one. A reference in prose leaves epic membership unchanged.

Choose **+** beside Source to add a link, issue number or quotation. Click a tag to edit it. The arrow beside a URL opens it in a new tab. Enter commits a tag to the draft. Shift+Enter inserts a line break. Repeat `--source` to set multiple tags from the CLI or pass `--source ""` to remove them all. The `source` field holds the first tag for compatibility. When there are several, `sources` holds the full list. An older multiline value remains a single tag.

Type in the faint last row of Acceptance criteria or Case decisions. As soon as you enter text, a new empty row appears below it. Empty rows are never saved. Check off criteria to update the board count on save. Decisions are plain list items. Click the text to edit it. Hover over a row or focus its controls to delete or drag it. Deleting marks a row in gray until Save. Select Restore item to undo just that removal. With the drag handle focused, use the up and down arrows to reorder. Enter moves to the empty row. Shift+Enter adds a paragraph within a decision. Ctrl+A (Cmd+A on macOS) selects the current item. Escape cancels the item edit.

Case and idea writes return a short JSON receipt with the ID and new revision. A deleted idea returns its ID and `deleted: true`. Request `--json` for the full saved item. The receipt gives you the revision for the next edit. On conflict, read the current state again before retrying.

Use `sft case item ID criteria` or `sft case item ID decision` to read one numbered list and its revision. Numbers start at 1. Blank checklist lines do not count. A nested decision belongs to its parent. Pass the number and new text to replace an item, `new` to append or `--delete` to remove it. Editing criterion text preserves its check state. Use `--check` or `--uncheck` to change that state.

```sh
sft case item CASE-1 criteria
sft case item CASE-1 criteria 1 --check --revision 1
sft case item CASE-1 decision new "Keep the backup" --revision 2
sft case item CASE-1 decision 1 "Keep two backups" --revision 3
sft case item CASE-1 decision 1 --delete --revision 4
```

For a complete list replacement, use `sft case edit` with `--criteria` or `--decision`. Enter one criterion per line, using `- [x]` for completed items and `- [ ]` for open ones. Use a Markdown list for separate decisions and indent continuation lines. The editor keeps an older free-form decision together as one item. Saving unrelated fields preserves the original text.

Pass `--from notes.md` on `sft case create` or `edit` to read the description, or on `comment` and `edit-comment` in place of inline comment text. Use `--summary-from result.md` on create or edit for the outcome. Use UTF-8 input. Each flag accepts one file. Use `-` for stdin once per command. Retry a rejected command with the same file after correcting the error. For a revision conflict, first reread the full card and reconsider the edit.

Comments save separately. Click a comment to edit it in place. The check mark in the comment header saves the edit and the cross cancels it. Post with the button or Ctrl+Enter (Cmd+Enter on macOS). A reply quotes the original text. Editing or deleting a comment checks the card revision. Send or cancel an unfinished comment before saving the card. Closing the card asks before discarding unsaved work.

A helper can [read cases and epics](records.md#board-and-project-tasks) directly with `shift_read`. This requires neither the CLI nor the web server. Only the main agent maintains cards. The CLI also refuses case writes for an explicit `SHIFT_PROFILE=sub`, a worker with `HC_PARENT` or a terminal identified as a worker by Herdr. A standalone CLI or browser cannot infer every client thread's role. Host permissions still control access to the shell and workspace.

The optional database lives under `.shift/cases/`. IDs are local to each project. Hold is the first column by default. Archiving and restoring preserve the ID and comments. The final summary is a separate Markdown field. Keep lasting decisions and results on the card. A `/shift` link only works while the snapshot is retained. The browser and CLI ignore the former shift ID field on older cards. The next edit removes it without changing Markdown links. In a retained letter, select a project-local case ID to open the current card, including an archived one. Rotating a shift does not remove the card.

```sh
sft case create "Verify the migration" --source "User request" --criteria "Recover the waiting letter"
sft case show CASE-1 --json
sft case comment CASE-1 "The cold-start check passed"
sft case edit CASE-1 --revision 2 --status Done --summary "The waiting letter was recovered."
sft case archive CASE-1 --revision 3
sft case list --archive
```

Use the IDs returned by the create commands. This example assumes the epic receives `CASE-4` and the child receives `CASE-5` at revision 1.

```sh
sft case create "Prepare release" --kind epic
sft case create "Check the archive" --parent CASE-4
sft case edit CASE-5 --revision 1 --parent ""
```

To quote a comment, use `sft case comment ID "Reply" --reply NUMBER --revision N`. The CLI quotes the same Markdown as the browser. A changed revision cancels the reply. Ordinary comments append without a revision. Supplying only one of the two quote flags posts nothing. Check the current card and the intended comment before retrying a quote.

An epic accepts repeated `--link ID` arguments on create or edit and `--unlink ID` on edit. Use `ID:REV` in place of a child ID to reject a concurrent child edit, for example `--link CASE-5:2`. Read its `children` with `sft case show ID --json`. To revise a comment, read the current revision and count comments from one. Use `sft case edit-comment ID NUMBER TEXT --revision N` or `sft case delete-comment ID NUMBER --revision N`.

Use `sft case --help` for the case commands and `sft case edit --help` for editable fields, statuses and an example. A visible board, archive, session context list or activity log refreshes when you return to the browser tab and every 15 seconds while you watch. An open case editor keeps its draft. Read the revision before editing fields. A conflict keeps the other writer's changes and leaves the editor open. Read the latest version and reconcile the edit. Independent comments append transactionally. The agent works on the same cases through `sft`. A shift can proceed without opening the board.

## Edit documentation and user decisions

In Shadow Docs, the web map and `sft map` show a tree. Follow the parent headings to distinguish sections with the same name. Use `sft map --json` for the map text with full heading paths. Links keep those paths even when the web shows just the last heading. [Short addresses](records.md#short-addresses) appear in the agent context and its preview.

Use `sft map --startup main` or `sft map --startup worker` to preview the startup map with the current settings, visible records and size limits. Compare the token count with the map row in `shift_sizes`. It includes the record wrapper. JSON includes the role, map text, token count and whether the count is estimated. The preview does not confirm what a client delivered or advance a chat's map cursor. Use `sft map` for the complete map.

Editable documents and user decisions open directly in the visual editor. Cancel and Save stay on the right above the text as you scroll. A document's toolbar also shows Back and the current file or section. On narrow screens the navigation moves to its own line.

Selecting text and following links leave the record unchanged. Opening a section from the map keeps that section in view while editing. Save checks the full revision and preserves the surrounding text. The editor and agent share [document revisions](records.md#layout). If saving conflicts, reopen the full item and reconcile the draft with the latest text. A lock marks read-only blocks. Frontmatter stays at the top when you move other blocks. Use the project file or record tools for frontmatter, map hints and other protected blocks. When Shift generates the table of contents, edit the document headings to update its entries on save. Select Save or press Ctrl+Enter (Cmd+Enter on macOS) to write changes. Cancel asks before dropping unsaved edits.

**Always in context** lists project files loaded in full for main. Open Markdown, MDX or TXT here to edit the file with a revision check. Other text files open for reading. These files stay outside the documentation budget and the worker preview.

Save writes the existing mapped document, or the working user or knowledge record in the project's configured store. Linked paths are unavailable for editing. The map reflects the latest saved text. Heading edits leave authored contents lists unchanged.

[Shadow Docs](records.md#shadow-docs) leaves the project's formatting conventions intact. Open a heading path or a verified virtual section in the map to edit its current lines. For MDX and TXT, edit the source directly in the text field. JSX and plain text bypass visual Markdown formatting.

Choose **Annotations** beside the file or section name to show or hide its private notes. The canvas keeps the same centered reading column and line breaks. Notes use the free space on the right. If the margin is too narrow, they open in a sheet from the bottom. On small screens the button stays in the action row. You can also tap a margin icon to open a note. Open the whole file for its description and any notes that lost their target. A section view only includes notes within its lines.

Nested notes sit under their parent with a vertical guide. The parent’s own note introduces the group. If it has no note or falls outside the open excerpt, its heading appears above the first child. After a standalone passage interrupts a group, the heading appears again when the group resumes. Hover over a nested note to see its parent path.

The side panel shows a short preview until you select a note. The bottom sheet shows each note in full so you can read it before tapping it. Selecting a note takes you to its heading or passage. The editor highlights the Markdown blocks that contain it. Use the line numbers for the exact range in the original file. In MDX and TXT the editor selects the source text. A pin marks a passage quoted in the agent context. These controls stay outside the saved text.

In Markdown, choose a margin icon to bring the full note alongside the passage. On a phone the passage scrolls above the notes. Tab enters the note list and the margin icons once each. Use the up and down arrows to browse, Home or End to reach either end and Enter to select. Press Escape in the notes to close them and return to the margin icon or **Annotations** button.

While editing, you can read the saved notes. Navigation pauses until you save or discard the draft. Check the warnings after saving. A dashed line in the Markdown margin marks a possible location to [review a changed hint](records.md#review-a-changed-hint). You can compare the suggested lines with the text. Shift keeps navigation to that passage disabled until you verify it.

**Decisions → Built-in** shows a read-only excerpt from the [startup instructions](#read-the-context). These rules are separate from [decisions](records.md#decisions-glossary-and-map) and its token totals. Select the main agent's support level or a worker's access to see the exact rules for that profile. This changes only the preview. Use **Source text** for Markdown.

**Permanent** and **Temporary** edit the same user record. A group can have rules on both pages. Editing or deleting a group on one page leaves the other page's rules in place. Open the appropriate page and use `/h2` for a group and `/bullet` for a rule. A plain paragraph also becomes a rule on save. On Temporary, click the question under each rule or press Shift+Enter, then describe the event that ends it. The workspace writes the duration line automatically. A legacy free-form record remains readable under Permanent. Convert it with the record tools before using the two editors.

Drag the handle beside a group heading or use its move commands to reorder the whole group. Groups containing both permanent and temporary rules share one position in `decisions`, so moving them changes their order on both pages. Each group keeps its rules, recipient and conditions even when titles repeat. Angle-bracket placeholders such as `<path>` in headings and rules remain literal text. Rules without a heading stay above the named groups. Hover over a rule to add a rule or group directly below it. Drag the handle to move that rule, or click it to duplicate or remove the rule. To rename a group, erase the title and type its replacement. Backspace at the start and Delete at the end of a group title or list item preserve the block. Save returns focus to the first empty heading or list item. Fill it in or use the handle menu to remove the block. Moving a permanent rule to another group gives it the destination recipient. A temporary rule keeps its end condition.

New permanent groups have one recipient. Click the label beside the heading to choose `main`, `all` or `worker`, then save. The choice covers existing and future rules in that group. New groups and older groups without a recipient start at `all`. Rules before the first heading form one group. Temporary rules apply to both roles. See [delivery limits](records.md#decisions-glossary-and-map).

Older groups with several permanent recipients display `mixed` and show the recipient beside each rule. Editing a rule or saving another group preserves these assignments. To add a new permanent rule to a mixed group, first choose a recipient for the whole group or create a separate group. The CLI also requires an explicit group change before appending to a mixed group.

Both pages show the last saved decision token totals for main and worker. The number beside a heading covers the entire saved group, including rules on the other page. When both roles receive different amounts, the two numbers follow the same main / worker order. Hover for both totals. The counts refresh after saving. The [review thresholds](records.md#decisions-glossary-and-map) are advisory.

Use `sft decisions` for the original Markdown. Add a category to read just that page. To append a rule, supply its text and group. Permanent rules inherit the group recipient. To change it for an existing group, omit the rule text and supply `--group` and `--recipient`. Temporary rules require an end condition. A write returns the page, group and saved revision. Add `--json` to receive the updated page instead.

```sh
sft decisions permanent
sft decisions permanent "Keep examples beside each rule" --group Documentation
sft decisions permanent --group Documentation --recipient main
sft decisions temporary "Keep the old link" --group Documentation --until "All references use the new path"
```

The browser validates [user decisions](records.md#decisions-glossary-and-map) and local knowledge on save. If a record changed elsewhere, the draft stays open. Copy your changes and reopen the editor to merge them with the new version. A save request may contain up to 1 MiB of JSON.

## Read the context

Open **Shift → Instructions** to preview the built-in text for the current project settings. **At startup** shows the main agent’s instructions at the selected [support level](../README.md#support-levels) or a worker’s instructions with read access, shared edits or no tools. **On request** opens with `shift_guide()`, the same main instructions without the startup wrapper. Look there for the record formats. The four topics cover document controls, advanced edits, recovery and saved history, and project upgrades. Use **Source text** to see the original text, including any message wrapper.

The selectors change only the preview. For the block prepared for a particular session, open **Session context**. For the start after a particular shift, open **Shifts**.

The **Shift** group also lists readable project records. Links to the working letter or user decisions are excluded. `map` opens the interactive map, `glossary` defines project terms and `board` holds the agent’s goals and current focus. The working letter stays with the agent. These views are read-only. **Decisions** remains the place to read and edit user rules. **Documentation** lists mapped documents.

**Runbooks**, **Experience** and **Mechanisms** open independently in the sidebar. Each section has its own icon and record count. Within a group, look for the short name, such as `adapter` under **Mechanisms**. Links, search and entries with matching names use the full name, such as `mechanism:adapter` or `experience:testing`. Empty sections stay hidden. Open **Runbooks** for procedures or **Experience** for lessons, traps and observations. From either side, follow a link, add a connection or remove it without editing the text.

**Mechanisms** contain standalone explanations of code in every documentation mode. Open one to compare its selected files with the last verification. The status shows changed or unavailable paths and any recorded Git context. Saving an edit leaves the explanation unverified until the agent [checks it again](records.md#knowledge-and-where-it-goes). Mechanisms have no links panel. Agents can open the [source map](records.md#check-knowledge-against-project-sources) for the full set of places, including routes with no verification role.

**Code map** lists [selected starting points](records.md#check-knowledge-against-project-sources). A navigation-only entry shows the route without a verified excerpt. Check a broken route separately from changes to the evidence. Search by file, symbol, topic or note. A lost line route shows the former selection, marked as historical. Open a point to read the selected source beside its explanation, then choose **Open record** to visit the full record. The record also lists its own starting points below the text. Closing a preview there returns you to the same place. On a phone the explanation appears above the code. Scroll the code horizontally to read long lines.

The preview checks the binding again when you open it. A verified move shows the current lines. If the explanation or any dependency needs review, Shift withholds the excerpt and line numbers. Source text stays in the working tree.

For runbook and experience links, the first name supplies a topic. The target is where its hint appears in the map. Use exact, unique `##` headings. Shadow Docs saves the full heading path, such as `Auth → Users`. Adding that path again for an existing, unambiguous short link preserves the link ID. Omit the last argument to suggest the topic for the whole target. From a runbook you can connect an experience topic to a step or connect a procedure to documentation. Each link is visible from both ends in the workspace.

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

Use `sft records --knowledge` to list just the available knowledge names. Add `--json` for an array of names.

Run `sft records` to list the top-level records and `sft records board` to read one as Markdown. Use `sft glossary` or `sft map` for direct access. Use `sft document runbook:releases "Prepare the release"` to open a knowledge topic. Find knowledge names under Knowledge in the startup map or `sft map`. The latter prints the full map, including individual assets. Compare the `map` row in `shift_sizes(role="main", details=true)` or use `role="worker"` to estimate startup cost. The Documents figure excludes asset listings. Describe a common asset folder when its contents serve one purpose. Exclude unwanted caches explicitly, e.g. add `"docs/cache/"` to `docs.exclude`. Use the same knowledge name in `sft document`, `sft link`, `sft links`, `sft sources` and `sft annotations`. Their current map, link and source results use these names in text and JSON. Saved snapshots, internal link targets and recorded paths keep their original identities. Use [annotation queries](records.md#shared-annotations) to find related marks by path or review state. The browser shows logical names for internal records, which live in SQLite. Project documents keep their paths. For the version prepared at a particular time, open a shift or session context.

Ideas, shifts, session context, the activity log, project records, documents and decisions share a reading column. It stays centered in the window when there is room for the sidebar and adapts to the available space on narrower screens.

The browser renders tables, lists and code, skips embedded HTML and shows image descriptions without fetching images. Glossary fields appear on separate lines with bold labels in SHIFT, session context, the activity log and saved shifts. Numbered glossary reads keep the original Markdown, line numbers and blank lines when copied. Long inline commands can wrap at punctuation without adding characters. New snapshots keep the glossary path from the time of capture. Older snapshots use the default path and the current glossary setting. This formatting leaves the Markdown sent to the agent unchanged. The generated map and historical snapshots are read-only. Use the CLI for exact Markdown, including frontmatter and map hints. Relative Markdown links in a project document use the same mapped-file reader as the CLI. The working map includes section hints and pinned advice. Open a path or use `sft document PATH HEADING` to read the mapped source.

**Shifts** lists the newest saved shifts first, with their descriptions, stable IDs, times and token counts when available. Open one to see what Shift prepared for the start of that stretch. The session block holds the instructions and files supplied by the adapter. A link to a knowledge file in the map costs only the text of the link. The continuation shows the board, earlier history and letter as assembled for this shift. Records can change while a letter waits. The adapter's receipt covers only the letter.

The view identifies missing parts. An older shift, an unregistered project or an expired observation may have no startup snapshot. Shift leaves that gap visible. Later reads appear in **Activity log**. For the full [archive at acceptance](records.md#saved-shifts), use `sft history ID`.

For an abandoned pending or unsettled shift, open the snapshot and select **Delete snapshot**. This is also available for an unconfirmed continuation or an unknown delivery mode. First stop the original session and check the letter with `sft history ID`. Confirming permanently removes that snapshot and its pending delivery. A changed status requires reopening the snapshot. Current records and other shifts stay intact. [Explicit waits](records.md#saved-shifts) expire automatically.

**Context size** estimates the text Shift supplies, excluding the host’s own instructions, tools and conversation. Switch between main and worker. Expand the map for each file’s contribution and `decisions` for the selected role’s groups. Group counts are approximate because the tokenizer measures the whole delivered file separately. Full documents and local knowledge available on request and archived letter sizes are listed separately outside the total. Use the arrow beside a file to open it. The map and user decisions open with the selected role’s filters. Expand previous shifts to see the cost of each included description or letter. The working letter stays private. The workspace estimates it from the last completed shift when available.

In the Shadow Docs map preview, select a numbered file or a heading with a short code. The code opens the exact section even when several folders have the same file name or several sections have the same title. A dot in place of a document code means the section has no address. Open the file instead. The worker preview is read-only. Use **Back** to return to the size report.

The view opens while Shift calculates the report. You can leave and come back during the calculation. On return, Shift reuses a calculation in progress or shows the previous report while updating it. If you save changes in the same tab, Shift discards pending results and starts a fresh calculation when you return. The browser keeps separate reports for main and worker in memory until you leave the project. If the calculation fails, select **Try again**.

The size view pairs character and token counts. For [Shadow Docs](records.md#startup-map-budget), compare the next startup map to the full Documents section outside the total. The startup figure includes the actual cost of any overflow notice. The project budget and fixed path reserve have separate counters. Select a group to see all visible files, folded files, paths outside the budget, files with current descriptions or section hints, pending reviews or files with no description or navigable sections. Filter by missing description, exceeded limits or a contents list that needs attention. Each row shows the line count and current description length. See [document checks](records.md#check-documents-and-contents-lists) for settings and the audit command. Open a path to inspect the source. File and outline costs are separate. These are estimates for the next delivery. See **Session context** for a previous delivery.

The main agent can call `shift_sizes` at any time. Set `role="worker"` for the worker view with read tools and `details=true` for the file tree. This estimate uses the read-only instructions. The instruction preview also shows workers with shared edits and workers without tools. The main estimate can use that agent’s working letter. Both reports count rendered text locally with o200k_base and label the fallback estimate of four characters per token. A host’s own tokenizer and the next letter may give different totals.

After registration, **Session context** shows the Shift blocks a host prepared for identified sessions and their main or worker role. Open a snapshot to read the instructions and each prepared file in separate panels. Internal record labels use logical names. Saved paths and captured text stay intact. A worker snapshot shows its short instructions and the available map, user decisions and glossary. Older worker snapshots show only the map that was prepared at the time.

**Activity log** lists successful `shift_read` calls separately. Each entry records the resolved record or document path, optional section and exact text the tool returned for the identified session. Opening a document in the user view does not count as an agent read. An explicit letter receipt identifies the session whose adapter acknowledged delivery. Reading a copy in another chat or acknowledging an expiry notice does not create this receipt. Entries without a receipt have unknown delivery status. A snapshot alone does not record a model's reading or reasoning.

Registered projects retain up to eight prepared blocks, eight shift starts and eight successful reads per session, host and role, with a shared project limit of 100 entries or 32 MiB. Repeated reads have distinct entries and count in full toward the limits. Identical results share one stored copy until the last entry using it expires. Identical consecutive prepared blocks and individual entries larger than 4 MiB are skipped. Update the CLI and restart the local workspace server alongside the plugin so both can open shared results. Use `sft contexts --json` to list recent observations and `sft contexts ID` to inspect the saved text.

## Check tool usage

Run `sft usage` for local totals or `sft usage --project . --json` for the current project. **Calls** counts dispatches, including operations that later fail. **Items** counts requested targets. Reading three documents in one call adds one call and three items. A single request without a batch adds one of each. Counts measure demand, not successful edits or tokens saved.

Shift groups registered tools and CLI commands by name and splits `shift_record` and `shift_history` by action. Help and global commands appear in local totals. Reading the report does not count itself. Calls rejected before dispatch and internal server startup are excluded.

Counters start with the first measured call. They live in `usage.db` in the local workspace state directory, outside project history and private backups. Each project is keyed by a hash of its resolved root path. Moving it starts a separate count. Shift stores no arguments, documents, sessions or responses in these counters. If the store is unavailable, work continues without the measurement.
