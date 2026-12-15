---
description: The idea and the loop: why the agent shifts itself, the five steps of a shift, how the model sees it and in what order a shift hands its work back, what is out of scope, the open questions. Before changing how the mod works.
---

# shift: concept

<!-- toc -->
- The loop
- How the model sees it
- Out of scope
- Open questions
<!-- /toc -->

Long work outlives the context window, and a harness's own compaction keeps a generic summary, not the agent's thread of thought. With the shift the agent manages its own context: at a stage boundary it decides to shift, prepares its records, writes a letter to itself and says what to hold; the harness lets the stretch's history go, and right after it the agent gets its letter and board back and continues from where it stopped — or waits for the owner. The agent does not change; only what is in front of it does.

**Shift should help an agent work on a project without making the project depend on Shift.** Someone working from a clean checkout should be able to understand, build and change the project without installing Shift or reading another person's private records. Keep shared requirements and design decisions in the project's own documentation and follow its conventions.

**Keeping project memory up to date should cost the agent so little that recording something now is easier than reconstructing it later.**

**The cost of storing memory should not dictate the cost of bringing it into context.** Deliver every active owner rule to its recipients. Show the cost of that delivery so people can review what belongs in the record. Keep the details of a procedure, investigation or case where an agent can open them when needed.

The project is narrow: only this loop. Not a transport between sessions, not orchestration. It replaced the `shift`/`unshift` skills, which did the same by hand and left the agent hard to resume when the records were loose. The rest of the design is in `docs/records.md` (what the agent keeps), `docs/hints.md` (when it is told to shift), `docs/architecture.md` (the code) and `docs/adapters.md` (each harness).

Shift is not in a project until the owner asks for it. Until then it writes nothing there, adds nothing to the prompt and shows the agent one tool, `shift_start`. The start writes the settings, an empty board and one shared decision about language, and from then on the loop above runs. See [Starting a project](records.md#starting-a-project).

## The loop
<!-- shift:summary Follow a shift from updating records through the next turn or recovery after an uncertain outcome. -->

The [support level](../README.md#support-levels) determines how far the loop goes. At level 1 the agent keeps its records current and checks them again after a host reset. At level 2 it can shift and wait. Level 3 also lets it resume independently.

1. **Work.** The agent keeps the shared board, owner decisions and any Shift case cards current. A shift can proceed without a case. The agent records [reusable procedures, pitfalls and explanations of non-obvious mechanisms](records.md#knowledge-and-where-it-goes) as soon as it verifies them. When the next step or a risk would be costly to reconstruct, it starts a short [working letter](records.md#board-and-project-tasks) and updates the relevant sections as work progresses. Before moving on it records the outcome and updates affected documentation. The mod watches the history and hints when a shift is worth it.
2. **Decision.** The agent keeps working until the first hint unless the owner asks for a shift. A soft hint offers a stage boundary. A final hint calls for an immediate shift, with unfinished work in the letter.
3. **Shift.** The agent edits its working letter through `shift_record` (logical path `.shift/letter.md`: "Where I am", "Next", "Unverified", "Hold") and calls `shift` with the letter's path, `after` (`continue` or `wait`), and `review`. Before that call it checks the affected documentation, section hints, owner decisions and knowledge for stale guidance and missed discoveries. It passes `review="updated"` if it changed any of them during this stretch, including earlier edits, or `review="no_changes_needed"` if they were already current. Writing the letter alone does not count. The opening paragraph of "Where I am" gives the work and result in two or three sentences. Shift uses it as the description on later restores and delivers the current paragraph once in the letter. The mod checks the letter and the records, saves them under a stable shift ID and answers how to end the turn: work done after the call would land in the history about to be let go. With `continue` the turn ends with one line; with `wait` it ends with the agent's whole answer to the owner — what it did and found, what it asks — since the owner reads the turn's last message, not the letter or the records, and a short "shifted, waiting" left them nothing to read.
4. **Let-go.** After the turn ends the mod asks the harness to let the history go, with the letter's "Hold" as what to keep, and a direction to preserve reasoning while the board and letter return from disk. The harness reports the outcome. If Shift cannot establish whether the history changed, it keeps the snapshot for recovery and starts no automatic turn. Check the saved shift, the current board and the owner's latest message before resuming.
5. **Next stretch.** With `continue` the letter and the records start the next turn. With `wait` they ride with the owner's next message within the [history window](records.md#saved-shifts). The agent can continue for as many stretches as the work takes. Shift reports the outcome to the owner. Some hosts also show a separate receipt when the letter goes with the owner's message.

The digest carries reasoning, the letter gives the next step and the board sets the shared focus. When the letter names a card, the agent can reopen it with `sft case show ID --json`. [Project records and retention](records.md)

## How the model sees it
<!-- shift:summary See which instructions, terms and records reach the agent. -->

- **Give instructions when needed.** The main prompt opens with the role of project records and the letter in resuming work, then gives the [active knowledge placement](records.md#knowledge-and-where-it-goes), the work rules and the timing of a shift. The host supplies tool descriptions. Before unfamiliar edits the agent requests a [short guide section](records.md) for that operation. A final hint or an explicit shift command includes the letter checklist. Workers have their own instructions and do not need access to the guide.
- **Use "shift" in Shift's instructions.** Harness terms such as "compaction" can prompt a model to write a summary instead of calling the tool. The adapters translate harness outcomes for the agent.
- **What came from the mod is tagged.** The doctrine is `<shift note="…">`, what a shift hands back is `<shift id="…">` with the letter in `<letter shift="…">`, each record in `<file path="…">`. The knowledge map comes in the session file `SHIFT.md`. Records carry headings and code blocks of their own, so only a tag marks where a file ends, and the agent tells the mod's text from the owner's instructions at once.
- **In what order.** A model reads the start of a context as a frame, the middle weakest, the end as what to do now. So a shift hands back the records first, then earlier descriptions and any configured historical letters oldest first, then the current letter last, right before the turn. A recent shift's line is its ID and description only: a column of past `wait` pulled the agent towards waiting.
- **Language.** Keep code, docs, prompts and tool descriptions in English. Follow the owner's language decision for the owner record.

## Out of scope
<!-- shift:summary Check the boundaries before proposing selective folding or additional memory layers. -->

- folding an arbitrary range, restoring a folded part, a hierarchy of folds;
- transport and communication between sessions;
- inferring decisions or knowledge automatically. The first start supplies only the default language rule.

## Open questions
<!-- shift:summary Review unresolved questions about recent turns and hint delivery. -->

1. **A shared policy for recent turns.** Adapters inherit their harness's retention behavior. See [adapter slots](adapters.md#slots) before trying to standardize it.
2. **A hint outside the conversation history.** Current hints use the delivery paths in [Hints](hints.md#delivery).
