# Shift for pi and opencode

Shift lets a coding agent continue long work across context resets. The agent maintains a shared board, writes itself a letter and starts a fresh stretch with the current project records. By default it also receives nine earlier descriptions and can open retained shifts by ID.

## Install

For pi:

```sh
pi install npm:@iiiokojiadbi/shift
```

For opencode:

```sh
opencode plugin add @iiiokojiadbi/shift
```

Install Node.js 22.12 or newer. Open a session in a project and give the agent work. Use `/shift` to ask it to shift now, `/unshift` to pick up a saved shift in a new session, or `/shift-tasks` to find the optional task command.

## Project files

Shift creates commented settings in `.shift/settings.toml` and keeps current Markdown records and recent shifts in `.shift/history.db` by default. Project docs stay in their own files and appear by topic in the documentation map. For an older project, ask the agent to read `shift_guide(section="migration")`. [Records and upgrade guide](https://github.com/iiiokojiadbi/shift/blob/main/docs/records.md)

Use `sft web` for the optional local case board. A global installation of the same npm package makes the CLI available to the owner and agent.

[Project documentation](https://github.com/iiiokojiadbi/shift) · [Changelog](https://github.com/iiiokojiadbi/shift/blob/main/CHANGELOG.md)
