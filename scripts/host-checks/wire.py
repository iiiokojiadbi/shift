"""Loopback model fixture. Keep only model inputs in memory, never headers."""

import json
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


SUMMARY = """## Objective
- Retain CompactFixtureSummary
## Requirements
- (none)
## Decisions
- Keep checks
## Work State
### Completed
- Four requests
### Active
- (none)
### Blocked
- (none)
## Next Move
- Verify
## Relevant Files
- (none)
## Important Context
- (none)"""


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def messages_reply(model, text, number, full, stream):
    usage = {"input_tokens": 985000 if full else 400, "output_tokens": 5}
    message = dict(id=f"msg_{number}", role="assistant", model=model, usage=usage,
                   stop_reason=None, stop_sequence=None, content=[], type="message")
    if not stream:
        return {**message, "content": [dict(type="text", text=text)], "stop_reason": "end_turn"}
    events = [
        dict(type="message_start", message=message),
        dict(type="content_block_start", index=0, content_block=dict(type="text", text="")),
        dict(type="content_block_delta", index=0, delta=dict(type="text_delta", text=text)),
        dict(type="content_block_stop", index=0),
        dict(type="message_delta", delta=dict(stop_reason="end_turn", stop_sequence=None), usage=usage),
        dict(type="message_stop"),
    ]
    return "".join(f"event: {e['type']}\ndata: {encode(e)}\n\n" for e in events)


def chat_reply(model, text, number, full, stream):
    tokens = 124000 if full else 400
    usage = dict(prompt_tokens=tokens, completion_tokens=5, total_tokens=tokens + 5)
    answer = dict(role="assistant", content=text)
    meta = dict(id=f"fixture-{number}", model=model, created=int(time.time()))
    if not stream:
        return dict(**meta, object="chat.completion", usage=usage,
                    choices=[dict(index=0, message=answer, finish_reason="stop")])
    start = dict(index=0, delta=answer, finish_reason=None)
    end = dict(index=0, delta={}, finish_reason="stop")
    chunks = [dict(choices=[start]), dict(choices=[end], usage=usage)]
    return "".join("data: " + encode(dict(**meta, object="chat.completion.chunk", **row))
                   + "\n\n" for row in chunks) + "data: [DONE]\n\n"


@contextmanager
def endpoint(model, prompts, trigger):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, result):
            sse = isinstance(result, str)
            data = (result if sse else encode(result)).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream" if sse else "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            self.reply(dict(data=[dict(id=model, object="model", owned_by="fixture")]))

        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))) or "{}")
            if "count_tokens" in self.path:
                return self.reply(dict(input_tokens=200))
            if not req.get("messages"):
                return self.reply({})
            # User input can be followed by a custom message. Auxiliary requests
            # for titles, predictions and summaries end in their own instructions.
            tail = encode(req["messages"][-2:])
            last = encode(req["messages"][-1])
            turn = next((i for i, prompt in prompts.items() if prompt in tail), None)
            primary = turn and req.get("tools") and not any(
                hint in last for hint in ("<title-request>", "<composer-prediction>", "You MUST summarize")
            )
            if primary:
                requests.append((turn, req))
            text = SUMMARY if "You MUST summarize" in last else "Fixture reply."
            # Small worker histories can be shorter than the summary. Keep
            # enough real text to replace, even with simulated high usage.
            if primary and turn < trigger:
                text = ("The fixture contains a small document and one navigation entry. "
                        "Use its index to find both headings. Preserve the new map when "
                        f"the history changes. This concludes fixture turn {turn}.")
            answer = messages_reply if "messages" in self.path else chat_reply
            self.reply(answer(req.get("model", model), text, len(requests),
                              primary and turn == trigger, req.get("stream")))

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", requests
        finally:
            server.shutdown()
            thread.join()


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def content(messages):
    # The messages transport moves cache breakpoints and wraps a single
    # string in a text block. Keep all other fields and exact text intact.
    result = []
    for item in messages:
        if not isinstance(item, dict):
            result.append(item)
            continue
        msg = {k: v for k, v in item.items() if k != "cache_control"}
        if isinstance(msg.get("content"), list):
            blocks = content(msg["content"])
            if len(blocks) == 1 and isinstance(blocks[0], dict) and set(blocks[0]) == {"type", "text"} and blocks[0]["type"] == "text":
                msg["content"] = blocks[0]["text"]
            else:
                msg["content"] = blocks
        result.append(msg)
    return result


def compare(requests, trigger, main, messages, log, first_after):
    if log:
        entries = [json.loads(row) for row in log.read_text().splitlines()]
        boundary = next((i for i, row in enumerate(entries)
                         if row.get("type") == "compaction" or row.get("subtype") == "compact_boundary"), None)
        require(boundary is not None and first_after in encode(entries[boundary + 1:]),
                "Missing compaction followed by new input in the original session")
    turns = [i for i, _ in requests]
    require(turns == list(range(1, trigger + 4)), f"Unexpected primary requests {turns}")
    previous = None
    wrapped = []
    for number, req in requests:
        body = encode(req)
        rows = req["messages"]
        require(body.count("SharedFixtureRule") == 1, f"Turn {number} lost or duplicated shared rule")
        require(body.count("MainFixtureRule") == int(main), f"Turn {number} wrong role")
        require(body.count("ChatFixtureNote") == 1 and "C#1" in body, f"Turn {number} missing or repeated chat note")
        require("PrivateChatBoard" not in body, f"Turn {number} included the chat board")
        names = {item.get("function", item).get("name", "").removeprefix("mcp__shift__") for item in req["tools"]}
        require("shift_read" in names, f"Turn {number} missing shift_read")
        for name in ("shift_record", "shift_history"):
            require((name in names) == main, f"Turn {number} wrong access to {name}")
        if number <= trigger:
            require("PrivateFixtureLetter" not in body, "Letter delivered before replacement")
        if number == trigger + 1:
            require(len(rows) < len(previous["messages"]), "Missing history replacement")
            if not log:
                require("CompactFixtureSummary" in body, "Missing checkpoint from compaction")
            _, start, rest = body.partition("<!-- shift:docs — Shadow Docs -->")
            listing, end, _ = rest.partition("<!-- /shift:docs -->")
            require(start and end and "`second.md`" in listing, "First request after replacement has a stale map")
            previous = None
        if number > trigger:
            count = body.count("PrivateFixtureLetter")
            require(count <= int(main), f"Turn {number} unexpected or repeated letter")
            if number >= trigger + 2:
                require(count == int(main), "Missing letter on the next eligible turn")
        if previous:
            for key in ("tools", "system", "prompt_cache_key", "model"):
                require(encode(previous.get(key)) == encode(req.get(key)), f"Turn {number} changed {key}")
            old = previous["messages"]
            prefix = rows[:len(old)]
            if encode(prefix) != encode(old):
                first = next((i for i, pair in enumerate(zip(prefix, old))
                              if encode(pair[0]) != encode(pair[1])), len(prefix))
                require(messages and encode(content(prefix)) == encode(content(old)),
                        f"Turn {number} changed messages[{first}]")
                wrapped.append(f"{number}[{first}]")
            changed = "second.md" in encode(rows[len(old):])
            require(changed == (number == 3), f"Turn {number} missed or repeated change notice")
        elif number == 1:
            require("second.md" not in body, "Expected a clean map")
        previous = req
    detail = "wire prefix stable" if not wrapped else "text stable, transport wrapping at " + ", ".join(wrapped)
    print(f"{len(turns)} turns, tools and instructions stable, {detail}", flush=True)
