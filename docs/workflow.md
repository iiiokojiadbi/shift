# Working with Shift

- Start in a project
  - Client profiles
  - Named OMP workers
  - Named terminal workers
  - Optional Herdr integration
- Use Shadow Docs
- What carries forward
- Cases and ideas
  - Using the Shift board

## Start in a project

Open the project and ask the agent to **start Shift**. Until then Shift writes nothing there, adds nothing to the prompt and sends no reminders. The [first start](records.md#starting-a-project) creates the settings, an empty board and a shared decision about language.

Give the agent a task as usual. It checks the map for relevant work, verifies what still applies and records useful findings as it goes. You can give it a project rule in the chat. The agent takes care of the records even if you never open the workspace.

At every [support level](../README.md#support-levels) the main agent keeps its board and working letter current. At level 1 the host controls compaction. The final reminder asks the agent to update its letter. At levels 2 and 3 the agent chooses when to shift.

The table covers full support. At level 1 the installed Codex plugin still supports restores and task reports. In OMP, use `/shift` and `/unshift` when the main terminal is idle. If a message arrives during compaction, OMP keeps its text and attachments in the native queue. Shift leaves unsent drafts alone. At reduced levels you can still use `/shift-tasks` and ask the agent to read a saved letter with `shift_history`.

| Action | Codex | Other hosts |
|---|---|---|
| Ask for a shift now | `$shift:shift` | `/shift` |
| Pick up a saved shift in a fresh session | `$shift:unshift` | `/unshift` |
| Show Shift board commands | `$shift:tasks` | `/shift-tasks` |

In the Codex message box, type `$shift` to open the skill picker. Choose an entry such as `tasks (shift)`, press Enter to insert `$shift:tasks`, then Enter to submit. The tasks report runs locally. Open [Context size](workspace-context.md#context-size) in the workspace for an estimate, or ask the main agent to call `shift_sizes`. “Hook stopped” above a report means the hook displayed it without starting a model request. The `/` menu is for built-in commands.

In pi, opencode and Claude Code, wait for an accepted shift to finish before using `/shift` or `/unshift` again. If you need to add information during the shift, send a normal message instead.

You can append a request to a shift or restore action. In the original chat a waiting letter comes with your next message while the wait is active. If you already started a fresh chat without restoring, its agent may see a short hint with a shift ID. It can [recover that letter once](project-memory.md#saved-shifts) without interrupting the original chat. You can still ask to read any retained letter by ID.

### Client profiles

Use the same package for the main chat and its helpers. A **Sub** session gets the shared map, glossary and decisions addressed to workers or everyone. It can receive change notices and use `shift_read`, plus `doc_outline` and `docs_mentioning` for [Managed or Shadow Docs](shadow-docs.md#documentation-sources) when the host offers tools. A native child and a session explicitly limited to `sub` have read access only. The main chat owns the board, user decisions, letters and shifts. Only main receives shift reminders and controls compaction.

All roles learn how to choose a topic, check a procedure's prerequisites, distinguish similar symptoms and verify the sources of a mechanism or shared annotation. Readers with tools also learn how to use short addresses and request missing map entries. Only writers receive instructions for saving records.

For [cases and epics](project-memory.md#board-and-project-tasks), give the helper the ID when possible. It can call `shift_read(case="CASE-1")` or find a card with `shift_read(case="list")`. Without Shift tools, use `sft case list` and `sft case show ID --json` if available, or ask the main agent for the relevant information. All helpers, including editors of shared knowledge, must treat cards as read-only. Send the result to the main agent. Never comment, reply, create, move, link, archive or otherwise change a card through any interface.

For a dedicated process, run `SHIFT_PROFILE=sub pi` or `SHIFT_PROFILE=sub omp`. To limit a host across projects, create `~/.shift/clients.toml` in your home directory. The keys are the [host identifiers](../core/src/context/observations.ts) in `CONTEXT_HOSTS`. Use one line per host. This example keeps pi in its usual role, limits OMP to shared knowledge and disables Shift for the shared service.

```toml
[clients]
pi = "auto"
omp = "sub"
opencode = "off"
```

Omitted hosts default to `auto`, which respects native children, saved worker roles and launcher evidence. `sub` limits the host to worker access. `off` disables Shift, including for children. A malformed file disables Shift until corrected. Restart the affected host or service after editing the file. A shared service applies the file setting to every connected terminal and ignores the process override. Use a dedicated process to restrict just one launch. A launch override can only tighten the file setting.

Start a fresh chat when switching profiles. A session marked as a worker stays restricted on resume. Where the host identifies a fork, the new chat inherits the worker restriction. A disabled client may still carry the role marker forward to preserve it. Changing the profile cannot withdraw information already in the conversation or limit access through shell commands.

In `auto`, a standalone worker with edit access can use `shift_read` to get a revision and `shift_record` to list by name and replace internal knowledge and glossary records. For an editable mapped document, obtain the revision with `shift_read(numbered=true)` and replace by path. If a save moves lines, [read the numbered text again](records.md#layout) before another line edit. Reread the whole item after a conflict. This grant excludes the generated map, imports, drafts, deletion, history and main-only files. A saved worker marker alone grants no writes.

### Named OMP workers

Update Shift in every host that shares your home directory before adding `[omp.roles]`. Version 0.61.0 treats an unknown table as a malformed file and disables Shift. Add the following table to `~/.shift/clients.toml`. Omit `omp` under `[clients]` or set it to `"auto"` to allow edits.

```toml
[omp.roles]
writer = "worker"
reviewer = "sub"
```

Start a new interactive chat with `omp --agent-name writer` to edit shared records, or `omp --agent-name reviewer` for read access. Neither launch requires Herdr. Choose your own names using letters A–Z, digits, underscores and hyphens. Matching ignores case. List each name once. Plain `omp` reports the name `main`, so leave that name out to preserve the usual main terminal.

An exact match takes precedence over Herdr detection. Unlisted names keep normal role detection. Built-in tasks, `SHIFT_PROFILE=sub` and the host profile `sub` remain read-only even when the name maps to `worker`. The host profile `off` disables all roles. On resume, Shift checks edit access again. Anyone who can choose the launch name can select a configured role. These settings govern Shift tools only.

### Named terminal workers

The [terminal mod](adapter-claude-code.md#claude-code) can use the name reported at session startup. Update every client sharing the file first. Shift 0.62.0 and earlier disable Shift when they encounter the new table.

Use the same syntax as [named OMP workers](#named-omp-workers). Replace `omp` in the table header with the mod's [host identifier](../core/src/context/observations.ts). Keep a separate table per host. For a configured agent named `writer`, set `writer = "worker"` and launch a fresh terminal with `--agent writer`. Use `"sub"` for a reader. The name is a role selector. Anyone who can start that agent can select its role. Built-in children remain read-only, even with a matching name.

The mod waits for the host to report the launch identity when names are configured. An unnamed or unlisted launch follows normal detection. A named terminal can replace the host system prompt, so the shared block comes with its first accepted input. For the other clients, use a [dedicated worker terminal](#optional-herdr-integration). A settings profile, a chat title or an agent that can change mid-chat cannot establish a worker launch.

### Optional Herdr integration

Herdr is optional. With the default profile and no matching named role, a chat started outside Herdr or in a top-level Herdr terminal is a main session with the capabilities of its host. A chat launched in a child terminal is a worker from startup. Send the task as usual. Shift also recognizes the host’s built-in subagents. [Herdr Core](https://github.com/herdrdev/herdr-core)

Install Shift in each host you use and make `hc` available on PATH. From the main Herdr terminal, launch a worker with its usual role template. If you write your own template or launch the program directly, use the following commands.

| Host | Worker command inside a template |
|---|---|
| Codex | `codex --no-daemon` |
| opencode | `opencode --standalone` |
| Claude Code | `claude` |
| pi | `pi` |
| OMP | `omp` |

For example, run `hc run --bg --name reviewer codex --no-daemon` from your main Herdr terminal to start a Codex worker. Keep the usual shared server for your main chat. The Codex and opencode flags give a new worker its own host process so Shift can identify its terminal. If you omit the flag and connect a fresh chat to a shared server, Shift has no client terminal to check and the chat defaults to main.

To check the relationship, run `hc get <terminal-id> --json` and inspect `parent`. A terminal ID in that field identifies the parent. A top-level terminal has `parent: null`. If the launcher already identified a worker, a failed lookup leaves it with read access only. If the lookup was needed to identify the caller, Shift withholds its tools for that launch. Check that the host can run `hc get` for the terminal, then reopen the chat.

In a project with Shift enabled, a Herdr worker receives short instructions, the current map for its role (`map`), applicable [user decisions](project-memory.md#decisions-glossary-and-map) and project terms (`glossary`) with its first task and again after compaction. It can open a mapped document with `shift_read`, inspect its headings with `doc_outline`, or find references with `docs_mentioning` where configured. The main chat owns the board, letters and shifts. Workers keep their role through compaction and resume.

In `auto`, a live worker terminal with a parent ID verified by `hc get` receives [shared edit access](#client-profiles) unless a [named role](#named-terminal-workers) limits it to reading. Use `SHIFT_PROFILE=sub` for a read-only launch. The host controls shell and filesystem access.

Codex gives a built-in subagent the same worker context when it starts. After its own compaction the next prompt or tool hook restores the block once the replacement appears in its rollout. A host that forks the parent's history can copy previously delivered text into a child. A shared tool picker can list main-only tools. Shift checks access when each tool runs.

## Use Shadow Docs

Suppose your team keeps the same manual in several languages. Ask the agent, “Which setting hides the translations from the map? Keep the files on disk.” In this project, the answer is under [Exclude translations and other copies](shadow-docs.md#exclude-translations-and-other-copies). Here is how the agent can make that answer easier to find for the next task.

1. **Find the manual.** A new project maps `docs/` by default. Shift reads the selected files and builds an outline from headings. It leaves the files and their formatting alone. To use a different folder, [choose the sources](shadow-docs.md#documentation-sources).
2. **Open just the answer.** If the startup map has folded `docs/shadow-docs.md`, the agent can call `doc_outline(path="docs/shadow-docs.md")`. It reads the topic with `shift_read(path="docs/shadow-docs.md", section="Exclude translations and other copies")`. If the outline shows a [short address](map.md#short-addresses) such as `125b`, the agent can use `shift_read(ids=["125b"])` instead. Keep paths in links that other people use.
3. **Leave a shortcut.** Suppose the team’s manual calls that section “Languages”. The agent can leave a [private hint](document-hints.md#private-hints-and-virtual-sections) such as “Open this to hide duplicate translations from the startup map.” If the rule is buried in an unnamed paragraph, the agent can give those lines a virtual title. Keep the rule itself in the manual so a fresh checkout still explains it.
4. **Check the next change.** Shift checks the working tree during use. The conversation keeps its initial map and gets notices when something changes. A moved passage can remain verified. If Shift asks for [review](document-hints.md#review-a-changed-hint), the agent checks the current source before relying on the hint again.

Another agent in the same working tree can follow the hint from its own map, without the first chat or its letter. The agent can [refresh changed entries or recover folded details](map.md#refresh-the-map). If readers could miss why a passage, code and knowledge belong together, the main agent can connect them with a [shared annotation](annotations.md#shared-annotations). For a long changelog, it can [select a few startup sections](map.md#selective-startup) and keep the full outline available on demand. To see the map yourself, run `sft map` or open the [workspace](workspace-context.md#read-the-context).

## What carries forward

- The **board** gives the stage goals and the reasons for the current focus. A separate [snapshot of work in progress](project-memory.md#board-and-project-tasks) shows card status without assigning priority. The current **letter** gives the agent's next step, what remains to verify and what to hold.
- At startup and after each shift, the main agent sees one line of **task counts** in its context. For example, `Cases · To Do 3 · Hold 2 · In Progress 1 | Idea groups 4`. Each active case or epic counts once. Done and archived cards are excluded. An idea group counts once regardless of its points. The totals are a snapshot. Use `sft case list` or `sft idea list` for current details.
- The [documentation map](#use-shadow-docs) points to project docs and local lessons. Every new main chat receives the user decisions it needs from `decisions`, along with the **glossary**. In [Decisions](workspace-editing.md#manage-decision-groups), choose `main`, `all` or `worker` for each group of permanent decisions. New groups and groups without a recipient default to `all`.
- By default, the agent receives the current letter and nine earlier descriptions. Older descriptions and letters provide historical context. Resume from the matching letter after checking the latest request and actual results. The agent can read the full records of any retained shift by ID. Change `[history] full` and `brief` for a different window.

Current internal records are Markdown in `.shift/history.db`, alongside the saved shifts. Shift keeps this directory private by default. The agent can replace a line range, an exact passage or a complete record at its current revision. A temporary Markdown draft supports longer edits. Project documentation stays in its own files. [Records and settings](records.md)

## Cases and ideas

If the project uses the optional case board, the agent keeps decisions and results on the card. It records lasting project rules in [decisions](project-memory.md#decisions-glossary-and-map) and its next step in the letter. A shift works without a case.

### Using the Shift board

Install the [optional CLI](install.md#workspace-cli). Run `sft web` inside a started project to open it or elsewhere for the catalog. The server is local, accepts requests without a login and stops after ten minutes of inactivity. See [workspace settings](workspace.md#configure-the-workspace) for defaults and project overrides.

Run `sft` for the command map. Use `sft idea` to capture thoughts before opening a case. For a case, the main agent follows the same steps you see on the board.

1. Check the writing language with `sft settings --json` and find existing work with `sft case list`.
2. Use `sft case create "Title"` for new work. Read the current card with `sft case show ID --json`.
3. Use the returned revision to update fields. For one criterion or decision, run `sft case item --help`. Writes print short receipts by default. Keep decisions and verified results on the card. Run `sft case edit --help` for flags and examples.
4. Carry the case ID in the letter so the agent can reopen it after a shift.

See [the workspace guide](cases.md#work-on-a-case) for epics, sources, checklists and comments. The agent uses `shift_read` for named records, mapped documents and short addresses. It saves changes with `shift_record`. The browser can edit [working documents and decisions](workspace-editing.md#edit-documentation-and-user-decisions). The map, session context and saved shifts are read-only in the browser.