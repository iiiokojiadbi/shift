# Shift reminders

- The rule
- The gauge
- Delivery
- Why not a percentage

Shift asks the main agent once per stretch to save progress and keep working. The host decides when to replace history. A large result can cross the reminder target and the host's threshold before the next reading, so keep the letter current during the work.

## The rule

Use `shift_status` to see the window, the automatic threshold when known, and the target for the save reminder. The target is a token count, measured from the start of the context. It does not require a minimum amount of new work.

1. When [OMP confirms a background preparation marker](adapter-omp.md#activation-and-context-limits) for this session and threshold, use that marker directly.
2. Otherwise, calculate a target for the full window. Leave 8% for saving work and for the delay until the next reading. Leave at least 48,000 tokens where possible, but never reserve more than 20% of a small window.
3. With a confirmed automatic threshold, take the earlier of **92% of that threshold** and the full-window target. The host has already allowed for its own reserve. Applying the 48,000-token margin to the reduced threshold as well can bring the reminder forward unnecessarily.
4. With automatic replacement explicitly off, use the full-window target. If the threshold is unknown, use the same window rule with a smaller estimated input budget when available. To estimate it, subtract the maximum reply from the total context capacity and take the smaller of the result and any input cap. This estimate only schedules the reminder.
5. Round the target to the nearest token. Deliver the reminder on the first reading at or above it. If a stretch starts there, wait for 5% of the effective limit in new growth, capped at half the remaining room with a minimum of one token. For this allowance use the automatic threshold when known, otherwise the estimated budget or window.

| Window | Automatic threshold | Preparation marker | Save reminder |
|---|---:|---:|---:|
| 1,000,000 | Unknown | — | 920,000 |
| 1,000,000 | 690,000 | — | 634,800 |
| 475,000 | Unknown | — | 427,000 |
| 262,144 | 222,822 | — | 204,996 |
| 262,144 | 222,822 | 194,970 | 194,970 |
| 258,400 | Unknown | — | 210,400 |
| 200,000 | 184,000 | — | 160,000 |
| 128,000 | Off | — | 102,400 |

The examples with an unknown threshold assume no smaller input budget. With a 200,000-token window and a threshold of 184,000, the window target of 160,000 comes before 92% of the threshold (169,280).

In the 1M window with a 690K threshold, a stretch starting at 520K reaches the target at 634,800 tokens. One starting at 660K reaches it at 675K. Check [how each adapter measures usage](adapters.md#slots) before [adding a host](adding-a-host.md#find-the-automatic-compaction-threshold).

**Optional progress estimates.** In `.shift/settings.toml`, set `progress = true` in `[hints]` to show the main agent the estimated distance to the known threshold or reported window every 50,000 tokens of growth. The default is `false`. A jump across several steps gives one estimate. Estimates stop at the save reminder. An old boolean `hints.soft` setting has no effect and can be removed.

## The gauge

The gauge tracks the first fill after a shift, the fill at the save reminder, pending delivery and the sources of context growth. Shift estimates source shares from the number of characters added by tools, responses, user input, attachments and reminders. Those shares help the agent decide what to summarize. They do not set the token threshold.

Adapters supply readings through the `GaugeKeeper` port. A fresh process can restore the base from the last saved shift for this session and reconstruct growth from history. When resuming, Shift uses the saved gauge or a retained save reminder from the current stretch. Crossing a new target after an update cannot establish that the agent received the old reminder. A suggestion to review work at a stage boundary does not count.

Lowering the limit can bring the reminder forward. Only a high first reading qualifies for the extra growth allowance, even if a later limit puts the target below the starting fill. Raising it or losing the reading cannot repeat a delivered reminder. A confirmed replacement starts a new count. A fill below the base or the fill at the last reminder also starts a new count there.

A prompt reserves its reminder until the host confirms delivery. An estimate waiting for admission leaves the save reminder available to a concurrent tool. A cancelled prompt releases its reservation. Late receipts apply only to their own offer. See [queued prompts](adapter-opencode.md#opencode).

## Delivery

In Full and Full + Exp, the save reminder asks the agent to check the board, save its working letter now and keep working. It can revise Next while a summary is in progress. The reminder never calls for the shift tool.

Once the host confirms an automatic replacement, the agent can receive the recovery hint even before the new history has a token count. The first available count sets the new baseline. A prompt carrying the hint reserves it while tools finish. If the prompt is dropped, the next prompt retries it. A waiting letter takes precedence. Otherwise the hint tells the agent to read the board with `shift_read(name="board")`, check the current case if resuming one and, when needed, read its working letter with `shift_read(name="letter")`.

A hint goes with a tool's result — in Claude Code as the result's `context`, in pi as a text block — or between turns with the next message, in a `<shift note="a hint from the mod, …">` tag. It stays in the history, so the reminder stays available across later turns. A host can show reminders to the user. Private recovery text stays in the agent context. In [opencode](adapter-opencode.md#opencode) the terminal shows the prepared prompt or a notification for a tool result. Other hosts can display a separate row. No hint while a shift is pending.

In Full + Exp, use `shift(action="prepare")` for a requested wait or for an optional [shift between stages](concept.md#the-loop). The agent can decide before or after the reminder. The response includes the review checklist, letter format and wait instructions. Preparation leaves the history intact. Save the letter before submitting `after` and `review`. Use `wait` on user request or `continue` for autonomous work where available.

Preparation reports the estimated tokens left before automatic compaction only when the host supplies both usage and a valid automatic threshold. The window alone is not a deadline. Below 20,000 remaining tokens, prioritize critical checks and the letter. Carry unfinished checks in **Unverified**. With more room, take time to check the evidence. The estimate can change while you work.

`shift_status` starts with the active main session mode, Full or Full + Exp. When a reading is available it reports the fill and window, whether the automatic threshold is known, unknown or disabled, the growth since the last shift, the save reminder and the largest sources of growth.

## Why not a percentage

A single percentage of the model window can arrive too late when a client reserves space for output or sets a smaller automatic threshold. A fixed token reserve would consume too much of a small window and leave too little room for a large result on a long task. The shared rule checks the window and the host’s automatic threshold separately. See [the research notes](research.md#lessons-from-billion-context).
