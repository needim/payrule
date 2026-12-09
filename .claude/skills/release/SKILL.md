---
name: release
description: Releases payrule to npm. Gathers the facts with scripts/release/facts.ts (previous version, commits, public API diff, behaviour diff over a corpus of series), proposes a version and release notes from those facts only, checks them with scripts/release/check.ts, and after the user approves, runs the Release workflow. Use when the user asks to release, publish, cut or ship a version.
---

# Release payrule

The scripts decide what is true; you only write words and propose a version; the user decides. Never state a change, an export, a date or a number that isn't in the facts JSON.

## 1. Gather the facts

Work from an up-to-date `main` with a clean tree (`git status`, `git pull`), and make sure `pnpm check` and `pnpm coverage` pass. Then:

```bash
pnpm release:facts --out "$TMPDIR/payrule-facts.json"
```

This builds, then writes JSON with:

- `previous`: the last release (`null` before the first one).
- `commits` and `files` since then.
- `api.added`, `api.removed`, `api.changed`: exports and their declarations, from the TypeScript compiler over the previous and the new `dist/index.d.ts`.
- `behaviour.changed`: corpus series (`scripts/release/corpus.json`) whose occurrences differ between the two builds, with up to five examples each. `behaviour.errors`: series the new build throws on.
- `minimumBump`: the smallest bump the API diff allows (`initial` before the first release).

If the script fails (the tag and npm disagree, a half-finished release), stop and show the user the message; don't work around it.

## 2. Propose

Read the facts, and the diff of the files listed, only to explain them.

- **Version.** At least `minimumBump` from `previous.version`. Before 1.0, a breaking change is a minor bump. Go higher when the facts call for it: a behaviour change that users will notice in their numbers deserves at least a minor even when the API is the same; say why. For the first release, propose `0.1.0` unless the user says otherwise.
- **Notes**, in Markdown, for people who use the library:
  - A **Breaking** section when `api.removed` or `api.changed` isn't empty, naming every one of those exports in backticks, with what to change in their code.
  - A **Behaviour changes** section (that exact heading) when `behaviour.changed` isn't empty. The same differences were visible earlier as updates to `tests/__snapshots__/corpus.test.ts.snap`; `git log -p` on that file since the previous tag shows which commit moved which dates and often why. In the section: which kind of schedule gives different dates now, with one real example from the facts (`before` → `after`), and whether it fixes a bug or changes a rule on purpose. Ask the user which it is if the commits don't say.
  - **Features** and **Fixes** from `api.added` and the commits. Leave out internal work (playground, CI, tests, tooling) unless it changes what users get.
  - Put API names in backticks only when they are real exports or members; `check.ts` rejects names that neither build declares.

Write the notes to a file and check them:

```bash
pnpm release:check --facts "$TMPDIR/payrule-facts.json" --version 0.2.0 --notes "$TMPDIR/payrule-notes.md"
```

Fix whatever it reports and run it again until it passes. Don't edit the facts to make it pass.

## 3. Ask

Show the user the proposed version with the reason (the bump the facts require and why you chose this one), the notes, and the check's output. Change them as they ask, re-running the check. Publish nothing until they approve this exact version and these notes.

## 4. Publish

```bash
gh workflow run release.yml --ref main -f version=0.2.0 -f notes="$(cat "$TMPDIR/payrule-notes.md")"
```

Add `-f dry-run=true` to rehearse. The workflow builds, re-runs the facts and the check itself, publishes with npm provenance (a prerelease like `0.3.0-beta.1` goes to the `next` dist-tag), then creates the `v0.2.0` tag and GitHub Release with the notes. Follow it with `gh run watch` and report the outcome with links to the npm version and the release.

If npm publishing succeeded but the Release step failed, the facts script will refuse the next release (on npm, no tag). Create the release by hand from the same notes: `gh release create v0.2.0 --target <the published commit> --notes-file …`.
