# Add a host adapter

- Identify the caller and available hooks
- Find the automatic compaction threshold
- Connect the supported features
- Verify delivery and recovery
- Record the evidence

Use this checklist when adding a client or extending an adapter to a new launch mode. Start with the host version, a disposable project and an isolated profile. Test each supported mode separately. A terminal and its server can expose different parts of the same session.

## Identify the caller and available hooks

- [ ] Trace how the host identifies the project, session, branch and caller at launch, on resume and after a fork. Test interactive and noninteractive launches, shared services and native children against the [launch rules](adapters.md#slots).
- [ ] Apply the [client profile](workflow.md#client-profiles) before initializing main state. Verify access again at each tool call. Check that a shared catalog cannot give a child main tools or turn a read-only worker into an editor.
- [ ] Locate the hooks for context, tools, turn completion, history replacement and queued input. Choose the highest [support level](architecture.md#core-and-adapters) the session can demonstrate. A context-only Sub has no reminder gauge. For every main session, investigate automatic compaction before wiring reminders.

## Find the automatic compaction threshold

- [ ] **Trace the trigger.** Find where the host decides to replace history automatically. Check which tokens it counts, whether it excludes a prefix or reserves output space, and when it checks the limit. Identify the events that distinguish automatic replacement from a requested shift, a refusal and an interruption.
- [ ] **Find a supported reading.** Check the active session's usage breakdown, events, SDK and server RPC. If only settings are available, look for the host's own resolver with the active model, trust decisions and overrides. If the terminal alone has the reading, check whether it can pass a session-bound report to the adapter. Test without the terminal too.
- [ ] **Prove the scope.** Keep the window fixed and change the reserve or limit in one of two sessions in the same directory. Compare the reading with the host's decision at the boundary and just beyond it. Try disabling automation. A numeric trigger may still be present. Use logs and source to verify behavior, not as a runtime dependency.
- [ ] **Choose the [Reading](../core/src/types.ts).** Keep usage, window and threshold in comparable token units for the same session and model. Use the table below. Never infer the threshold from a model window, a default percentage, a directory setting or the last observed replacement.
- [ ] **Check freshness and cost.** Change model or settings without changing the window. Resume and replace history. Delay an old response until after the change and verify it cannot overwrite the new reading. Measure the lookup on a long history before repeating it for every tool.

| Evidence for the active session | `threshold` | Expected behavior |
|---|---|---|
| Automatic compaction is active and the effective limit is known | Positive finite token count within the window | Use that limit for reminders. |
| The host explicitly reports automatic compaction is disabled | `null` | Warn about window usage and show that automation is off. |
| The reading is absent, invalid, stale or has an incompatible scope | `undefined` | Show that the threshold is unknown. With a usable window, warn that the host may act earlier. |

For a concrete check, use the [1M window and 690K threshold example](hints.md#the-rule). Verify both a low starting fill and a high one. Keep reminder targets in Shift separate from the host's threshold.

## Connect the supported features

- [ ] Bind [`registerShift`](../core/src/tools/adapter.ts) to the current caller. Load one project per hook or tool call. Check [first use](adapters.md#before-a-project-starts) in an untouched project. Only main can start Shift. Before startup, verify no project writes, injected records or reminders.
- [ ] **Sub and workers.** Check the filtered context and permitted tools. Recheck role and edit rights on resume. Keep the board, letters, history and reminders private to main.
- [ ] **Full.** Connect the session block, status, [gauge](hints.md#the-gauge) and change notices. Compare `shift_status` with the host reading. Check the [reminder sequence](hints.md#delivery) on prompts and tool results, including an automatic replacement the agent never requested.
- [ ] **Full + Exp.** Follow the [shift lifecycle](architecture.md#how-a-shift-runs). Prove that replacement completed before reporting success. Test Hold, waiting for user input and delivery of the matching letter after restart. Offer `continue` only when a confirmed replacement can start exactly one turn, with real input taking priority. Verify that Full refuses explicit shifts.
- [ ] **All main sessions.** Replace the history mid-turn and while idle. Test a changed letter, a duplicate event, cancellation, a fork and competing input with attachments. Check that automatic replacement, wait and unconfirmed results cannot start another turn. Distinguish a request to the model from an auxiliary request such as a suggested reply.

## Verify delivery and recovery

- [ ] Lower the threshold before the save reminder. Raise it or lose the reading after delivery. Verify the reminder can fire earlier and cannot repeat. Check that the maximum output is never deducted from an input cap or effective trigger a second time.
- [ ] Race a queued prompt with a tool result. Drop the prompt, cancel a different message, strip a neighboring notice and fail a history read. Check the actual outgoing messages for missing or repeated reminders, including any user-facing status rows.
- [ ] Exercise refusal, interruption, delayed confirmation and restart at each supported boundary. Run the [prompt cache checks](prompt-cache-checks.md#prompt-cache-checks) for every affected role. Confirm that a retained history keeps its prefix and a replacement gets the correct fresh block once.
- [ ] Run the [development checks](development.md#commands) and [adapter tests](development.md#tests). Load the packaged adapter in the unmodified host with a local model fixture. Verify the tools and level actually offered in each launch mode.

## Record the evidence

- [ ] Update the [host comparison and adapter section](adapters.md#slots). Record the tested version and mode, threshold source and scope, refresh events, unavailable signals and fallback. Distinguish live observations from type and source inspection. For an unknown threshold, list the interfaces checked and what each lacked.
- [ ] Update the [implementation map](change-map.md#where-a-change-goes), [test instructions](development.md#tests) and [installation instructions](install.md#install) where they changed. Include a reproducible probe and its expected result for the next maintainer.
