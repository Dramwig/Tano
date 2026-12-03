# Tano / 同页

Tano — Humans and agents, on the same page.
同页 — 人与 Agent，在同一页工作。

## Invariants

- Markdown files are the content source of truth. Never move primary content into a database or Yjs binary.
- Cache and application state belong in application data, not in the workspace. `.tano/config.json` contains only portable workspace identity.
- All Tano-owned portable data belongs under `.tano/` (objects, relations, and workspace rules). Never create platform data files or folders at the workspace root. User Markdown and attachments remain ordinary workspace files.
- An external edit must never be overwritten silently. Read/compare/write with a base hash, merge independent edits, and preserve both versions on conflict.
- File identity is independent of its path. Future collaboration rooms use workspace UUID + short file ID.
- Keep the editor, filesystem adapter, and future network sync separate.
- Do not follow symlinks outside the selected workspace.

## Licensing

- The local open-source product and public shared core use the standard Apache License 2.0 (SPDX: `Apache-2.0`), copyright 九野通衢（深圳）科技有限公司. This license choice is settled.
- This repository contains the Apache-2.0 local product and shared core. Hosted services and deployment code are outside its scope.
- Keep license files, `NOTICE`, package metadata, and bundled notices aligned with Apache-2.0 while preserving third-party license obligations. Existing published artifacts retain their accompanying licenses.
- Follow `docs/policy/license.md` for the repository scope and licensing guidance.

## Development

- Register new unfinished features as `dev` in `features.ts`; change to `stable` at launch and remove the flag after one stable release. See [docs/development/feature-gating.md](docs/development/feature-gating.md).

- Before release-related Git commits, pushes, or tag creation for any new Core or Product/cloud version, add the current release's changes to the website changelog in Tano-cloud (`apps/website/src/changelog/zh-cn.md` and `en-us.md`). Review `/zh-cn/changelog/` locally before those Git operations. This also applies to Core-only releases; record the version, date, scope and actual changes, and include the changelog update in the coordinated release commits before tagging. See [docs/release/release-automation.md](docs/release/release-automation.md). Ordinary non-release Git work does not require a release entry.

- Ordinary Git commits, pushes and merges do not require tests, builds or dependency installation; do not run them or synchronize Core solely for a Git request. During development, choose targeted local checks based on the change or explicit user instructions. Before publishing a new version, complete the full local checks and applicable platform acceptance on the final release revision, and record the commands, results and tested SHA in release evidence. GitHub Actions is manual-only for packaging, release and synchronization; never add commit/PR-triggered CI or run test suites there. See [docs/development/local-validation.md](docs/development/local-validation.md).

- `npm install`, `npm run dev` for the browser demo; `npm run desktop` for the real desktop filesystem.
- Deliver shared Core as five `@tano.page` npm packages and the `tano-native` crate, with one version and source commit; publish the complete set for a new Core release. Product-only updates reuse the pinned Core; adopting an already published Core does not republish it. Follow [docs/release/core-distribution.md](docs/release/core-distribution.md). Keep local source development available and never commit exported `.tgz` files.
- `npm run check` for TypeScript, merge/store tests, and production build.
- `npm run docs:check` to verify relative Markdown documentation links independently.
- `npm run structure:check` to enforce directory file-count ratchets and `docs/` root hygiene (included in `npm run check`; pass `-- --report` to list large files).
- `npm run test:native` for native storage tests using the release desktop configuration.
- Run `cargo fmt --manifest-path crates/tano-native/Cargo.toml` and `cargo fmt --manifest-path apps/client/src-tauri/Cargo.toml` after Rust changes.
- UI text defaults to Simplified Chinese. Clearly label browser demo storage and unimplemented network capabilities.

## Structure & Modularity

- Organize new code by vertical business domain (co-locating logic, components, tests, and an `index.ts` entry) rather than flattening into `src/` roots or oversized `components/` buckets.
- Keep normal directories at or below 15 non-test files (`npm run structure:check`). Ratcheted legacy directories in `scripts/check/check-structure.mjs` may only shrink; tighten their limits as modules are split.
- Place new docs under the appropriate `docs/` domain directory (`architecture/`, `ai/`, `plugins/`, `features/`, `development/`, `release/`, `policy/`) or `docs/i18n/`; never add loose files to `docs/` root.
- Cross-package imports must use declared package exports (never `@tano/<pkg>/src/...` or cross-workspace relative paths), verified by `npm run boundary:check`.
- Commit pure directory moves and import rewrites separately from behavioral changes so Git preserves rename history.

## Commits

- After each locally run production release, agents must automatically run `npm run cache:clean -- -Apply` once on Windows in each participating repository, without asking again. Wait until all required validation, packaging, publication or deployment, and acceptance are complete. Ordinary Git operations and local development builds do not trigger cleanup. See [local validation](docs/development/local-validation.md).
- Only clean the script's allowlisted Rust cache subdirectories and Android build intermediates. Preserve source, uncommitted work, `node_modules/`, `vendor/`, installer bundles, exported Core packages, release evidence, backups and local service state. If a build is active or a safety check fails, defer cleanup and report why; never force it. Report recycled bytes separately from reclaimed disk space. On other platforms, report that this Windows cleanup command is unavailable rather than substituting broad deletion commands.

- Follow [docs/development/branching.md](docs/development/branching.md): PRs are optional; normal pushes to `main` and `dev` are allowed without a mandatory local-test gate. Integrate ordinary work into `dev` before promoting it to `main`.
- Use `git merge --no-ff` when merging between branches, including task branches and `main`/`dev`, to preserve a merge record. Never squash/rebase long-lived branches or force-push/delete them. Version updates and hotfixes made on `main` must be merged back into `dev` the same way.

- Follow the Conventional Commit format and the examples in [CONTRIBUTING.md](CONTRIBUTING.md) for every new commit.
- Give substantial changes a body that explains the behavior, reason, and important implementation details. Keep follow-up fixes in the same logical commit before merging.
