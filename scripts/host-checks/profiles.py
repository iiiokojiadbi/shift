"""Disposable homes live in the checkout. Worktrees must not inherit its parent instructions."""

import json
import os
import signal
import subprocess
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from wire import require


REPO = Path(__file__).resolve().parents[2]
PLUGIN = REPO / "dist/plugin"
CHECKS = REPO / ".host-checks"
SCRATCH = Path("/tmp/shift")


def setting(name):
    value = os.environ.get("SHIFT_TEST_" + name)
    require(value, f"Set SHIFT_TEST_{name} to select the client protocol")
    return value


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")


def isolated(home, root, role):
    # Package runners prepend the checkout's development binaries. In
    # particular the library used for type checks also ships a terminal.
    path = os.pathsep.join(p for p in os.get_exec_path()
                           if os.path.isabs(p) and not p.endswith("/node_modules/.bin"))
    return dict(
        HOME=str(home), USERPROFILE=str(home), PATH=path,
        TERM="xterm-256color", LANG="C.UTF-8", SHELL="/bin/sh", USER="tester",
        GIT_CEILING_DIRECTORIES=str(root.parent), XDG_RUNTIME_DIR=str(root.parent),
        XDG_CONFIG_HOME=str(home / ".config"), XDG_STATE_HOME=str(home / ".local/state"),
        XDG_CACHE_HOME=str(home / ".cache"), XDG_DATA_HOME=str(home / ".local/share"),
        BROWSER="/bin/false", NO_PROXY="127.0.0.1,localhost", no_proxy="127.0.0.1,localhost",
        SHIFT_PROFILE="sub" if role == "sub" else "auto",
        SHIFT_WORKSPACE_HOME=str(home / "workspace"), SHIFT_RUNTIME_CACHE=str(home / "runtime"),
        OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_MODELS_FETCH="1",
        PI_SKIP_VERSION_CHECK="1", NO_UPDATE_NOTIFIER="1", DISABLE_AUTOUPDATER="1", DISABLE_TELEMETRY="1",
    )


def stop_daemon(directory):
    # A daemon can detach from the terminal. Identify only our own instance
    # by its private runtime directory and hold its PID through shutdown.
    if not directory.is_dir():
        return
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            fd = os.pidfd_open(int(proc.name))
        except (ProcessLookupError, PermissionError):
            continue
        try:
            if (proc / "cwd").readlink() != directory or (proc / "comm").read_text().strip() != "omp daemon":
                continue
            signal.pidfd_send_signal(fd, signal.SIGTERM)
            for _ in range(50):
                if not (proc / "cwd").exists():
                    break
                time.sleep(0.04)
            else:
                signal.pidfd_send_signal(fd, signal.SIGKILL)
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
        finally:
            os.close(fd)


@contextmanager
def profile(host, role):
    CHECKS.mkdir(mode=0o700, exist_ok=True)
    require(not CHECKS.is_symlink(), "Use a local .host-checks directory")
    SCRATCH.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=CHECKS, prefix=f"{host[:2]}-") as path, \
         tempfile.TemporaryDirectory(dir=SCRATCH, prefix="host-") as working:
        home, root = Path(path), Path(working) / "project"
        root.mkdir()
        env = isolated(home, root, role)
        subprocess.run(["git", "init", "-q"], cwd=root, env=env, check=True)
        write(root / ".gitignore", ".shift/\n")
        write(root / ".shift/settings.toml", 'schema_version = 4\n[docs]\nsources = ["docs"]\n')
        write(root / "docs/sample.md", "# Sample\n\n## Topic\n\nShared text.\n")
        put(root, env, "board", "## Goal\n\n- Check\n\n## Current focus\n\nnone\n")
        put(root, env, "decisions", "## Rules\n\n- SharedFixtureRule.\n  Permanent\n- MainFixtureRule.\n  Permanent main\n")
        if host != "codex":
            chat_fixture(home, root.parent / "chat", env)
        try:
            yield home, root, env
        finally:
            if host == "omp":
                stop_daemon(root.parent / "daemon")


def put(root, env, key, text, session=None):
    request = dict(action="working-write", changes={key: dict(text=text, revision="")})
    if session:
        request["session"] = session
    archive_request(root, env, request)


def archive_request(root, env, request):
    return subprocess.check_output(
        ["bun", "--no-env-file", str(PLUGIN / "archive/cli.mjs"), str(root / ".shift/history.db")],
        cwd=root, env=env, input=json.dumps(request).encode())


def chat_fixture(home, folder, env):
    settings = "schema_version = 4"
    write(folder / ".shift/settings.toml", settings)
    put(folder, env, "board", "PrivateChatBoard")
    fields = dict(settings=settings, id="new", places=[], detach=[], replacement="ChatFixtureNote")
    plan = json.loads(archive_request(folder, env, dict(action="annotation-preview", **fields)))
    archive_request(folder, env, dict(action="annotation-save", revision=plan["revision"], **fields))
    write(home / ".shift/global.toml", f'folder = "{folder}"\n')


def session_file(agent):
    return next((agent / "sessions").rglob("*.jsonl"))


def seed_letter(root, env, host, session=None):
    log = None
    if host in ("pi", "omp"):
        log = session_file(Path(env["PI_CODING_AGENT_DIR"]))
        header = next(row for row in map(json.loads, log.read_text().splitlines()) if row.get("type") == "session")
        session = ("omp:" if host == "omp" else "") + header["id"]
    if host == "messages":
        directory = Path(env[setting("MESSAGES_CLIENT").upper() + "_CONFIG_DIR"])
        log = next((directory / "projects").glob("*/*.jsonl"))
        session = log.stem
    require(session, "Cannot identify the fixture session")
    put(root, env, "letter", "## Where I am\n\nChecking.\n\n## Next\n\nRead.\n\n## Unverified\n\nnone\n\n## Hold\n\nPrivateFixtureLetter.", session)
    return log


def configure(host, home, root, env, model, url, direct=False):
    client = setting("MESSAGES_CLIENT") if host == "messages" else host
    name = client + "-code" if host == "messages" else host
    write(home / ".shift/clients.toml", f'[clients]\n{name} = "{env["SHIFT_PROFILE"]}"\n')
    if host == "messages":
        directory = home / ("." + client)
        key = uuid.uuid4().hex
        prefix = client.upper()
        api = setting("MESSAGES_PROTOCOL").upper()
        env[api + "_BASE_URL"] = url
        env[api + "_API_KEY"] = key
        env[prefix + "_CONFIG_DIR"] = str(directory)
        for control in ("NONESSENTIAL_TRAFFIC", "FEEDBACK_SURVEY", "TERMINAL_TITLE"):
            env[prefix + "_CODE_DISABLE_" + control] = "1"
        write(directory / ("." + client + ".json"), dict(
            hasCompletedOnboarding=True, theme="dark", projects={str(root): dict(hasTrustDialogAccepted=True)},
            customApiKeyResponses=dict(approved=[key[-20:]])))
        return [client, "--plugin-dir", str(PLUGIN), "--model", model, "--effort", "low"]
    protocol = setting("CHAT_PROTOCOL")
    env["SHIFT_TEST_API_KEY"] = setting("API_KEY") if direct else uuid.uuid4().hex
    selected = "fixture/" + model
    if host == "opencode":
        config = home / ".config/opencode"
        env["OPENCODE_CONFIG_DIR"] = str(config)
        (config / "plugins").mkdir(parents=True)
        (config / "plugins/shift").symlink_to(PLUGIN, target_is_directory=True)
        provider = dict(name="fixture", npm=f"@ai-sdk/{protocol}-compatible",
                        options=dict(baseURL=url, apiKey="{env:SHIFT_TEST_API_KEY}"),
                        models={model: dict(name="fixture", limit=dict(context=128000, output=8192))})
        write(config / "opencode.json", dict(model=selected, small_model=selected,
              provider={"fixture": provider}, enabled_providers=["fixture"]))
        return [client, "run", "--standalone", "--format", "json", "-m", selected]
    agent = home / ("." + host) / "agent"
    env["PI_CODING_AGENT_DIR"] = str(agent)
    pi = host == "pi"
    if not pi:
        env.update(OMP_CODING_AGENT_DIR=str(agent), OMP_SKIP_SETUP="1",
                   OMP_DAEMON_DIR=str(root.parent / "daemon"), OMP_DAEMON_IDLE_GRACE_MS="250")
    spec = dict(id=model, name="probe", reasoning=True, input=["text"],
                contextWindow=262144 if direct else 128000, maxTokens=32768 if direct else 8192,
                cost=dict(input=0, output=0, cacheRead=0, cacheWrite=0))
    provider = dict(baseUrl=url, api=protocol + "-completions", apiKey="$SHIFT_TEST_API_KEY" if pi else "SHIFT_TEST_API_KEY", models=[spec])
    write(agent / ("models.json" if pi else "models.yml"), dict(providers={"fixture": provider}))
    settings = dict(defaultProvider="fixture", defaultModel=model, quietStartup=True)
    if not direct:
        settings["compaction"] = dict(keepRecentTokens=16)
    write(agent / ("settings.json" if pi else "config.yml"), settings)
    args = [client, "--no-extensions", "-e", str(PLUGIN / ("index.ts" if pi else "omp.ts")),
            "--model", selected, "--thinking", "low"]
    if pi:
        args += ["--agent-dir", str(agent)]
    if direct:
        args += ["--no-tools", "--no-mcp", "--no-skills"]
    return args
