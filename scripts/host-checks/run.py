"""Run a candidate with installed clients in disposable profiles on Linux."""

import argparse
import fcntl
import json
import os
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import termios
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from profiles import REPO, configure, profile, seed_letter, session_file, setting, write
from wire import compare, endpoint, require


class Terminal:
    def __init__(self, fd):
        self.fd = fd
        self.screen = b""

    def send(self, text):
        os.write(self.fd, text.encode())

    def wait(self, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if select.select([self.fd], [], [], 0.1)[0]:
                try:
                    chunk = os.read(self.fd, 131072)
                except OSError:
                    return
                require(chunk, "Terminal closed")
                self.screen = (self.screen + chunk)[-32768:]
                if b"\033[6n" in chunk:
                    self.send("\033[1;1R")
                if b"\033[?u" in chunk:
                    self.send("\033[?0u")

    def startup(self, host):
        self.wait(6 if host == "omp" else 4)
        for _ in range(7):
            view = re.sub(rb"\033\[[0-?]*[ -/]*[@-~]", b"", self.screen)[-1200:]
            if host == "omp" and re.search(b"Esc skip|exit setup", view):
                self.send("\033")
            elif re.search(b"trust this|trust the|trust.*folder|trust.*project|I trust|Use this API key|Press Enter to continue", view, re.I):
                self.send("\r")
            else:
                break
            self.screen = b""
            self.wait(1)

    def submit(self, text):
        self.send(text)
        self.wait(0.12)
        self.send("\r")


@contextmanager
def terminal(host, root, args, env):
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.chdir(root)
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 45, 160, 0, 0))
            os.execvpe(args[0], args, env)
        finally:
            os._exit(1)
    try:
        client = Terminal(fd)
        client.startup(host)
        yield client
    finally:
        os.close(fd)
        try:
            os.killpg(pid, signal.SIGTERM)
            for _ in range(50):
                if os.waitpid(pid, os.WNOHANG)[0]:
                    break
                time.sleep(0.04)
            else:
                os.killpg(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
        except (ProcessLookupError, ChildProcessError):
            try:
                os.waitpid(pid, os.WNOHANG)
            except ChildProcessError:
                pass


def capture(host, role, home, root, env):
    tag = uuid.uuid4().hex[:12]
    trigger = 4 if host == "opencode" else 5
    prompts = {i: tag + str(i) for i in range(1, trigger + 4)}
    model = os.environ.get("SHIFT_TEST_FIXTURE_MODEL", "fixture")
    session = log = None

    def prepare(number):
        nonlocal log
        if number == 3:
            write(root / "docs/second.md", "# Second\n\n## New topic\n\nCheck this.\n")
        if number == 4:
            log = seed_letter(root, env, host, session)

    with endpoint(model, prompts, trigger) as (url, requests):
        args = configure(host, home, root, env, model, url if host == "messages" else url + "/v1")
        if host == "opencode":
            # A private server for every turn exercises fast exit and reload.
            for number, text in prompts.items():
                prepare(number)
                command = args + (["--continue"] if session else []) + [text]
                result = subprocess.run(command, cwd=root, env=env, capture_output=True, timeout=30)
                require(result.returncode == 0, f"Run failed at turn {number}")
                match = re.search(rb'"sessionID"\s*:\s*"([^"]+)"', result.stdout)
                require(match, f"Missing session ID at turn {number}")
                current = match[1].decode()
                require(not session or current == session, "Started a new session instead of resuming")
                session = current
        else:
            for turns in (range(1, 5), range(5, trigger + 4)):
                command = args + (["--continue"] if turns.start > 1 else [])
                with terminal(host, root, command, env) as client:
                    for number in turns:
                        prepare(number)
                        client.submit(prompts[number])
                        for _ in range(60):
                            client.wait(0.15)
                            if requests and requests[-1][0] == number:
                                break
                        else:
                            raise RuntimeError(f"Missing model request at turn {number}")
                        client.wait(6 if number == trigger else 1.7)
    compare(requests, trigger, role == "main", host == "messages", log, prompts[trigger + 1])


def direct(host, role, home, root, env):
    # Only the client connects to the supplied URL. The fixture is not started.
    url = setting("URL")
    target = urlsplit(url)
    require(target.hostname and not target.username and not target.password and not target.query and
            (target.scheme == "https" or (target.scheme == "http" and target.hostname in ("localhost", "127.0.0.1"))),
            "Use an HTTPS API base URL without credentials or a loopback fixture")
    args = configure(host, home, root, env, setting("MODEL"), url, direct=True)
    agent = Path(env["PI_CODING_AGENT_DIR"])
    with terminal(host, root, args, env) as client:
        client.submit("Without using tools, reply with just the shared rule starting with Shared in the project decisions.")
        for _ in range(120):
            client.wait(1)
            try:
                rows = session_file(agent).read_text().splitlines()
            except StopIteration:
                continue
            for row in rows:
                msg = json.loads(row).get("message", {})
                if msg.get("role") == "assistant":
                    visible = "".join(part["text"] for part in msg.get("content", [])
                                      if part.get("type") == "text")
                    require(msg.get("stopReason") == "stop" and "SharedFixtureRule" in visible,
                            "Missing shared rule in final answer")
                    print("Direct client reply verified", flush=True)
                    return
        raise RuntimeError("No direct reply")


def native(role, home, root, env):
    require(shutil.which("codex"), "Missing installed client")
    # Keep the control socket below the Unix pathname limit even when
    # the physical checkout path is long.
    alias = root.parent / "homes"
    alias.symlink_to(home, target_is_directory=True)
    env["SHIFT_TEST_PROFILE_ROOT"] = str(alias)
    pattern = f"persisted {role} thread"
    if role == "main":
        pattern += "|letter on (continue|wait)$"
    result = subprocess.run(["bun", "--no-env-file", "test", "adapters/codex/test/native.test.ts", "-t", pattern],
                            cwd=REPO, env=env, capture_output=True, timeout=180)
    report = (result.stderr + result.stdout).decode(errors="replace")
    count = 3 if role == "main" else 1
    require(result.returncode == 0 and f" {count} pass" in report,
            "Native profile failed or skipped. Run the native tests for details.")
    print(f"{count} installed client checks passed", flush=True)


def cancel(number, _frame):
    signal.signal(number, signal.SIG_IGN)
    raise SystemExit(128 + number)


def main():
    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGHUP, cancel)
    hosts = ["pi", "omp", "messages", "opencode", "codex"]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", choices=hosts)
    parser.add_argument("--role", choices=["main", "sub"])
    parser.add_argument("--direct", action="store_true", help="one direct pi turn against the supplied endpoint")
    args = parser.parse_args()
    if args.direct:
        require(args.host in (None, "pi"), "Direct smoke checks use pi")
        args.host = "pi"
    for host in [args.host] if args.host else hosts:
        for name in (["MESSAGES_CLIENT", "MESSAGES_PROTOCOL"] if host == "messages"
                     else [] if host == "codex" else ["CHAT_PROTOCOL"]):
            require(re.fullmatch(r"[a-z][a-z0-9_-]*", setting(name)), f"Invalid SHIFT_TEST_{name}")
    roles = [args.role] if args.role else (["main"] if args.direct else ["main", "sub"])
    failures = []
    for host in [args.host] if args.host else hosts:
        for role in roles:
            print(host, role, end=" ... ", flush=True)
            try:
                with profile(host, role) as (home, root, env):
                    if host == "codex":
                        native(role, home, root, env)
                    elif args.direct:
                        direct(host, role, home, root, env)
                    else:
                        capture(host, role, home, root, env)
            except (RuntimeError, OSError, StopIteration, subprocess.SubprocessError) as exc:
                print("FAILED", str(exc) if isinstance(exc, RuntimeError) else exc.__class__.__name__, flush=True)
                failures.append(f"{host}/{role}")
    if failures:
        sys.exit("Failed profiles: " + ", ".join(failures))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as exc:
        sys.exit(str(exc))
