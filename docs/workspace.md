# Local workspace

- Open a project
- Configure the workspace
- Capture an idea
- Work on a case
- Edit documentation and user decisions
- Read the context
- Check tool usage

Agents maintain project knowledge while they work, even with the workspace closed. Open it when you want to see [annotations beside a passage](workspace-editing.md#read-annotations-beside-the-text), browse [procedures, experience and explanations](workspace-context.md#records-and-knowledge) or check what an agent received. Editing tools and the case board are optional.

## Open a project

Install [the CLI and Shift Web](install.md#workspace-cli) together to expose `sft web`. Run `sft web` from a project using Shift or pass `--project PATH`. Outside a project the command opens the workspace at its root address. The catalog records the project UUID in `.shift/workspace-id`. After moving a project, run the command in its new location to reconnect the same ID. Use `--no-open` when a graphical browser is unavailable. Run `sft projects --json` for registered locations.

The first visit to a project opens the **Home** canvas. Documents, shifts and annotations start in view on a wide screen. Scroll sideways or use the arrows to bring cases, ideas and decisions into view. Each arrow stops when the outermost list on its side is fully visible. Vertical scrolling moves the lists together. Search the canvas by path, number, title or description.

For long lists, the workspace renders the rows near the screen and keeps the selected or focused row reachable. Use the canvas search to find items anywhere in the list. The browser's Find command can only search rows currently in the page.

Select **Cases** to open the [board](cases.md#board-and-list-views). Select a case in the overview or on the board to open its editor. Search filters both views. The other headings open the first matching item with its list on the right. Select a row to start there. On a phone, use **Show list** to switch items. Scroll horizontally between sections or use the left and right arrow keys on the tabs. Select the active tab again, choose **Overview** or press Escape to return to the canvas.

On Home and in full views, the two buttons next to project settings open [Context size](workspace-context.md#context-size) and the [Activity log](workspace-context.md#session-context-and-activity). Switch reports in the header. Choose **Back to canvas** to return to the last section and search on Home.

**Shifts** lists saved descriptions with local times, newest first. The reader shows the archived letter. Open [the full shift](workspace-context.md#read-saved-shifts) to check what the client prepared and whether it confirmed delivery. Use **Open full view** for existing tools such as editing and source checks.

Select a shift to see [the main chat’s work on annotations and file descriptions](workspace-context.md#read-saved-shifts) during that context window. Select **Skills** in the **Annotations** heading to find [notes on installed global skills](knowledge.md#supplement-an-installed-skill). On a narrow canvas the book button toggles this filter. The expanded list always offers both **All** and **Skills**.

In the overview, click a row or heading to open it, or drag it to move the canvas. You can start dragging right away. A few pixels of movement distinguish a drag from a click. Holding still until the cursor changes to a closed hand also grabs the canvas. Releasing the button leaves the canvas where you put it, even between columns. On a touchscreen, swipe to move around.

Dragging the background works from the first pixel. On large screens, select the hand tool at the bottom of the overview to get the same behavior over a list. Switch back to the pointer to select a row. Use the percentage to restore the original scale or the target to return to the initial columns. Press Tab to reach the toolbar and use the arrow keys to move between its controls.

Use the arrow beside a heading in the overview to open its full view. The colored underline marks the current view. When the related views do not fit, scroll the row sideways or use its arrows to bring another label into focus. Select the label to open that view. **Back to canvas** returns to the overview.

| Heading | Full view and related actions |
|---|---|
| Cases | [Board, All cases and Archive](cases.md#board-and-list-views) |
| Documents | [Project map, glossary and current goals](workspace-context.md#records-and-knowledge) |
| Shifts | [Saved shifts](workspace-context.md#read-saved-shifts), session context and memory versions |
| Annotations | [Code map](workspace-context.md#annotations-and-the-code-map) |
| Ideas | Edit groups and points |
| Decisions | [Permanent, temporary and built-in rules](workspace-editing.md#manage-decision-groups) and instructions |

Select the project name in the header to switch projects. Check the path if two names match. The current view stays available while the next project loads. Save or discard edits before switching. Each browser tab remembers the last full view or report you opened in each project.

The workspace root defaults to `http://127.0.0.1:42583/`. It opens the last project used at this address in this browser, or the first registered project if the previous one is missing. If the catalog is empty, run `sft web` in a started project. A project URL with `?project=...` always selects that ID. If the ID is unknown, use the project selector to choose another project. Bookmark either address and reopen it while the server is running. The terminal prints the same URL it opens in the browser. With `--json`, use the `url` field.

The server runs as a detached process bound to IPv4 loopback. Local clients can read registered projects and edit cases without signing in. The first client starts the server and further clients reuse it. With `sft web --json`, `startedPid` identifies the process launched by this call. Reusing a running server omits that field. The catalog lives in the user's private state directory. `SHIFT_WORKSPACE_HOME` selects a separate catalog with its own port. Set `SHIFT_WEB_PORT` to override the port. `sft web enable` opts the current project into startup with a main session on hosts that support it. You can always run `sft web disable`, even after removing Shift Web.

The CLI looks for Shift Web only on demand. An absolute `SHIFT_WEB_ROOT` selects a specific package. Otherwise a source checkout uses its own server. An installed copy checks a sibling package in the same npm scope and global npm prefixes on PATH. The manifest and the running server must both support web API 1. Stop an incompatible workspace before starting a new one. A missing workspace cannot block a shift.

A visible tab keeps the server running, even while you edit a draft. It checks the connection every four minutes unless other requests keep the server active. Hidden tabs pause both health checks and live updates. The server exits ten minutes after the last request finishes.

When you return, the tab checks the connection. If it cannot reach Shift, leave the tab open, run `sft web --no-open` in the same environment and select **Check again**. The board refreshes in place. An open editor keeps its draft instead of reloading it. Shift never resends a save automatically. If a save lost its reply, check the result in another tab before trying again.

The first archive request starts one helper process for all tabs and projects on that server. It keeps the tokenizer ready and reopens each project’s databases for each operation. It exits with the server. After a crash or unusually high memory use, the next request starts a replacement.

A worker can use the documentation while the workspace is closed.

Open **Memory versions** to check [private backups](upgrade.md#private-memory-versions), inspect queued work and see the most recent local commit and push. Select a commit to read its changes as plain text. Reopen the page to refresh it after a sync. Configuration and recovery are available through `sft backup`.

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

- Select RU or EN in the upper-right corner of the header to change the interface language. The switch updates labels in place and keeps your current filters and document view. The browser remembers the language separately for each project.
- Choose a light or dark theme in the header. Your choice applies to all projects in the same browser at this workspace address. The browser applies it before the page appears on reload. After an upgrade, the first project you open with a saved theme supplies the shared choice. Until you choose a theme, each view uses its configured default. Neither switch edits the settings files.
- `cases.language` tells an agent reading `sft settings --json` which language to write in. It does not translate existing content or enforce the language of text entered by a user.
- Include every status once when reordering columns. The IDs above correspond to the stored and CLI values `Hold`, `To Do`, `In Progress` and `Done`. Existing cards retain their status. An explicit new case status takes precedence over `default_status`.

Open Project settings next to the theme control to set the prefix for future cards. Run `sft case prefix` to see it and `sft case prefix SHIFT` to change it. Use `--previous CASE` when setting a prefix to check the expected old value. This project-local value lives with the sequence in the case database. Use 1–12 ASCII letters and digits, starting with a letter. Shift uppercases the prefix. The default is `CASE`. Changing it after `CASE-4` gives the next card `SHIFT-5`. Existing IDs, links and the numeric sort order stay intact.

## Capture an idea

[Collect a list of ideas](cases.md#capture-an-idea) before deciding what to track.

## Work on a case

[Manage cases and epics](cases.md#work-on-a-case) in the browser or the CLI.

## Edit documentation and user decisions

[Review annotations, save edits and manage decision groups](workspace-editing.md#edit-documentation-and-user-decisions).

## Read the context

[Inspect instructions, knowledge, code, session history and context size](workspace-context.md#read-the-context).

## Check tool usage

Run `sft usage` for local totals or `sft usage --project . --json` for the current project. **Calls** counts dispatches, including operations that later fail. **Items** counts requested targets. Reading three documents in one call adds one call and three items. A single request without a batch adds one of each. Counts measure demand, not successful edits or tokens saved.

Shift groups registered tools and CLI commands by name and splits `shift_record` and `shift_history` by action. Help and global commands appear in local totals. Reading the report does not count itself. Calls rejected before dispatch and internal server startup are excluded.

Counters start with the first measured call. They live in `usage.db` in the local workspace state directory, outside project history and private backups. Each project is keyed by a hash of its resolved root path. Moving it starts a separate count. Shift stores no arguments, documents, sessions or responses in these counters. If the store is unavailable, work continues without the measurement.
