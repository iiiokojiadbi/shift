# Oh My Pi (OMP)

- Activation and context limits
- Roles and tool access
- Turn completion and recovery

[Compare adapter slots](adapters.md#slots) or check [startup before project initialization](adapters.md#before-a-project-starts).

## Activation and context limits

The npm manifest selects `omp.ts` through `omp.extensions` before the pi fallback. The main TUI uses level 3 when both `ctx.compact` and `sendUserMessage` are available, as tested in OMP 19.6.1. With only the former, the agent can shift with `wait` at level 2. Without compaction the agent can still use and update project knowledge at level 1. The two commands that submit prompts, `/shift` and `/unshift`, require level 3 and an idle terminal.

Shift opts out of automatic strict mode for OMP tools so unused arguments can be omitted. A short [read](records.md#layout) by `ids` needs no `reads` array. Shift still rejects conflicting selectors.

Use `ctx.getContextUsage()` for fill and window. In 19.8.6 the TUI also supplies `thresholdTokens` through `ctx.getContextBreakdown()`. Accept a positive threshold within the matching window. An absent method or threshold leaves the [automatic threshold unknown](hints.md#the-rule). Share one breakdown across tools in a turn, including concurrent tools. Refresh it on a new prompt, a model or window change, a session or history reset and a status request.

At levels 2 and 3, OMP can start preparing a summary before automatic replacement. A manual shift can discard that work. When the active session reports a background start marker through `getSessionCompactionBoundaries` and its threshold matches the breakdown, Shift aims the final reminder at 84% of that earlier marker. For example, with a 223K automatic threshold and preparation starting at 195K, the reminder moves from 187K to 164K. The displayed limit and the soft target still use the automatic threshold. Without a matching marker the usual targets apply. A large tool result or a long preparation can still cross both boundaries.

## Roles and tool access

At startup `ompAccess` reads the host profile and [named worker mapping](workflow.md#named-omp-workers) together. It matches `ctx.agent.name` for a standalone terminal. A mapped name selects worker context before the main loop opens. Only `worker` in `auto` enables shared edits. A native task identified by `ctx.agent.kind` stays read-only regardless of its name. The session marker preserves the restriction across branches. Each launch resolves edit permission anew.

The extension keeps unrelated tools active. A fresh project offers only `shift_start` from Shift. A started one adds the applicable memory tools and `/shift-tasks`. Main sessions run in TUI mode. The host initializes native tasks as subagents even in print mode, with their own extension instance and worker permissions. The worker marker applies across the session tree. A fork inherits the restriction even when its selected path ends before the marker. Both terminal extensions preserve this marker on forks while the profile is off. Reviving a parked task discards the prompt hook result, so the filtered block travels in the request's context transform. A project move resets the observation baseline even if the session ID stays the same.

The prompt hook adds a stable snapshot of instructions and records to the existing system sections. The selected branch supplies the snapshot and change checkpoint up to the latest compaction or clear. Changes travel in a separate custom message. A policy change may discard a prepared prompt. The context event confirms the surviving prompt's one-time notices. Tool results can carry record changes and usage reminders. A compaction outside Shift resets the gauge and prompts a check of the board and any private working letter.

## Turn completion and recovery

The [host port](../adapters/npm/omp/port.ts) defines the events and callbacks available to the extension. The [turn handler](../adapters/npm/omp/turn.ts) binds one loop to the active project and branch. After a clean `session_stop` and a final `agent_end`, Shift asks OMP to replace the history with Hold in `internalGuidance` and host continuation disabled.

Shift calculates its [reminder targets](hints.md#the-rule) from the automatic threshold when known, otherwise from the context window. OMP chooses how to compact. Shift calls `ctx.compact` without a `mode` for both `wait` and `continue`. OMP 19.8.14 can prepare an automatic `handoff` in the background and still choose `soft` for a manual call. The saved letter carries Hold even when the host's summarizer ignores the guidance.

The TUI can resolve the call even on cancellation. Shift checks that `session_compact` identifies a fresh native compaction entry on the active branch and that its summary and first retained entry match `onComplete`. A cleanup such as `spotlight` or `shake` can free space without writing that entry. If confirmation is incomplete when the call returns or the terminal starts the next prompt, Shift keeps the letter for recovery and reports the unconfirmed shift on that prompt. It neither retries compaction nor starts another turn.

An OMP reminder about background processes can restart work before `session_stop`. If another top-level tool runs or OMP replaces the history independently while a shift is waiting for the turn to end, Shift records the interrupted attempt as failed, keeps its letter and releases the pending state. Check the working letter against the latest work before retrying. A continuation signal alone can still lead to a normal stop.

Leave unfinished tasks open. Wait for other tools to finish and call `shift` directly and alone. Shift rejects nested calls and shared batches because another tool can still change the list. OMP keeps the tasks and their statuses on the branch. The new history may omit their names. With `todo` active and tasks still open, the first letter after `wait` or `continue` suggests calling `todo` with `op: "view"`. This suggestion travels with the delivery, including on resume. It stays out of the saved letter and the system instructions.

In OMP 19.8.14 a reminder about unfinished tasks can restart the turn before `session_stop`. On the final text response of an accepted shift, the [todo handler](../adapters/npm/omp/todos.ts) temporarily sets the active session's `todo.remindersMax` to zero if reminders are enabled and tasks are open. This affects only the stop check. Shift restores the previous setting at `session_stop`, before compaction. Loop end, independent compaction and branch cleanup also release the override. Shift leaves configuration files untouched. If the host lacks scoped overrides, its normal reminders can still interrupt a shift.

OMP retains control of the editor, images and input queue. If a new prompt arrives after acceptance but before compaction, Shift keeps the history and reports the interruption on that prompt. Handle the input, update the letter and retry. A worker report submitted as input counts just like any other prompt. During compaction, input suppresses a separate wake. A queued prompt can start before the compaction call returns, so it waits only for Shift to settle the replacement. For `continue`, Shift waits for the call to return and checks the branch, input and queue again before sending one short agent-attributed prompt. The normal prompt hook supplies the refreshed records and letter. A hidden message sent directly to an idle host can bypass that hook. The host provides no atomic reservation against other extensions starting a turn at the same instant.

If OMP reports `Summarization failed: model output ended incomplete (stopReason: length)`, the digest ran out of output tokens. OMP discards the partial text. The saved letter alone does not contain the digest. Stay in the original session. Lower the reasoning effort (for example, `/effort low` on a model that supports it) or approve a larger `cfg://compaction/summaryMaxTokens` for this session, then retry the shift. This setting controls the main digest, not the separate summary of a split turn. After a successful shift, restore your usual effort. Shift never changes these settings.

The branch records the delivery channel, a waiting checkpoint and a unique tag and digest for the offered message. Shift acknowledges the letter only when the exact custom message appears on that branch. A lost receipt can retry before the next shift. Tree navigation restores the selected path, a fork has its own session identity, and a clear cuts off prior checkpoints at the reset boundary.
