---
description: When and how the mod hints a shift: the soft and final hints as shares of the harness's limit, the gauge and what the history grew from, how a hint reaches the model, the restore after a restart, shift_status, and why it is so.
---

# shift: hints

<!-- toc -->
- The rule
- The gauge
- Delivery
- Why not a percentage
<!-- /toc -->

A model rarely shifts by itself: without a hint it does not, and a frequent hint does harm (see `docs/research.md`). So the mod hints at growth, not at a percentage, and not on every turn.

## The rule
<!-- shift:summary Find the growth thresholds for soft and final hints and when the count resets. -->

Use the harness's own let-go threshold as the effective limit L, falling back to its reported window. The base is the first reading after a shift. An adapter can supply reminder targets calibrated for its reported window; the Codex targets are in `docs/adapters.md`.

- **Context updates (optional).** In `.shift/settings.toml`, set `progress = true` in `[hints]` to show the main agent estimated tokens left until L for every 50,000 tokens of growth from the base. The default is `false`. An update suggests keeping Next current if plans change. It does not invite a shift. A jump across several steps produces one estimate. A shift reminder takes priority at the same reading, even if the window size later changes, and updates stop at the final reminder. These estimates use normal host readings, which may lag behind actual usage.
- **Soft.** Set `[hints] soft = false` to skip this reminder, including calibrated host targets. By default, offer an optional shift from 60% of L after at least 200K tokens of growth. The reading must still leave 10% of L before the final target.
- **Final.** The default target is 84% of L. A stretch that starts at or above it waits for 5% of L in new growth, capped at half the remaining room with a minimum of one token. A large jump can deliver the final directly. Each stretch gets at most one final reminder.
- **Unassisted.** After the harness lets the history go by itself, the agent should check the board. On a detected unassisted boundary, Shift can also suggest checking a private working letter. It compares the version and content against the accepted text last confirmed delivered in that letter channel. An identical body stays quiet even after a rewrite. With no confirmed baseline, a private letter is marked uncertain. A waiting delivery takes precedence. Shared files do not establish authorship.
- **Rebase.** A fill below the base or the last hint starts a new count there.

| Effective limit | Soft (low starting fill) | Final | Room left at final |
|---|---|---|---|
| 1M | 600K | 840K | 160K |
| 500K | 300K | 420K | 80K |
| 258K | — | 216,720 | 41,280 |
| 128K | — | 107,520 | 20,480 |

The agent may shift before the first hint on the owner's request. Otherwise it keeps working and maintaining its records.

## The gauge
<!-- shift:summary See how Shift attributes history growth and restores the baseline after a restart. -->

The gauge is the stretch's count: the fill it started from, the fill at the last hint, whether the last let-go was unasked, and the growth per source. The harness gives no token count per row, so every row of the main history is counted in characters by source — a tool by its name, the agent's own responses, the owner's messages, attachments and reminders — and a hint names the largest shares: "Mostly from: Bash 51%, your responses 30%". A large share of tool output no longer needed is the strongest reason to shift.

The core keeps the gauge over a `GaugeKeeper` port; the adapter only stores it and reads its history. The gauge lives in the harness's memory, so a fresh process (a restart, a resumed session) restores it once, at the first look with a reading of the fill: the base from the last shift's `about.md` if that shift was this session's, the growth from the history as it is, plus whatever it counted meanwhile, and the last milestone inferred from the base and the current fill if the gauge has no saved hint.

A pending context estimate is reserved for that prompt so a parallel tool result cannot repeat it. A hint at the next prompt is marked given only once that prompt went with it; a prompt that failed or was dropped gets it again with the next one.

## Delivery
<!-- shift:summary Trace when a reminder or recovery hint reaches the next prompt or tool result. -->

At level 1 the soft reminder asks for a review of the board and working letter at a stage boundary. The final reminder asks the agent to update them now and keep working. At level 2 the checklist only permits waiting. At level 3 the agent can also choose automatic continuation.

Once the host confirms an automatic replacement, the agent can receive the recovery hint even before the new history has a token count. The first available count sets the new baseline. A prompt carrying the hint reserves it while tools finish. If the prompt is dropped, the next prompt retries it. A waiting letter takes precedence. Otherwise the hint directs the agent to the board, the current case and, when needed, its working letter.

A hint is one of the notes `delivery.ts` hands out (`docs/architecture.md`): it goes with a tool's result — in Claude Code as the result's `context`, in pi as a text block — and between turns with the next message, in a `<shift note="a hint from the mod, …">` tag. It stays in the history: no harness offers a channel that does not, so each milestone is delivered once per stretch. Every hint is also a dim row for the owner, so the owner sees what the agent is told. No hint while a shift is pending.

The final hint and the owner's `/shift` command include the same checklist. It covers the review, the letter headings and opening limit, and how to choose the next action. The soft hint stays brief. An agent choosing to shift then can request `shift_guide(section="letter")` for the format.

`shift_status` answers on request: the fill against the window, where the harness lets the history go by itself, the growth since the last shift, when the next hints come and what the history grew from.

## Why not a percentage
<!-- shift:summary See why window fill alone gives the agent too little information to act. -->

A bare fill percentage is a bad signal: a model that sees "20%" anchors on it and refuses to fold, and the percentage says nothing about what to fold — 30% of a window can be one useful file or a dozen test logs. Two signals with different meanings instead: growth since the last shift ("there is something to let go") and the fill against the harness's own limit ("it is time, or the harness does it without your letter").
