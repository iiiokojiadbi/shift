# pi

- Launch and branch identity
- Compaction and queued input
- Context and tool visibility

[Compare adapter slots](adapters.md#slots) or check [startup before project initialization](adapters.md#before-a-project-starts).

## Launch and branch identity

The adapter marks its project in the environment inherited by child processes. A nested pi worker started there adds worker context to the model request and keeps the tool set supplied by its launcher. A child with a saved session keeps its filtered block and change checkpoint on the branch, separately from standalone workers. Resuming that branch preserves the block until compaction. A child without a session file keeps the block only in memory. Children without Shift tools ask the main agent for missing map details. An independent chat gets its role from the launcher. A session entry preserves the worker role across compaction and resume. Forking before that entry starts a new runtime, which checks the source session file supplied by the host. An unavailable source on a known fork keeps the worker restriction.

The [branch module](../adapters/npm/pi/branch.ts) resolves the active letter and pending delivery. The [worker module](../adapters/npm/pi/worker.ts) restores its own watch and acknowledges notices when the host accepts context or returns a tool result.

The adapter is `index.ts` of the npm package `adapters/npm/`, checked against pi 1.4.0's `ExtensionAPI`. The host supplies pi and typebox as peers.

## Compaction and queued input

- Resolve `pi.getSettings().compaction` with `SettingsManager.inMemory({ compaction }).getCompactionSettings(ctx.model)`. This preserves the active session's trust decision, runtime changes and model overrides. When enabled, the automatic threshold is the window minus `reserveTokens`. The [save reminder](hints.md#the-rule) uses this limit without subtracting the model maximum output again. The same settings supply `keepRecentTokens` for the manual cut.
- pi refuses to let go of a history smaller than `keepRecentTokens` (20K by default) — "Nothing to compact (session too small)" — and keeps that much of the latest history beside the digest; a test project can lower it in `.pi/settings.json`. The adapter's `cannotLetGo` finds the same cut with pi's own `findCutPoint` over the branch since the last let-go — the fill counts the system prompt too and passes a history pi still refuses — so the `shift` tool refuses before anything is written instead of a shift accepted and then not made.
- After an automatic `session_compact`, the adapter refreshes the session block and archives an eligible private letter under the selected branch. A tool result can suggest a read. Only a prompt whose message survives in the model context can take the snapshot. A branch change invalidates outstanding callbacks. The host decides whether to keep working.
- For an explicit wait, request compaction after `agent_settled` returns. On error, a changed or unreadable boundary leaves the outcome unconfirmed. While that wait is pending, `session_before_compact` cancels a competing threshold compaction so the requested one can carry Hold.
- The `input` event identifies user input. An idle user message can take the waiting letter. While an explicit wait is pending or replacing history, preserve the original text and attachments and return `handled`. Replay only held input. Extension messages clear the input flag.
- Each accepted pi shift adds a branch entry identifying its delivery queue. The working letter keeps its own identity across these shifts. Continuing from inside the tree creates a branch marker for a separate working letter, and returning to a previous tip restores its letter. pi's send functions return before admission. Shift records a fingerprint of the offered letter and acknowledges its archive entry when the matching message appears on that branch. A failed turn start leaves the letter available after restart. If the archive cannot record an admission, the branch keeps the receipt for a retry without sending the letter again.
- Before returning `handled`, Shift checkpoints held input and images on the current branch. On `session_start` and `session_tree` it reads that branch's latest wait entry. Once the selected branch changes, an old callback can finish recording the outcome in the original archive channel but cannot clear a note or start a turn on the new branch. Rewinding away a matching delivery can restore the earlier note.

## Context and tool visibility

- pi keeps the initial `map`, `decisions` and `glossary` in a system section, `shift_map`. It passes extra project files through `contextFiles`, which the host labels with paths. The doctrine, records, counts and extras come from a single branch snapshot. Older branches keep their original file labels until history is replaced. Session entries keep that snapshot and subsequent observation checkpoints outside model input. Resume and tree navigation use the selected branch since its last compaction. A worker receives the filtered snapshot through `context_with_system`. The next accepted prompt or tool result carries changes.
- The notes: `tool_call` → `beforeTool`, kept by `toolCallId`; `tool_result` → `afterTool` (`read`, `grep`, `find`, `ls` are read-only); a nested call (`parentToolCallId`) only has its written file remembered for the docs. `before_agent_start` → `atPrompt` with `runStarts`, which resets the count of tools running. A call another extension blocks gets no `tool_result`, only `tool_execution_end`, which counts it down.
- Use `ctx.mode` at session start. Both RPC and TUI can set `hasUI`. The extension removes only its own tools from the active set, rejects direct calls and ignores commands in recognized noninteractive modes. A host that omits the mode retains normal startup.
- pi labels an extension in its `[Extensions]` list by its source: an npm package by its name, plus `:<dir>` when the entry is `<dir>/index.ts` and `:<file>` for any other name — so pi's entry is the package's root `index.ts` and the list shows `@iiiokojiadbi/shift`; a local path by the folder of its `index.ts` — `npm` in development.
- All hosts use one npm package. The adapters send JSON over stdin to the external Bun archive process. SQLite stays in that process even when the host runs the extension in another runtime. Host packages (`@earendil-works/pi-coding-agent`, `typebox`) are optional peers. pi loads the TypeScript and supplies its own host modules. See [marketplace catalogs](architecture.md#marketplace-catalogs).
- Try it: `pi -e ./adapters/npm` for one run, or `pi install ./adapters/npm` (loads in place). With the npm package also installed the tools conflict and the second fails to load: `pi -ne -e <dir>` loads only the one given.
