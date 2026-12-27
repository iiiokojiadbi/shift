# Shift reminders

- The rule
- The gauge
- Delivery
- Why not a percentage

A model rarely shifts by itself: without a hint it does not, and a frequent hint does harm (see `docs/research.md`). So the mod hints at growth, not at a percentage, and not on every turn.

## The rule

Shift uses the automatic threshold for the active session as the effective limit L. The base is the first reading after a shift. A host can change its threshold while keeping the same window.

- With a confirmed threshold, Shift measures the remaining room up to that threshold.
- With automatic replacement explicitly off, Shift warns about filling the reported window.
- With an unknown threshold, Shift also uses the reported window. The host may replace the history before a reminder arrives. A missing measurement does not prove that automatic replacement is off.

When connecting a client, [find and verify the automatic compaction threshold](adding-a-host.md#find-the-automatic-compaction-threshold). See [host measurements](adapters.md#slots) for the available signals and [calibrated reminder targets](adapter-codex.md#codex) for specific windows. The targets belong to Shift. They do not establish the host's threshold.

- **Context updates (optional).** In `.shift/settings.toml`, set `progress = true` in `[hints]` to show the main agent estimated tokens left until L for every 50,000 tokens of growth from the base. The default is `false`. An update suggests keeping Next current if plans change. It does not invite a shift. A jump across several steps produces one estimate. A shift reminder takes priority at the same reading, even if the window size later changes, and updates stop at the final reminder. These estimates use normal host readings, which may lag behind actual usage.
- **Soft.** Set `[hints] soft = false` to skip this reminder, including calibrated host targets. By default, offer an optional shift from 60% of L after at least 200K tokens of growth. The reading must still leave 10% of L before the final target.
- **Final.** The default target is 84% of L. [OMP](adapter-omp.md#activation-and-context-limits) can use its earlier background preparation marker for the final reminder. A stretch that starts at or above it waits for 5% of L in new growth, capped at half the remaining room with a minimum of one token. A large jump can deliver the final directly. Each stretch gets at most one final reminder.
- **Unassisted.** After the harness lets the history go by itself, the agent should check the board. On a detected unassisted boundary, Shift can also suggest checking a private working letter. It compares the version and content against the accepted text last confirmed delivered in that letter channel. An identical body stays quiet even after a rewrite. With no confirmed baseline, a private letter is marked uncertain. A waiting delivery takes precedence. Shared files do not establish authorship.
- **Rebase.** A fill below the base or the last hint starts a new count there.

| Effective limit | Soft (low starting fill) | Final | Room left at final |
|---|---|---|---|
| 1M | 600K | 840K | 160K |
| 690K | 414K | 579,600 | 110,400 |
| 500K | 300K | 420K | 80K |
| 258K | — | 216,720 | 41,280 |
| 128K | — | 107,520 | 20,480 |

For example, a 1M window with an automatic threshold of 690K uses the 690K row. With a base of 520K the required 200K of growth would put the soft reminder past the final target. Only the final reminder applies. The agent sees it at the first available reading at or above 579,600.

The agent may shift before the first hint on the user's request. Otherwise it keeps working and maintaining its records.

## The gauge

The gauge is the stretch's count: the fill it started from, the fill and kind of the last reminder, whether the last let-go was unasked, and the growth per source. The harness gives no token count per row, so every row of the main history is counted in characters by source — a tool by its name, the agent's own responses, the user's messages, attachments and reminders — and a hint names the largest shares: "Mostly from: Bash 51%, your responses 30%". A large share of tool output no longer needed is the strongest reason to shift.

The core keeps the gauge over a `GaugeKeeper` port; the adapter only stores it and reads its history. The gauge lives in the harness's memory, so a fresh process (a restart, a resumed session) restores it once, at the first look with a reading of the fill: the base from the last shift's `about.md` if that shift was this session's, the growth from the history as it is, plus whatever it counted meanwhile, and the last milestone inferred from the base and the current fill if the gauge has no saved hint.

Keep the kind of a delivered reminder across changes in the window, model or settings. A lower threshold can make a final reminder due after a soft one. A higher or missing threshold cannot turn a delivered final into a soft reminder or restart progress estimates. A fresh history without a checkpoint can infer crossings from the restored base and the current reading. A saved reminder keeps its recorded milestone.

A prompt reserves its reminder and any progress step it covers until the host confirms delivery. A parallel tool result can still carry a final reminder while a soft one is pending. It cannot repeat the reserved reminder. When a hook retains just the reminder, confirm it independently and leave missing notices for the next delivery. A confirmed cancellation releases the reservation for the next tool. The next prompt reevaluates an unconfirmed offer unless the host is [preparing or queuing it](adapter-opencode.md#opencode). A late receipt can only confirm its own offer, even if a new stretch starts at the same fill.

## Delivery

At level 1 the soft reminder asks for a review of the board and working letter at a stage boundary. The final reminder asks the agent to update them now and keep working. At level 2 the checklist only permits waiting. At level 3 the agent can also choose automatic continuation.

Once the host confirms an automatic replacement, the agent can receive the recovery hint even before the new history has a token count. The first available count sets the new baseline. A prompt carrying the hint reserves it while tools finish. If the prompt is dropped, the next prompt retries it. A waiting letter takes precedence. Otherwise the hint tells the agent to read the board with `shift_read(name="board")`, check the current case if resuming one and, when needed, read its working letter with `shift_read(name="letter")`.

A hint goes with a tool's result — in Claude Code as the result's `context`, in pi as a text block — or between turns with the next message, in a `<shift note="a hint from the mod, …">` tag. It stays in the history, so each milestone is delivered once per stretch. The user sees what the agent is told. In [opencode](adapter-opencode.md#opencode) the terminal shows the prepared prompt or a notification for a tool result. Other hosts can display a separate row. No hint while a shift is pending.

The final hint and the user's `/shift` command include the same checklist. The soft hint stays brief. When preparing to shift, call `shift(action="prepare")` alone. Its reply includes the review checklist, the letter format and how to finish at the current support level. The startup instructions give the same format for an earlier draft. Preparation leaves history intact. After saving the letter, call `shift` with just `after` and `review`.

Preparation reports the estimated tokens left before automatic compaction only when the host supplies both usage and a valid automatic threshold. The window alone is not a deadline. Below 20,000 remaining tokens, prioritize critical checks and the letter. Carry unfinished checks in **Unverified**. With more room, take time to check the evidence. The estimate can change while you work.

`shift_status` reports the fill and window, whether the automatic threshold is known, unknown or disabled, the growth since the last shift, the next reminders and the largest sources of growth.

## Why not a percentage

A bare fill percentage is a bad signal: a model that sees "20%" anchors on it and refuses to fold, and the percentage says nothing about what to fold — 30% of a window can be one useful file or a dozen test logs. Two signals with different meanings instead: growth since the last shift ("there is something to let go") and the fill against the harness's own limit ("it is time, or the harness does it without your letter").
