---
description: Read before each release to prepare the shared changelog, verify and publish npm artifacts, and publish the GitHub release notes.
---

# Shift releases

<!-- toc -->
- Prepare the release
- Write the changelog
- Publish the npm release
- Publish the GitHub release
- Marketplace catalogs
<!-- /toc -->

One release of `@iiiokojiadbi/shift` serves Codex, Claude Code, pi and opencode. The checkout marketplace indexes remain available for development and historical installs.

## Prepare the release
<!-- shift:summary Align versions and platform aliases, then verify the release candidate. -->

1. Set the same version in [the npm manifest](../adapters/npm/package.json), [the Claude Code manifest](../adapters/claude-code/.claude-plugin/plugin.json) and [the Codex manifest](../adapters/codex/plugin/.codex-plugin/plugin.json). Update all five pinned platform aliases in the npm manifest.
2. Write the [changelog entry](#write-the-changelog) and run `bun run build:codex`. Commit the version bump, changelog and generated runtime together. Use a clean release commit on `origin/main`.
3. Run `bun run release:npm` from that commit. The dry run runs `check`, `typecheck`, `test` and `validate`, stages the main and five platform tarballs, runs `scripts/check-packed-npm.ts` and checks the registry. It uploads nothing. Staging records the commit as `gitHead` in all six packages.
4. Run `bun run pack:npm /tmp/shift/<new-directory>` to keep local tarballs for host verification. This command also works with uncommitted changes for local review. Before publishing, verify the main tarball built from the clean release commit in isolated profiles of all four hosts. The package root contains both manifests and the pi and opencode entry points. Claude Code uses `hooks/` and Codex uses `codex/hooks/` and `codex/skills/`.

## Write the changelog
<!-- shift:summary Describe user-visible changes and flag any required upgrade steps. -->

Keep one entry per version in [CHANGELOG.md](../CHANGELOG.md), newest first, shared by all four hosts. Summarize changes since the previous release by their effect on users. Name the affected host when a change is host-specific. Use headings such as **Added**, **Changed** and **Fixed** where they fit. Keep internal commits in Git history.

If existing users need to take an upgrade step, put an **Upgrade note** first. Name the affected users, state the action and link to the instructions.

## Publish the npm release
<!-- shift:summary Publish and verify the platform archives, main package and npm tag. -->

With the owner's approval, run `bun run release:npm --publish`. Add `--otp <code>` when npm asks for it. The [release script](../scripts/release-npm.ts) requires an unchanged clean checkout on `origin/main`. It checks the local and remote release tag, uploads missing platform versions under their platform tags and verifies their registry integrity and `gitHead`. It then publishes the main tarball under `latest` and tags the verified commit `shift-npm--v<version>`.

If the registry is still processing an upload, check visibility before retrying from the same commit. The gate checks existing artifacts against that commit and reuses matching uploads.

Update isolated installs before asking users to restart. For pi, run `pi update npm:@iiiokojiadbi/shift`. For opencode, run `opencode plugin update` and restart its server to load the new generation. If the registry is still processing, `opencode plugin check` shows when the release is visible. See the README for [Codex](../README.md#codex) and [Claude Code](../README.md#claude-code) updates.

## Publish the GitHub release
<!-- shift:summary Point the release tag at the verified commit and attach its changelog notes. -->

After verification, publish the shared GitHub Release under `shift--v<version>` on the same release commit. The npm gate creates only `shift-npm--v<version>`.

Copy the matching changelog entry into `/tmp/shift/release-notes.md`. Keep the same text and convert repository-relative links in that copy to absolute GitHub URLs pinned to the GitHub release tag. Preserve section anchors. For example, `README.md#codex` becomes `https://github.com/iiiokojiadbi/shift/blob/shift--v<version>/README.md#codex` with the actual version.

Run this from the verified release checkout when the GitHub tag is new.

```sh
version=$(bun -p 'require("./adapters/npm/package.json").version')
release_commit=$(git rev-parse HEAD)
release_tag="shift--v$version"
gh release create "$release_tag" --target "$release_commit" --title "$version" --notes-file /tmp/shift/release-notes.md
```

On a retry, check that the remote tag resolves to `$release_commit`. Run `git ls-remote --tags origin "refs/tags/$release_tag" "refs/tags/$release_tag^{}"` and use the peeled commit for an annotated tag. If the tag matches and the GitHub Release is missing, use `--verify-tag` in place of `--target "$release_commit"`. If the GitHub Release already exists, verify its notes.

## Marketplace catalogs
<!-- shift:summary Check how both host catalogs resolve the published npm package. -->

The separate `iiiokojiadbi/agent-plugins` repository serves both catalogs. It contains only catalog data. Codex clones repository refs during marketplace add, so an orphan branch in the Shift repository would still expose the repository's large source history. Keep the Codex catalog at `.agents/plugins/marketplace.json` in the separate repository with `name` set to `shift`. Keep the Claude Code catalog at `.claude-plugin/marketplace.json` with its existing `iiiokojiadbi` name and owner. Use the following source for the `shift` entry in both catalogs.

```json
{
  "source": "npm",
  "package": "@iiiokojiadbi/shift"
}
```

Omit a version so the host follows `latest`. Change the public catalog entries after the first unified release has passed isolated verification. Subsequent releases require no catalog change. The [installation instructions](../README.md#codex) cover the one-time Codex source migration and the project task launcher refresh. For Claude Code, refresh the marketplace and plugin, then restart.
