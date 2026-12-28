# How Shift works

- What the next agent can use
- The loop
- How the model sees it
- Out of scope
- Open questions

Shift helps coding agents build on what they learn about a project. A difficult investigation should make the next task easier, even if a different agent takes it on. A long task should also survive a change of context.

The user [starts Shift](records.md#starting-a-project), sets the task and supplies any project rules. The agent decides which findings are worth keeping, writes them down and checks them again as the project changes. Within its role, the agent handles routine updates without asking the user unless a rule requires approval. The optional [workspace](workspace.md) shows the notes alongside the documents, the checks agents use and the work in progress.

## What the next agent can use

Consider an agent checking a backup before a migration. A comparison reports missing files. The agent discovers that the comparison followed broken symbolic links in both directories. It tries comparing the links themselves and verifies that the copy matches. What should another agent find the next time it checks a backup?

- **Where to look.** A [file description](workflow.md#use-shadow-docs) helps the reader find the migration guide by searching for backup checks and broken links. The guide keeps its own format.
- **What to do.** A [runbook](knowledge.md#knowledge-and-where-it-goes) gives the comparison steps and the expected result. A linked experience entry describes the false alarm and how to recognize it. If a difficult code path explains the behavior, a mechanism can capture its entry points and a repeatable check.
- **When to check again.** The agent can [bind a claim to selected sources](source-checks.md#check-knowledge-against-project-sources), such as the comparison function. Shift can flag a changed selection. The agent runs the check again and revises the explanation if necessary. Unchanged sources alone cannot prove that the procedure still works.

**Shadow Docs** helps an agent choose a document and provides an outline on request. **Shadow Code** helps it recover the explanation behind a behavior. In the backup example, a mechanism record explains how the comparison handles links and how to verify it. A reader can ask for the code behind it. A binding can check a claim, describe a useful path to a test, or do both. Updating a path description preserves any outstanding doubts. The agent still has to judge whether it holds.

A [shared annotation](annotations.md#shared-annotations) explains why a passage matters to a procedure or a line of code. Connect them under one question if the reader could miss the relationship. Each place has its own check. A lost place stays attached until someone explicitly removes it.

The map makes these entries available to agents with access to the same working tree. They can open a relevant section without loading every past investigation or seeing the original conversation. [Helpers](workflow.md#client-profiles) can use this knowledge even when they cannot shift. A read-only helper reports findings to the main agent. A worker with edit access can update shared knowledge directly.

Recording a finding while the evidence is at hand should take less work than reconstructing it later. Refine the closest existing entry. Keep details available on demand while delivering every active user rule to its recipients.

A clean checkout should still explain how to build, use and change the project. Put shared requirements and design decisions in the project's own documentation. Keep private notes in the working tree.

## The loop

The comparison procedure may help with many migrations. “Test rollback on the fourth project” belongs to this one. The main agent keeps the next step in a short letter to itself. A **shift** gives that agent fresh context. Its records and letter help it recover its place. Before the shift it also reviews what it learned so that a useful finding can outlast the task.

Both main [support levels](../README.md#support-levels) leave routine history replacement and continuation to the host. A reminder asks the agent to save its place. It can keep working even while the host prepares a summary.

1. **Work.** The agent keeps the shared board, user decisions and any Shift case cards current. A shift can proceed without a case. The agent records [reusable procedures, pitfalls and explanations of non-obvious mechanisms](knowledge.md#knowledge-and-where-it-goes) as soon as it verifies them. When the next step or a risk would be costly to reconstruct, it starts a short [working letter](project-memory.md#board-and-project-tasks) and updates the relevant sections as work progresses. Before moving on it records the outcome and updates affected documentation. Shift watches context growth and reminds the agent when to save progress.
2. **Save progress.** At a stage boundary check the board and the letter. At the [save reminder](hints.md#the-rule) record the current result, Next, uncertainties and Hold with [`shift_record` at the current revision](record-edits.md#read-a-revision). Revise Next as work changes. The agent manages its own tasks and decides when the job is complete.
3. **Recover.** When the host installs a new history, Shift can archive a valid private letter for that chat and branch. At the next reliable delivery point it supplies current context and the matching letter, or a reminder to read the records. The first request after a replacement can precede that hook. An idle chat stays idle.
4. **Continue between stages.** If the investigation is complete and the implementation plan is clear, the agent can benefit from a fresh history. In Full + Exp on [supported clients](adapters.md#slots), it can use the same preparation and review as a wait, then submit `shift(after="continue", review="updated")` or use `no_changes_needed`. It ends the turn with one short line. Only a confirmed replacement can start the next turn. Input received during the shift takes priority and carries the letter.
5. **Wait on request.** With Full + Exp, a user who wants a fresh history can ask for a shift. The agent calls `shift(action="prepare")` alone, reviews the material, saves its letter and submits `shift(after="wait", review="updated")` or uses `review="no_changes_needed"` if only the letter changed. After acceptance it answers without calling more tools. Shift passes Hold to the host and keeps the letter for the next user input within the [history window](project-memory.md#saved-shifts).

On return, check Next against the latest user request, current board and actual results. If the user requests a specific shift and the letter is missing, stop and report the missing ID.

The digest carries reasoning, the letter gives the next step and the board sets the shared focus. When the letter names a card, the agent can reopen it with `sft case show ID --json`. [Project records and retention](records.md)

## How the model sees it

In a project with Shift enabled, a new chat receives one introduction before the project records. It explains how to avoid repeating an investigation, which records to use and how to leave a useful finding. It also gives the [shared board and working letter formats](project-memory.md#board-and-project-tasks). The main chat can request the same instructions for its current settings and support level with `shift_guide()`. This does not start a shift, resend the map or change earlier messages. Helpers get their own instructions at startup, even without tools or a project glossary.

- **Give instructions when needed.** The [shared terms](../core/src/texts/terms.ts) explain shifts, letters, Shadow Docs and Shadow Code. The introduction gives the agent its [permissions](workflow.md#client-profiles). For example, a read-only helper reports a verified finding to main instead of trying to save it. Main gets the [active knowledge placement](knowledge.md#knowledge-and-where-it-goes) and the record formats for routine work. Helpers with shared edits receive the glossary and knowledge formats. Open a [guide section](records.md) for occasional tasks such as recovering a missed shift with `shift_guide(section="flow")`. The save reminder asks the agent to save progress and keep working. An explicit shift request includes the letter checklist.
- **Use “shift” for the task transition.** The host chooses how to summarize its history. The working letter gives the agent its own recovery point.
- **What came from the mod is tagged.** The doctrine is `<shift note="…">`, what a shift hands back is `<shift id="…">` with the letter in `<letter shift="…">`, each record in `<shift-record name="…">`. The agent uses the supplied `map` and opens the board with `shift_read(name="board")`. Only actual project files use `<file path="…">`.
- **In what order.** A model reads the start of a context as a frame, the middle weakest, the end as what to do now. So a shift hands back the records first, then earlier descriptions and any configured historical letters oldest first, then the current letter last, right before the turn. A recent shift's line is its ID and description only: a column of past `wait` pulled the agent towards waiting.
- **Language.** Keep code, docs, prompts and tool descriptions in English. Write project decisions in the language the user selected.

## Out of scope

- Shift does not fold and restore arbitrary ranges of conversation.
- It does not orchestrate agents or relay messages between them.
- It does not infer decisions or lessons automatically. The first start supplies only the default language rule.

## Open questions

1. **A shared policy for recent turns.** Adapters inherit their harness's retention behavior. See [adapter slots](adapters.md#slots) before trying to standardize it.
2. **A hint outside the conversation history.** Current hints use the delivery paths in [Hints](hints.md#delivery).
