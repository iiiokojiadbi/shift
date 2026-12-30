# Keeping project knowledge

- Knowledge and where it goes
- Write one useful thought
- Share annotations from a global chat
- Supplement an installed skill
- Check the result in a fresh chat

## Knowledge and where it goes

Use an ordinary skill for a repeatable procedure. Put the explanation a new contributor needs in the project documentation. Keep the user's instructions in [decisions](project-memory.md#decisions-glossary-and-map), local terminology in the glossary and the current objective on the board. These records belong to this project. Shift does not change shared instruction files when you save a decision.

For everything from a private reminder to a cross-file explanation, write an [annotation](annotations.md#shared-annotations). Start with the smallest useful detail. The same ID can later hold an article, links to files and checks for individual claims. You do not have to pick a category, title or template. A private TODO does not assign a task or change the case board.

## Write one useful thought

Consider a test suite that skips a check silently.

> A passing suite can skip every browser test. Check the browser setting and the number of tests that actually ran before accepting a release.

The first line lets another reader recognize the problem on the map. An optional heading and the next line can serve the same purpose in a longer article. State any conditions that matter. Include the clue that distinguishes this problem from similar failures. If you know how to check the explanation, include that too.

Point to the whole development guide with a short reason to open it. Use the exact skip condition in the test fixture as evidence. The guide keeps the instructions for installing the browser. The note explains why to check. Changing the condition will flag the claim for review. [Shadow Code](source-checks.md#bind-and-recheck-a-claim) can track a different selection for each claim.

## Share annotations from a global chat

You can plan work before a project exists. Start Shift in a dedicated folder for general conversations. In your own `~/.shift/global.toml`, name that folder with an absolute path or one starting with `~/`.

```toml
folder = "~/general/chat"
```

This file has one setting. Keep it in your home directory. Shift ignores a copy inside another project. The folder uses the ordinary project settings and archive. Open chats there to use all the usual tools. Each chat keeps its own working letter.

**All visible annotations in this folder, including existing ones, become readable by agents in every other started and enabled project using this configuration.** Review them before enabling this. Keep private details out of the text, captions and place labels. Only annotations cross over. The board, decisions, glossary, document map, working letters, cases and saved shifts stay in the chat folder.

For example, record the reason for choosing offline maps in annotation `#1`. Later, a new project can have its own `#1`. Its startup map lists the chat note as `C#1` within the usual map budget. Use `shift_read(annotation="annotations")` for the complete list and `shift_read(annotation="C#1")` for the text and places. A fresh read sees the current note. Edit it in the chat folder using its local ID. The CLI equivalents are `sft map` and `sft document C#1`. If an always-loaded file has that name, use `sft document --chat C#1` for the note. In the web workspace open the chat folder itself.

A path attached to a chat annotation belongs to the chat folder. A matching filename in a project creates no connection. [Place checks](annotations.md#visibility-and-missing-places) still apply to the whole annotation. Use `shift_read(annotation="graph", name="C#1")` or `sft annotations --graph --chat C#1` to follow its connections. Global skill additions use separate `G#` IDs.

Remove the setting to stop sharing. Changing the folder selects a different set of `C#` IDs. A missing, disabled or unreadable source supplies no notes. Existing conversations keep any text they already received.

## Supplement an installed skill

The client owns the skill catalog. Keep a procedure in an ordinary `SKILL.md` and its companion files. Shift never rewrites that package. A local addition can refer to a user skill or a project skill. For a skill the host identifies unambiguously, use a place such as `{skill:"example",section:"Checks"}`. A companion file uses a relative path, for example `{skill:"example",path:"references/tables.md"}`. A project addition stays in the current project. Check for applicable notes before following a procedure.

A global addition is an explicit choice by the owner. Use `sft skill /path/to/SKILL.md` to inspect that file's global notes. To preview an addition, put the following example in a private file and run `sft skill /path/to/SKILL.md --from input.json`. Verify the selection, then repeat with `--revision` and the returned token.

```json
{"text":"Wait for the final row count before reading a virtual table.","places":[{"section":"Browser → Tables"}]}
```

For a whole skill omit `places`. To edit the text, supply `id` (for example `G#1`), `previous` from the read and the complete new `text`. For deletion supply `id`, `previous` and `remove: true`. Preview and repeat as above. Keep all project details, task IDs, private paths, credentials and correspondence out of global notes. Review the text yourself. A format check cannot know which words are confidential.

The global store is a separate SQLite archive in the user's state directory under `shift/skills`. Project backups exclude it. A matching file is identified by its canonical location. A copy or a new installation path needs an explicit new association. A symlink to the same file is sufficient. Changing a checked passage prompts a review even if the name stays the same.

**Workspace visibility.** On Home, select **Skills** beside **Annotations**. A project note on a global skill has a local number such as `#6`. A shared note such as `G#1` appears in every project. Select either one to read its text, skill name, target and review status.

Shift remembers the installed file locally when you inspect it with `sft skill FILE`, save a global addition, attach a project note to a global skill or the client supplies a matching global addition. For an earlier installation, run `sft skill /path/to/SKILL.md` once and reload Home. The local index in `shift/skills/installations.db` stays outside project backups. The server checks the installation again before listing or opening a note. This index grants no access to agents.

**Client visibility.** Automatic delivery requires positive evidence from the client. The main session can use the prompt's visible entries in pi. OMP must also list the entry in the active skills block. Clients with an activation hook can supply a file when opening the skill. Where the client exposes only a name, a broad catalog or no usable path, Shift skips automatic delivery. The owner can inspect a specific installed file through the CLI. In a directory without a started project, the supported hosts can still show applicable global additions. The project remains untouched and has no Shift board, letter or shift cycle. Turning Shift off in a project suppresses automatic additions.

In pi and OMP the rows follow the admitted input. A project shows a short map entry per addition. Without a project the reader receives global text in batches of whole entries. Further entries stay eligible on the next input. A single note too large for the batch gets a reference to the CLI. Other clients can show the applicable text when opening the skill. The presence of a skill in a server catalog alone does not authorize a notice.

## Check the result in a fresh chat

Ask for the same job without mentioning the previous finding. Check what the agent received, which note it opened and whether it checked the test count. A successful lookup alone says nothing about the decision. If it missed the note, try the words someone facing the problem would search for in the first line. Keep details inside the note or the referenced file.
