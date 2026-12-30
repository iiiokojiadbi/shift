# Prompt cache checks

- Isolated profiles
- Request comparisons

## Isolated profiles

Run `bun run test:hosts` from the checkout on Linux with Python 3.10 or newer. The [runner](../scripts/host-checks/run.py) builds the plugin once and runs installed terminals as Main and as an explicit, read-only Sub. Use `--host pi`, `--host omp`, `--host opencode`, `--host messages` or `--host codex` to focus on one client. Add `--role main` or `--role sub` for one role. A missing client or skipped native test fails the command. These installed-client checks run separately from reusable source verification.

Set the following protocol identifiers for the invocation. The loopback fixture needs no account or real credential.

| Variable | Value |
| --- | --- |
| `SHIFT_TEST_CHAT_PROTOCOL` | The protocol stem before `-completions` in the pi and OMP API name. The same stem selects the compatible SDK transport for OpenCode. |
| `SHIFT_TEST_MESSAGES_CLIENT` | The messages client executable name used by the plugin test command in [package.json](../package.json). |
| `SHIFT_TEST_MESSAGES_PROTOCOL` | The lowercase protocol name. The runner uppercases it and appends `_BASE_URL` or `_API_KEY` for the messages client. |
| `SHIFT_TEST_FIXTURE_MODEL` | Optional model label for the loopback endpoint. The default is `fixture`. |

[Profiles](../scripts/host-checks/profiles.py) live under the checkout's ignored `.host-checks/`. Disposable Git projects live under `/tmp/shift/` so clients walking parent directories cannot pick up instructions from the checkout. The runner supplies a fresh home, state directories and host settings. It removes each profile and fixture at exit. The [loopback endpoint](../scripts/host-checks/wire.py) keeps inputs in memory. The disposable profile points to a global chat with one annotation. Both roles should receive its caption once per history. The chat's board must stay out of the request. It supplies synthetic usage to trigger the client's own replacement path. Each run tests a document change, resume, a fresh map and the private letter boundary. The [App Server tests](../adapters/codex/test/native.test.ts) use the installed marketplace plugin, an external edit, and a separate server process on every resume. Main also exercises wait and continue. Sub receives a host compaction and checks that the first new request includes a file added just before replacement.

The messages transport can move `cache_control` and change a string into a one-element text block. The report identifies turns and message indexes where this happens. Only this transport gets that second comparison. A difference in text, order, tool definitions or instructions still fails.

For one optional direct pi check, build first, then run `python3 -B scripts/host-checks/run.py --direct` with the chat protocol, `SHIFT_TEST_URL` (API base), `SHIFT_TEST_MODEL` and a command-scoped `SHIFT_TEST_API_KEY` from the credential manager. The client uses a 262144-token window, a 32768-token output limit and low reasoning effort. No tools are enabled. The check looks for the shared rule in the visible final answer. It starts no fixture server and captures no outbound requests. Keep secrets out of files and command arguments.

## Request comparisons

Run these checks when the structure, order, role selection or delivery of model input changes. This includes template substitutions, injected records, tool lists and schemas, changes to earlier messages, and hooks that restore or replace history. For a literal wording change inside an existing block, check the rendered instructions and role boundaries with the [verification plan](development.md#commands). For shared code, check every host that uses it. Exercise each affected role in its own conversation.

**Preserve the request prefix within the same history.** Once a host has delivered a session block, leave it in place. Append changing values such as counts, reminders and record updates to new input. For example, when another editor renames a visible heading, append one notice and keep the original map intact.

1. **Capture four turns.** Use the candidate build in an isolated profile with a local model fixture. Capture the actual outgoing requests. Keep the model, role, permissions and settings fixed. Match tool results by call ID and exclude unrelated title and prediction requests.
2. **Verify the first request.** Check for a unique marker in the expected block and verify the role instructions. Put a second marker in a main-only rule and check that it is absent from the worker and child blocks. A shared server can ignore the role in its launch environment.
3. **Compare turns one and two.** Verify that the instructions, ordered tool definitions and any exposed cache key stay identical. The previous input must be an exact prefix of the next input, including whitespace, message order and tool results. Compare the fields as sent, without trimming or sorting.
4. **Trigger the changed code.** After turn two, edit a visible rule or mapped section externally, or trigger the substitution under test. On turn three, repeat the prefix comparison and verify the expected new value or notice in the appended input. On turn four, check the prefix again and verify that no second notice was appended. Earlier notices remain in the history.
5. **Exercise the affected history transitions.** Resume a saved conversation with its history intact and verify the same prefix. After a confirmed history replacement, check that the current role receives its permitted context once and use the first new request as the next baseline. A restart alone does not establish a new history.

Report the host, role, tested transition and result. For a mismatch, identify the first differing field. If the host itself varies a field, repeat the scenario on the previous build to isolate the cause. Fix unexpected prefix changes and add a regression test before merging. A rendered map or transcript alone cannot establish what the client sent. A stable prefix is a prerequisite for reuse. Actual cache hits require separate runtime measurements.

See [How a shift runs](architecture.md#how-a-shift-runs) for replacement outcomes and [adapter slots](adapters.md#slots) for the delivery path.
