# Oh My Pi (OMP)

- Activation and context limits
- Roles and tool access
- Turn completion and recovery

[Compare adapter slots](adapters.md#slots) or check [startup before project initialization](adapters.md#before-a-project-starts).

## Activation and context limits

The npm manifest selects `omp.ts` through `omp.extensions` before the pi fallback. The main TUI supports Full. With `ctx.compact` it also supports explicit waits (Full + Exp). The tool offers only `after="wait"`. A manual continuation could discard a background summary already in progress. Leave routine replacement and continuation to OMP. The two commands that submit prompts, `/shift` and `/unshift`, require `sendUserMessage` and an idle terminal. Without command support use the available tools to inspect saved work.

Shift opts out of automatic strict mode for OMP tools so unused arguments can be omitted. A short [read](records.md#layout) by `ids` needs no `reads` array. Shift still rejects conflicting selectors.

Use `ctx.getContextUsage()` for fill and window. In 19.8.6 the TUI also supplies `thresholdTokens` through `ctx.getContextBreakdown()`. Accept a positive threshold within the matching window. An absent method or threshold leaves the [automatic threshold unknown](hints.md#the-rule). Share one breakdown across tools in a turn, including concurrent tools. Refresh it on a new prompt, a model or window change, a session or history reset and a status request.

OMP can start a background summary well before installing it. If the active session supplies a preparation marker through `getSessionCompactionBoundaries` and the automatic threshold agrees with the breakdown, the save reminder targets that marker directly. For a 262,144-token window and a threshold of 222,822, a matching marker gives 194,970. Without the marker, 92% of the threshold gives 204,996. This is earlier than the [full-window target](hints.md#the-rule) of 214,144, so Shift uses 204,996 and leaves 17,826 tokens before automatic compaction. The host threshold already reflects its reserve policy. Only when the threshold is missing can Shift use a matching model window and maximum output to estimate the input budget. A large tool result can cross both boundaries.

## Roles and tool access

The main session can see [skill annotations](knowledge.md#supplement-an-installed-skill) for an unambiguous file in both the client catalog and the active skill section. An entry in `ctx.skills` alone does not prove visibility. Shift appends new or changed rows to the input and saves the observation on that branch only when the context retains the message. Resume uses the last observation after the latest compaction or reset.

At startup `ompAccess` reads the host profile and [named worker mapping](workflow.md#named-omp-workers) together. It matches `ctx.agent.name` for a standalone terminal. A mapped name selects worker context before the main loop opens. Only `worker` in `auto` enables shared edits. A native task identified by `ctx.agent.kind` stays read-only regardless of its name. The session marker preserves the restriction across branches. Each launch resolves edit permission anew.

The extension keeps unrelated tools active. A fresh project offers only `shift_start` from Shift. A started one adds the applicable memory tools and `/shift-tasks`. Main sessions run in TUI mode. The host initializes native tasks as subagents even in print mode, with their own extension instance and worker permissions. The worker marker applies across the session tree. A fork inherits the restriction even when its selected path ends before the marker. Both terminal extensions preserve this marker on forks while the profile is off. Reviving a parked task discards the prompt hook result, so the filtered block travels in the request's context transform. A project move resets the observation baseline even if the session ID stays the same.

A new main chat can receive a [recovery notice](project-memory.md#restore-a-waiting-letter) with its first input. An accepted `/unshift` already counts as that input. After compaction, the active branch keeps this fact across restart without reusing the old map. A clear starts a fresh history.

The prompt hook adds a stable snapshot of instructions and records to the existing system sections. The selected branch supplies the snapshot and change checkpoint up to the latest compaction or clear. Changes travel in a separate custom message. A policy change may discard a prepared prompt. The context event confirms the surviving prompt's one-time notices. Tool results can carry record changes and usage reminders.

## Turn completion and recovery

During ordinary work OMP chooses the method and timing. With background preparation enabled, both `soft` and `handoff` can summarize an earlier prefix while the agent keeps working. Saving a letter after preparation begins still works. Requesting manual compaction can discard that summary, so the reminder never requests another compaction.

The [host port](../adapters/npm/omp/port.ts) reports `session_compact`. Check for a newly installed entry on the active branch before archiving the current private letter. Mid-turn, the host can skip the prompt hook and run `context` for both model requests and composer predictions. That transform adds only a fixed read reminder. The next suitable prompt can carry the actual letter. A tool result can suggest a read without consuming the offer. Reloading the same branch can recover an outstanding offer. A new branch cannot inherit its private channel.

For an explicit wait, the [turn handler](../adapters/npm/omp/turn.ts) waits for a clean `session_stop` and a terminal `agent_end`. It calls `ctx.compact` with Hold in `internalGuidance` and host continuation disabled. OMP chooses the method. The letter preserves Hold even when the summarizer ignores it.

With `remote`, the transport determines whether the summary request includes Hold. A configured summary endpoint can receive the focus text. Native remote requests can omit it. If the host falls back to `soft`, Shift checks the replacement that actually finished. A confirmed replacement proves that the host installed a new history. Check the letter separately for the original constraints.

The TUI can resolve the call even on cancellation. Shift checks that `session_compact` identifies a fresh native compaction entry on the active branch and that its summary and first retained entry match `onComplete`. A cleanup such as `spotlight` or `shake` can free space without writing that entry. If confirmation is incomplete when the call returns or the terminal starts the next prompt, Shift keeps the letter for recovery and reports the unconfirmed shift on that prompt. It neither retries compaction nor starts another turn.

An OMP reminder about background processes can restart work before `session_stop`. If another top-level tool runs or OMP replaces the history independently while a shift is waiting for the turn to end, Shift records the interrupted attempt as failed, keeps its letter and releases the pending state. Check the working letter against the latest work before retrying. A continuation signal alone can still lead to a normal stop.

During ordinary work the host manages tasks and stopping. For an explicit wait, leave unfinished tasks open. Wait for other tools to finish and call `shift` directly and alone. Shift rejects nested calls and shared batches because another tool can still change the list. OMP keeps the tasks and their statuses on the branch. The new history may omit their names. With `todo` active and tasks still open, the first letter after `wait` suggests calling `todo` with `op: "view"`. This suggestion travels with the delivery, including on resume. It stays out of the saved letter and the system instructions.

In OMP 19.8.14 a reminder about unfinished tasks can restart the turn before `session_stop`. On the final text response of an accepted shift, the [todo handler](../adapters/npm/omp/todos.ts) temporarily sets the active session's `todo.remindersMax` to zero if reminders are enabled and tasks are open. This affects only the stop check. Shift restores the previous setting at `session_stop`, before compaction. Loop end, independent compaction and branch cleanup also release the override. Shift leaves configuration files untouched. If the host lacks scoped overrides, its normal reminders can still interrupt a shift.

OMP retains control of the editor, images and input queue. A prompt after acceptance but before compaction interrupts the wait. Handle the input and check the working letter before retrying. A queued prompt can start before the compaction call returns, so it waits only for Shift to settle the replacement. No follow-up message is generated.

If OMP reports `Summarization failed: model output ended incomplete (stopReason: length)`, the digest ran out of output tokens. OMP discards the partial text. The saved letter alone does not contain the digest. Stay in the original session. Lower the reasoning effort (for example, `/effort low` on a model that supports it) or approve a larger `cfg://compaction/summaryMaxTokens` for this session, then retry the shift. This setting controls the main digest, not the separate summary of a split turn. After a successful shift, restore your usual effort. Shift never changes these settings.

The branch records the delivery channel, a waiting checkpoint and a unique tag and digest for the offered message. Shift acknowledges the letter only when the exact custom message appears on that branch. A lost receipt can retry before the next shift. Tree navigation restores the selected path, a fork has its own session identity, and a clear cuts off prior checkpoints at the reset boundary.
