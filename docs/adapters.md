# Host adapters

- Slots
- Before a project starts
- Claude Code
- pi
- Oh My Pi (OMP)
- opencode
- Codex

Use the [host adapter checklist](adding-a-host.md) to connect a client or support a new launch mode. This reference maps host features to the [core ports](architecture.md#core-and-adapters). **[run]** marks a check in the host, **[types]** a check against its types and **[code]** an inspection of its sources.

## Slots

An external host can use the [local stdio interface](stdio.md) to register the supported modules. The integration checks roles, admission and native history events in its own host.

Shift supports interactive terminal sessions, including an agent working autonomously between user messages. The launch mode determines whether the adapter runs. An idle terminal, a redirected plugin stream and an SDK-origin message inside a TUI session do not identify a headless client.

If the host cannot identify the current launch reliably, keep the adapter available to the terminal. These checks do not prevent other clients or tools from accessing project files.

Apply the [client profile](workflow.md#client-profiles) first. Sub is a separate role. For every main session use Full and let the host replace history during work. Full + Exp supports a user-requested wait. The adapter also determines whether main can choose to shift early and continue. Verify access again at invocation because a shared picker can show commands the current caller cannot use.

| Slot | Claude Code | pi | opencode | Codex marketplace | OMP |
|---|---|---|---|---| --- |
| Launch | Skip an explicitly noninteractive `session.start` (`-p` or SDK) or a nonterminal surface. | Disable print, JSON and RPC. A terminal’s child retains its restricted worker context. | Keep the shared server plugin active for all clients, including `opencode run --server`. | On Linux and WSL, skip hooks and hide MCP tools when the direct parent identifies `exec`, `e` or `review`. Shared servers, wrappers, unavailable arguments and other platforms may leave Shift active. | TUI main and native task workers |
| Measurement | Session usage and summary breakdown | Context usage and active reserve | Step usage, model limits and an optional terminal report | Token events and the reported usable window | Context usage and optional `thresholdTokens` |
| Tools | `$.tool.register` and `tool.call` hooks | `pi.registerTool` and `setActiveTools` | tool transform with `codemode: false` | MCP server bound to the latest session hook | `registerTool` and `setActiveTools` |
| Explicit shift request | `$.session.compact` | `ctx.compact({ customInstructions })` after `agent_settled` | queued `ctx.session.compact` with Hold in the compaction hook | `thread/compact/start` after recording Hold | `ctx.compact` with Hold after a clean stop and terminal `agent_end` |
| Native replacement | installed `session.compact` result or confirmed automatic boundary | `session_compact` on the active branch | automatic `session.compaction.ended` | `SessionStart` with source `compact` | `session_compact` with a new branch entry |
| `wait` | context on the next user prompt | `before_agent_start` on the matching branch | `session.hook('prompt')` | `UserPromptSubmit` on the next user message | Branch-scoped letter on `before_agent_start` |
| `continue` | One `$.prompt.submit` | One branch-bound custom message | One synthetic input on a live server | One checked queue request on a shared server | Unavailable |
| Notes | tool result context or prompt context | tool result blocks or a message at prompt start | tool output or additions to the user prompt | native tool and prompt hooks | Custom messages, tool results and context on task revival |
| Session state | plugin atoms and a saved block and map checkpoint | process variables and session-tree entries | per-session state and checkpoints in `ctx.storage` | local per-session SQLite checkpoints and delivery receipts | Branch snapshots, observation checkpoints and a session-wide worker marker |

The project archive stores letters and records for every adapter. The state in the table records how each harness observes and delivers them. In a started project, an independently launched worker receives [worker context](project-memory.md#decisions-glossary-and-map) on its first model request and again after compaction. This includes short instructions, the saved map, user decisions addressed to `worker` or `all`, and the glossary. The adapter records a native child's context only when it has a child ID. The main session maintains the map and receives its own session block with decisions addressed to `main` or `all`. Only the project's main agent can make a shift. See [Optional Herdr integration](workflow.md#optional-herdr-integration) for the worker launch commands.

For a registered project, capture the main session's [startup context](workspace-context.md#session-context-and-activity) from the prepared sections and the clean Shift message. Pass the exact shift identity through the same queue or checkpoint that tracks the letter. Keep user messages and attachments out of the observation. A missing observation must leave delivery unchanged.

The map observer compares project files at delivery points, regardless of the tool or editor that changed them. Adapters do not collect native read paths or infer reads from shell commands. A successful `shift_read` still records the returned passages in the local context view. Navigation reminders accompany document changes, not reads or the original session block. The hook plugin uses `classic.PostToolBatch` to group changes from tools finishing in separate waves. `shift(action="prepare")` in Full + Exp performs a review without requesting a replacement or starting another turn.

A record edit must preserve the text already supplied to the model. Capture the role's initial block once per history and track changes separately. Append notices to new inputs or tool results. Keep them out of the system sections, including for workers. Resume the same snapshot when the host can identify the retained history and the instructions still match the tool contract. When an upgrade changes the available tool actions, invalidate incompatible cached main blocks. Keep the replacement block stable on subsequent resumes. A new history or a confirmed compaction takes a new snapshot. If a host has no saved block or usable history, rebuild from accessible records.

A standalone worker can edit shared material through Shift with a [named role](workflow.md#named-terminal-workers) or [verified terminal](workflow.md#optional-herdr-integration). Track successful writes in its own watch without changing the initial block. Each worker compares only its visible shared inputs and mapped files. The installed terminal hooks also check at prompt submission and before tools, with a separate checkpoint for each child ID. A child can replace its history without a startup event. Check complete rows of its own rollout since the last offset and deliver a fresh block once per replacement. Keep the path and offset with the watch and compare them under the checkpoint lock. A host without a stable child identity can supply the current block without a durable comparison. The source launcher keeps worker observations in the running session. An unchanged rewrite can update a timestamp in memory without appending a worker checkpoint. Each adapter uses `Store.realPath` to compare mapped files with private records, including when the private path itself is a symbolic link. These filters govern what Shift delivers. They do not restrict the host's own filesystem tools. See [change notices](project-memory.md#decisions-glossary-and-map).

In pi, opencode and Claude Code, an accepted shift owns the next delivery. While it is pending, replacing history or sending its result, `/shift` and `/unshift` report that a shift is in progress. Ordinary input can still accompany the result. A delayed end event or recovery timer can finish only the shift it observed, never a later retry.

For [missed restores](project-memory.md#saved-shifts), keep the first user input separate from a new stretch or a host reload. Check cached delivery IDs against the archive before using them. Preserve held user messages and attachments when a letter expires or the user removes it. A notice acknowledgment is separate from a letter receipt. A host cannot retract text already admitted to its history.

## Before a project starts

Before startup, only a main chat can call `shift_start`. Shift leaves the directory and Git configuration untouched. The project supplies no instructions, records, reminders or letter. A host that confirms a visible user skill can still show its [global annotations](knowledge.md#supplement-an-installed-skill) to main. The host can keep the role and delivery state in its own session. Start the project only at the user's request.

- **Claude Code**: The adapter registers the start tool and checks the caller when offering or running it. The project contributes no prompt section or commands before startup. After a start the same hook registers the other tools and the commands and loads the block; a tool registered mid-session reaches the model from the next prompt **[types]**, so the start's result carries the doctrine for the rest of the turn. A command registered earlier, typed after the session moved to a project without Shift, says so and does nothing.
- **pi**: the active set is the start tool alone. The three commands answer that Shift is not started and do nothing — `/shift-tasks` no longer installs the launcher or touches the Git exclude in a project that is off or not started. The main process marks its project whatever Shift's state, so a nested pi worker can contribute worker context when available. A start activates the whole table at once; the doctrine comes with the next run.
- **OMP** offers only `shift_start` to a main session. Starting the project enables tools and instructions for the detected level.
- **opencode**: the tool transform adds the start tool, the command transform nothing. The registries are project-wide: the next request in any chat publishes the full table and the commands, and each open chat re-reads its own state there.
- **Codex**: the hooks return nothing and write nothing in the project; a startup hook keeps the thread's project root and role in the host profile so the MCP server can check each call. The MCP catalog is the same in every project — the harness sends no thread identity with `tools/list` — so the tool names stay visible there; every call but `shift_start` is refused until the project starts. The picker skills are static too: typed in a project without Shift they answer that it is not started. The source launcher registers the namespace with the start tool alone for such a thread.

## Claude Code

[Trace hook state, compaction and prompt admission](adapter-claude-code.md#claude-code).

## pi

[Follow branch checkpoints, reloads and pending input](adapter-pi.md#pi).

## Oh My Pi (OMP)

[Check activation, turn boundaries and branch recovery](adapter-omp.md#oh-my-pi-omp).

## opencode

[Follow a session through the shared service and terminal](adapter-opencode.md#opencode).

## Codex

[Check server attachment, resume and delivery receipts](adapter-codex.md#codex).
