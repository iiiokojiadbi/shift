# Shift over standard input and output

- Start the process
- Identify the caller
- Prepare a request
  - Reconnect in the same history
  - Read a project as a coordinator
- Replace history
- Recover from interruption

Use this interface to connect a local host to the same [tool implementations](architecture.md#core-and-adapters) as the bundled adapters. The host controls model access, permissions, history and conversation routing. The executable runs with the current user's file access. Keep both pipes private to the adapter. An agent may supply tool arguments, never a complete request.

## Start the process

For an embedded installation, run `bun run build:runtime` in the Shift checkout and ship `dist/runtime/` as a directory. It includes the CLI, archive, core and stdio host. The manifest lists every payload file and a digest of the ordered name and content hashes. Check the manifest and the protocol handshake before use. The host adapters and web application ship separately.

Run `sft-host` from the installed package on Linux, or run `bun --no-env-file --no-install /absolute/path/to/host.ts` using the package entry. Write one UTF-8 JSON object per line. Read one reply per ID. The interface opens no network listener. Close standard input when the session ends.

```json
{"version":1,"id":"ready","op":"hello"}
```

Check `result.version` and `result.capabilities` before enabling tools. Each request needs version 1 and a unique nonempty string ID. A reply carries that ID and either `result` or a diagnostic in `error`. Invalid JSON has a null ID. The process handles operations in order with room for 32 waiting requests. Control replies can arrive sooner. Keep each line under 8 MiB.

## Identify the caller

The host verifies the caller on each request. Populate `scope` from current host state. Reject a call when its role, project, device or conversation is uncertain. Close the connection on loss of access. Never expose this interface to a remote caller or let model input override these fields.

| Field | Meaning |
|---|---|
| `root` | Absolute canonical working folder. Use the project root for a project session. |
| `session` | Stable host identity. Include the instance, owner, device and session. |
| `branch` | Current conversation or branch within that session. Give a fork its own branch. |
| `role` | `main` or read-only `worker`. Use worker for native children. |
| `global` | Only for an authorized personal chat. Use the [configured memory folder](knowledge.md#share-annotations-from-a-global-chat) even when the working directory changes. |
| `explicit` | Enable explicit shifts only if the adapter can confirm replacement and implement both wait and continue. |
| `diagnostics` | Persist aggregate tool usage in the existing usage database. Omit for process-local counts. |

The last three flags default to false. The [client profile](workflow.md#client-profiles) key is `stdio`. Profile `sub` can narrow a role. Profile `off` disables all calls. Check the catalog in the active scope. Include its opaque `identity` as `scopeKey` on subsequent operations to reject a change of memory or role. Never use this identifier as permission.

In a Global chat, the `private-history` capability scopes saved shifts to the session and branch that wrote the working letter. Two chats can use the same board, cases and annotations without receiving each other's earlier letters or searching, taking or deleting each other's snapshots through the host. Retention applies to that conversation. The local owner can still inspect the shared archive with the CLI. This is a routing rule for the host. It does not restrict shell access.

Migration counts cover the entire archive. Restoring a backup with both history and letters lets the same conversation read its snapshots in the original folder. Restore leaves previous deliveries inactive. A backup without letters omits the conversation identity.

## Prepare a request

```json
{"version":1,"id":"1","op":"catalog","scope":{"root":"/project","session":"host-instance-session","branch":"1","role":"main"}}
{"version":1,"id":"2","op":"tool","name":"shift_read","args":{"name":"map"},"scope":{"root":"/project","session":"host-instance-session","branch":"1","role":"main"}}
```

- `catalog` returns the identity, role, available tools and startup state. Install each tool with its own name, description and JSON schema. An untouched project offers only main's `shift_start`. Follow the owner's request before starting.
- `context` prepares the current session block. Pass `fresh: true` at startup and after a confirmed context change. Keep the delivered block fixed during the same history. Append each `notice` and place any `recovery` before acting on new input. Prompt preparation advances the in-process change observer. Keep the prepared output through a retry. Delivery of a waiting letter requires an explicit receipt.
- `tool` runs a currently available tool. Deliver `result.text`. Refresh the catalog after startup. The optional `reading` on context and tool requests carries the current token count, window and automatic threshold. Use [the host checklist](adding-a-host.md#find-the-automatic-compaction-threshold) for the units, background preparation and unknown limits.
- The main conversation can use [shift_tasks](cases.md#work-on-a-case) through `tool`. For example, send `"name":"shift_tasks","args":{"args":["case","list"]}` with its scope. Task writes emit a `tasks` change with an opaque event ID. A disconnected write can have committed. Check the current card or idea before trying again.
- `reference` reads a shared `annotation` such as `C#1`. The reply includes its source identifier, revision, digest and text. Pass that digest as `expected` when acting on a prior decision. A mismatch stops the read. The reference grants no additional access.
- `usage` returns aggregate item counts for this scope since its observer started. The process retains up to 32 recent observers. This adapter keeps no separate transcript or activity log of reads. The archive still commits edits and delivery receipts.

### Reconnect in the same history

A restarted process can return `context.text` even with `fresh: false`. That process needs a new change observer. The conversation may still have its original instructions. Compare the returned text with what the host actually showed for the same identity and history. Keep unchanged instructions in place. Continue to handle `notice`, `waiting` and `recovery` independently.

With the `context-parts` capability, each `context.text` comes with `parts`. These offsets count UTF-16 code units in `text`, not bytes. `text.slice(0, parts.instructionsEnd)` gives the role's complete instructions. `text.slice(parts.instructionsEnd, parts.countsStart)` gives the startup records. When `parts.countsStart` is present, `text.slice(parts.countsStart)` gives the case and idea counts. Separating blank lines belong to the following part. The three slices concatenate to the exact original text. A worker has no counts. Do not look for section boundaries in user-authored text.

### Read a project as a coordinator

The `project` capability is for a trusted Global main. The adapter checks the coordinator's current role, project grant, machine and folder before reading and before returning data. Pass the Global `scope` and its `scopeKey`. Resolve `target` to a canonical project root from owner settings. Never accept that path from a tool argument. Both profiles must permit main access.

The result's `state` distinguishes `not_started`, `disabled`, `missing_archive` and `ready`. A ready report includes the current board (null when absent), open case counts and titles, [owner questions](cases.md#fields-and-comments) and the three latest shift descriptions with dates and states. Each page covers up to 20 cards and 20 questions. Pass `cases.next` as `offset` when present. To inspect a single card, pass `case` with its project-local ID instead. A missing card returns `card: null`. Reads do not start a project, open a session, offer or acknowledge a letter, or include the project transcript.

## Replace history

For an explicit shift, check that the model called the tool alone. Before submitting the tool call, persist a unique `intent` outside its arguments and include it in the request envelope. After a lost reply, use `op: "pending"` with that intent in the same scope. It returns the ID and snapshot identity of an accepted, unfinished request. If the host can prove no handoff was issued, report a failed boundary for that ID. Save the returned `pending.id`, `pending.identity` and `pending.after` with the host's conversation. Put only an opaque correlation marker in the native handoff. On confirmed replacement send `op: "boundary"` with a stable `boundary` identifier, `pending` set to that shift ID and `identity` set to its snapshot identity. Use `failed: true` only for a confirmed refusal. An unresolved result cannot authorize continuation. Before resuming use `op: "waiting"` to verify that `explicit` is still true and `waiting` and `identity` still match the saved ID and snapshot identity. After a downgrade the same main conversation can still settle an accepted shift and deliver the letter on the next input. Keep the transcript in the host. Start at most one turn for continue, giving queued input priority. Wait starts none.

For a host-initiated replacement send only the stable boundary identifier and scope. Retain any returned `snapshot` in the conversation. To recheck its current letter send `op: "native"`, `snapshot` set to the ID and `revision` set to its revision. A superseded snapshot gives no letter. A pending explicit delivery takes priority.

When `context` returns a nonempty `waiting`, send `op: "ack"` with that exact value after the matching request admits the recovery text. Recheck the branch before acknowledging. Preserve any newer delivery.

## Recover from interruption

Cancel an unsent request locally. To remove a queued request send `op: "cancel"` with its ID in `target`. A true `stopped` means the request was removed. An operation already running may commit before a disconnect. Reconnect with a fresh handshake and check the revision or saved shift before retrying. For creation use the exact preparation revision and payload so the archive can return its original receipt.

The [process tests](../adapters/npm/test/host.test.ts) interleave projects, verify role limits, stop the child and recover a letter. The [package check](../scripts/check-packed-npm.ts) checks negotiation from the unpacked artifact.
