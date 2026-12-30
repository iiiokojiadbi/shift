# Ideas, cases and epics

- Capture an idea
- Work on a case
  - Board and list views
  - Fields and comments
  - Editing lists at a revision
  - Case IDs and CLI examples

[Open the workspace](workspace.md#open-a-project) to use the board. The CLI works with the same records.

## Capture an idea

On the [Home canvas](workspace.md#open-a-project), use the arrow beside **Ideas** to open the editor. The page contains headings and bullet lists. Each existing idea keeps its ID, title and points. Groups appear in creation order. Type in **New group** at the bottom and press Enter to begin the list, or save just the heading. Enter after a plain point inserts the next point. Enter on an empty point takes you to the next group heading. Click **New point** under a group to add to it. Click any text to edit it in place. The visual editor supports Markdown formatting and slash commands. Search matches the group title and its points. On wide screens, the search field sits to the right of the first group. On narrower screens, it sits above the groups. Search and draft actions stay in view as you scroll.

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

The main agent can use `shift_tasks` directly. Pass the same arguments as the terminal command after `sft`, one array item per argument. Text containing spaces or newlines stays in one item. The tool returns structured results with the saved revision. For example, in a project where the new case is CASE-1 at revision 1, the agent can use these calls.

```text
shift_tasks(args=["settings"])
shift_tasks(args=["case","create","Check the archive"])
shift_tasks(args=["case","show","CASE-1"])
shift_tasks(args=["case","edit","CASE-1","--revision","1","--status","In Progress"])
shift_tasks(args=["case","item","CASE-1","criteria","new","Read the saved letter","--revision","2"])
shift_tasks(args=["idea","create","Release","--point","Test install"])
```

Use the actual ID and revision. On a conflict reread the whole card before deciding which changes still apply. To see available flags use `shift_tasks(args=["case","edit","--help"])`. The tool accepts inline case and idea commands only, plus `settings` for the case language and default status. File and stdin inputs, bulk `idea save` and `--project` are terminal features. The verified session selects the archive. Helpers use `shift_read(case="CASE-1")` for read-only access.

Run `sft` without arguments for a command map, `sft case` or `sft idea` for a group, and `sft case edit --help` for individual flags. For agent work, use the following entry points.

| Browser | Agent |
|---|---|
| Board, All cases and Archive | `sft case list`, `--archive`, `--open`, `--status "In Progress"`, `--criteria any\|todo\|none`, `--order number\|recent\|title` |
| Case or epic, linked cases, sources, checklist, decisions and result | `sft case show ID --json`, then `sft case edit ID --revision N` with the changed fields |
| Comments | `sft case comment`, `edit-comment`, `delete-comment` |
| Ideas | [`sft idea`](#capture-an-idea) |
| Documentation map and sections | `shift_read`, `doc_outline`, `docs_mentioning`. Edit [mapped files](workspace-editing.md#edit-and-save-a-document) at their project paths. |
| Decisions and internal knowledge | `shift_read(name)` to read and `shift_record` to edit [internal records](records.md#layout). Edit configured file sources directly. |
| Saved shifts | `shift_history` |
| Session context and Activity log | `sft contexts --kind prepared` and `sft contexts --kind read`. Open either with `sft contexts ID`. |

### Board and list views

On [Home](workspace.md#open-a-project), select the **Cases** heading or tab to see the board. The canvas search matches case titles, IDs and translated status names. Clear the search to see all cases that pass the board filters. Use the arrow beside **Cases** in the overview to open the full board. Choose **All cases** or **Archive** above the filters.

Drag a case to another column. The destination changes color as you drag over it. The card shows **Moving…** while the server handles the request. Once confirmed, the card changes columns and both counts update together. To move a case with the keyboard, focus the card, press Enter, choose **Status** and save. You can use the same selector on a phone.

Each column scrolls independently, keeping its status and count visible. Case cards show how many acceptance criteria are complete. An epic with linked cases shows a count and a progress bar. Each linked case marked **Done** counts once, including archived cases. Filters do not change that total. On phones the columns stack vertically. The board, list and archive share a filter bar that wraps as text grows. The list and archive also offer a status filter. **Reset filters** follows the last filter and can use the space to the right of the list. Sort by ID, last update or title. Older cases have no update timestamp until their next edit.

In **All cases**, look for **New case** to the right of the first row on wide screens or above the list on smaller screens. On the board, it stays in the filter bar.

The list groups each visible epic with its matching cases. The selected order applies at the top level and within each group. When the epic is archived or a filter hides it, its matching cases appear at the top level with the parent ID. The board and archive keep their flat layout.

The board, list and archive request card summaries. Each refresh sends the last view’s ETag. If the SQLite board generation is unchanged, the server skips the case scan and replies with an empty HTTP 304 response.

### Fields and comments

When a Global coordinator needs a decision from the owner, put the question in an open case's checklist. Start the item with `@owner`, for example `- [ ] @owner Which route should open first?`. Check it off after recording the decision. The [project report](stdio.md#read-a-project-as-a-coordinator) lists these questions across open cases. Moving a card to **Hold** alone does not request a decision.

From Home, select a case in the overview or a card on the board. Edit the text on the left and use the properties on the right to change the status, epic or sources. On a phone, switch between **Content** and **Properties** in the same draft. Save or use the back arrow to return. If you have unsaved changes, Shift asks before discarding them.

A case can stand alone or belong to one epic in the same project. Set Kind to Epic to group work. Choose unassigned cases directly on a new or existing epic, or select a saved epic on a case. Saving an epic applies its pending links and removals in the same transaction. A conflicting child edit cancels the entire save. Criteria and comment writing are for ordinary cases. Changing a case into an epic hides existing criteria and comments without deleting them. Open a linked case from its epic or follow the reverse link from a case. Archiving preserves existing links and does not archive the children. Archived epics cannot accept new children. Detach all children, including archived ones, before changing an epic into a case. Existing cards without a kind are ordinary cases.

Click the title or focus it and press Enter to rename it. Enter finishes the title edit and Escape cancels it. Use Save to commit changes to the card. On desktop the two columns scroll independently. The browser shows formatting as you write, with no separate preview or source mode. The CLI and browser share one Markdown string per field. Opening and closing an unchanged card preserves its source. Unsupported blocks, including frontmatter, HTML comments and paragraphs with footnotes, keep their original text behind a read-only label or rendered representation. A visually edited block may change its Markdown spacing.

Click the faint line at the end of a description, summary or comment to keep writing, or use **+** there to choose a new block. Hover over an existing block to show its controls beside the first line. Use **+** to insert a block, drag the grip to move it or click the grip to duplicate, move or delete it. A line in the theme’s accent color shows the insertion point while you drag a block or list item. Select text for formatting. Ideas and their points have the same block controls. Acceptance criteria use the editor’s task list and decisions use its bullet list. Both allow inline formatting. They have no block picker or slash commands. The comment editor offers the same block controls and slash commands as the description. Paste reads plain-text Markdown. Use Ctrl+Z or Cmd+Z to undo within the visual editor.

Slash commands are English in every locale. Type `/` and a command, then press Enter. Use `/text`, `/h1` through `/h3`, `/bullet`, `/number`, `/task`, `/quote`, `/code`, `/table` or `/divider`. Use `/case`, `/epic`, `/idea`, `/doc`, `/section` or `/shift` to choose a project reference. The alias `/ideas` also opens the idea picker. These links are local to the project. In Markdown from the CLI, use `[CASE-1](#case/CASE-1)`, `[Idea](#idea/1)`, `[Guide](#doc/docs%2Fguide.md)` or `[Letter](#shift/s-0000000000000001)`. Encode document paths and optional section names separately with a slash between them. Save edits before following one. A reference in prose leaves epic membership unchanged.

Choose **+** beside Source to add a link, issue number or quotation. Click a tag to edit it. The arrow beside a URL opens it in a new tab. Enter commits a tag to the draft. Shift+Enter inserts a line break. Repeat `--source` to set multiple tags from the CLI or pass `--source ""` to remove them all. The `source` field holds the first tag for compatibility. When there are several, `sources` holds the full list. An older multiline value remains a single tag.

Type in the faint last row of Acceptance criteria or Case decisions. As soon as you enter text, a new empty row appears below it. Empty rows are never saved. Check off criteria to update the board count on save. Decisions are plain list items. Click the text to edit it. Hover over a row or focus its controls to delete or drag it. Deleting marks a row in gray until Save. Select Restore item to undo just that removal. With the drag handle focused, use the up and down arrows to reorder. Enter moves to the empty row. Shift+Enter adds a paragraph within a decision. Ctrl+A (Cmd+A on macOS) selects the current item. Escape cancels the item edit.

### Editing lists at a revision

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

### Case IDs and CLI examples

A helper can [read cases and epics](project-memory.md#board-and-project-tasks) directly with `shift_read`. This requires neither the CLI nor the web server. Only the main agent maintains cards. The CLI also refuses case writes for an explicit `SHIFT_PROFILE=sub`, a worker with `HC_PARENT` or a terminal identified as a worker by Herdr. A standalone CLI or browser cannot infer every client thread's role. Host permissions still control access to the shell and workspace.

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
