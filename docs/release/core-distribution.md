# Core package distribution

Tano Core is distributed as eight npm packages under the owned `@tano.page` scope
(`@tano.page/kernel`, `@tano.page/protocol`, `@tano.page/markdown`, `@tano.page/editor`,
`@tano.page/workbench`, `@tano.page/workspace`, `@tano.page/distro-docs`, and `@tano.page/mcp`)
and two Rust crates (`tano-host` and `tano-native`) published to crates.io.
`tano-host` is the minimal desktop/mobile host shell crate; `tano-native` depends on `tano-host`
and exposes optional domain capabilities via Cargo features, so crates.io publication must publish
`tano-host` before `tano-native`. During the transition window, consumers such as `Tano-cloud` may
continue using npm aliases (`@tano/workbench` -> `@tano.page/distro-docs`, etc.) via the
compatibility proxy exports.

All ten packages identify the same stable Core version and clean source commit.
The current packages distribute TypeScript/Vue sources for the consumer's
Vue/Vite/esbuild toolchain. Install TypeScript in the consumer's build toolchain
so Vue can resolve imported component prop types. The MCP package contains its
standalone CJS executable. The kernel ships compiled ESM, TypeScript declarations and source maps.
This does not change the public/private repository boundary or Apache-2.0 licensing.

## When publication is required

Core and Product have independent release versions. A production deployment does
not automatically require another Core publication:

| Change being delivered | Core action |
| --- | --- |
| Only the private cloud overlay, website, API or deployment configuration changes | Keep the existing Core version, source pin and package locks; release Product as needed |
| Shipped shared Core code, dependencies or distribution contents change | Create a new Core version and publish all eight `@tano.page/*` npm packages plus both Rust crates (`tano-host`, then `tano-native`) at that same version, even if only one package changed |
| Product adopts an already published Core version | Sync its existing registry manifest and update consumer locks; do not publish those versions again |
| Retry the same approved release or deploy an unchanged artifact | Reuse the immutable Core packages; identical publication retries may skip existing artifacts |

The release set contains eight `@tano.page/*` npm packages and two Rust crates (`tano-host`, `tano-native`). Do not mix Core versions
or publish directly from the private Product repository. Ordinary Git commits,
documentation edits and development builds do not trigger publication.

## Prepare and verify locally

Configure the publishing scope and registry in `core-distribution.json`. The
original npm workspaces remain private; only staged distribution manifests become
public. Internal Core dependencies are pinned to the same exact version.

```powershell
npm ci
npm run check
npm run test:native
npm run mcp:smoke
npm run core:export
npm run template:smoke -- artifacts/core
npm run distros:smoke -- artifacts/core
npm run cloud:compat:smoke -- artifacts/core
npm run core:registry:prepare
npm run core:registry:smoke
npm run core:publish -- --dry-run
```

The preparation command creates `artifacts/core-registry/core-registry.json`,
eight `.tgz` archives and two `.crate` archives. Cargo packages both crates together using
`crates/Cargo.lock` so it can resolve the unpublished host locally. Preparation may preview dirty
development sources, but publication rejects them. The smoke commands serve these exact
archives from a temporary local registry, install the packages in isolated directories,
verify `create-tano-app`, the `board` / `csv-viewer` reference distros, the `Tano-cloud`
dual-path compatibility/new-export builds, and exercise the shipped MCP executable.

Follow [release automation](release-automation.md) for changelog review, release
integration, local acceptance and the immutable `core-vX.Y.Z` tag. Publishing an
already validated tag into a new registry does not change that tag or its source.
Record the exact source commit and successful checks in a local evidence JSON:

```json
{
  "sourceCommit": "<full tested commit SHA>",
  "commands": [
    { "command": "npm run check", "exitCode": 0 },
    { "command": "npm run test:native", "exitCode": 0 },
    { "command": "npm run mcp:smoke", "exitCode": 0 },
    { "command": "npm run core:registry:smoke", "exitCode": 0 }
  ]
}
```

Use actual command results. Existing platform evidence can be reused only when
the tested source, dependencies and build configuration are unchanged, as defined
in [local validation](../development/local-validation.md). Keep logs and any reuse explanation
with the evidence. Tests run locally, never in GitHub Actions.

## Reuse local npm authentication

Before asking the publisher to sign in again, check the existing credentials:

```powershell
npm whoami --registry=https://registry.npmjs.org/
```

Reuse a working login for token setup. Do not run `npm login` unconditionally for
every release. The Core publisher checks `npm whoami` with its dedicated publishing
credential and calls `npm publish`; it does not force a new login. A successful identity check confirms authentication, but does not
prove package write permission or remove a publishing 2FA challenge. Reauthenticate
when the registry reports expired or invalid credentials; handle network failures
as network failures rather than assuming the user must log in again.

npm saves local authentication in the user configuration, normally
`~/.npmrc` (`$env:USERPROFILE\.npmrc` on Windows). Saving a token on disk does
not extend its server-side lifetime. Since December 2025, `npm login` issues a
two-hour session token, and publishing with that session still enforces 2FA.
This explains why another release can require browser authentication even though
the computer retained the credentials. See the
[npm session authentication announcement](https://github.blog/changelog/2025-12-09-npm-classic-tokens-revoked-session-based-auth-and-cli-token-management-now-available/).

For local publication without repeated browser prompts, the rules as of
2026-10-28 allow a granular access token with these settings:

- Limit package/scope access to the eight published `@tano.page` Core packages.
- Select read and write permission that allows direct publication, rather than
  stage-only permission, and enable **Bypass 2FA** when creating the token.
- Choose an appropriate expiry; write tokens have a maximum lifetime of 90 days.
- Keep the dedicated publishing credential outside the repository. The local
  setup below encrypts it for the current Windows user with DPAPI. Never include
  the actual value in documentation, command output, release evidence or Git.

### Set up local automatic publishing on Windows

Run this once in an interactive terminal, and again to renew an expired token:

```powershell
npm run core:auth:setup
npm run core:auth:status -- --check
```

Setup installs a pinned npm CLI under `%LOCALAPPDATA%\Tano\release-operations\npm-cli`
without changing the global npm version or project dependencies. It reuses a valid
login or opens npm's browser login, asks for the npm account password with hidden
input, and handles npm's token-creation 2FA challenge. Enter credentials only in
that local terminal or npm's browser page. The adapter uses the pinned CLI's own
authentication implementation; revalidate it when upgrading that CLI.

It creates a 90-day token limited to exactly `@tano.page/protocol`,
`@tano.page/markdown`, `@tano.page/editor`, `@tano.page/workbench`, and
`@tano.page/mcp`, with direct read-write and bypass 2FA, and no organization
administration. The encrypted value and non-secret metadata are saved in
`%LOCALAPPDATA%\Tano\release-operations\npm-publish-token.json`.
The ordinary user `.npmrc` is preserved. Renewing replaces the local encrypted
credential; revoke the previous token in npm settings if it has not expired.

`core:publish -- --apply` automatically loads this credential. Explicit
`TANO_NPM_PUBLISH_TOKEN`, `NODE_AUTH_TOKEN`, or `NPM_TOKEN` environment credentials
take precedence, in that order, for existing automation environments. npm runs
from an isolated temporary directory with a configuration containing only an
environment-variable reference, so project `.npmrc` files cannot override the
selected credential. The token is passed only to npm child processes, never to
Cargo, command arguments or the temporary file. That directory is removed on
completion or failure. Dry runs do not need this credential.

An absent, expired, or invalid credential stops the publication before any crate
or npm package is uploaded. The publisher does not fall back to a login session
and repeated browser prompts. `core:auth:status -- --check` verifies identity and
reads back the registry's token metadata to check the exact eight-package write
scope, bypass 2FA and server-side expiry, without uploading anything. Account
access changes or package policies that disallow tokens can still prevent a
publication. No extra version is published to test authentication.

The package's publishing settings must allow granular tokens. A package configured
to require 2FA and disallow tokens still requires interactive publication. Existing
session credentials do not become a granular token automatically. Token creation
or renewal can itself require interactive authentication. See
[creating access tokens](https://docs.npmjs.com/creating-and-viewing-access-tokens/)
and [package publishing authentication](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/).

For the longer-term manual release workflow, prefer
[npm trusted publishing with OIDC](https://docs.npmjs.com/trusted-publishers/): a
configured GitHub Actions workflow obtains short-lived publishing credentials
without a stored npm publishing token. npm has announced a target of January 2027
for removing direct publication from bypass-2FA granular tokens; recheck the
[announced transition](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/)
before relying on them for future releases. The current workflow still uses
`NPM_TOKEN`; OIDC requires configuring the trusted publisher and adapting the
workflow and publisher's token-based `whoami` preflight. Keep Actions manual-only
and retain all local validation and immutable-artifact requirements when migrating.

## Publish immutable packages

Reuse valid npm credentials as described above; use `npm login` only when needed.
Configure crates.io credentials separately with `cargo login` when needed. Do not
put tokens in the repository. The registry scope must belong to the publishing
account. From the clean tagged checkout, publish the prepared, validated artifacts:

```powershell
npm run core:publish -- --apply --evidence artifacts/core-registry/local-evidence.json
```

The publisher preflights every existing version before making remote changes.
Retries skip only identical versions with matching provenance/checksums; an
existing version with different contents stops publication. A partial publication
can be resumed with the same source and artifacts. Changed content needs a new
Core version. Never retarget tags or overwrite registry versions.

After all ten packages are available, attach `core-registry.json` to the Core
GitHub Release using `node scripts/core/publish-core-manifest.mjs core-vX.Y.Z`.
Create that Release from the existing immutable tag first if necessary. The
manifest upload refuses to overwrite an asset with different contents. Registry
packages are the dependency source; the small release manifest is for discovery.
Create a Core discovery Release with `gh release create core-vX.Y.Z --verify-tag
--latest=false --notes-file <release-notes-file>` so it does not replace the
official Product update Release as latest. Pushing a tag alone runs no workflow.

The smoke command records its exact manifest hash in `smoke/summary.json` under
the distribution directory. Publication verifies this receipt against the actual
artifacts, so preparing different bytes requires another local smoke run.

The manual **Publish reviewed Core packages** workflow performs packaging and
publication for an already locally validated tag. Configure `NPM_TOKEN` and
`CARGO_REGISTRY_TOKEN` in the `release-automation` environment and supply the local
evidence JSON and the matching smoke summary JSON. It runs no test suites and has
no push, tag or PR triggers. Different artifacts on another platform require new
local acceptance; the workflow refuses a smoke receipt for different bytes.

## Consume in Tano-cloud

```powershell
npm run core:sync -- --registry https://github.com/Dramwig/Tano/releases/download/core-vX.Y.Z/core-registry.json
```

The consumer verifies all ten downloaded artifacts before changing pins, installs
exact npm aliases, changes Cargo to the exact registry crate and verifies both
locks. It then stops tracking old tarballs/native snapshots while preserving local
files, and runs the cloud checks. A configuration backup is kept under the cloud
repository's ignored `artifacts/` directory. Installation failure restores the old
manifests and locks; run `npm ci` to restore node_modules after a failed install.

Git retains dependency manifests, locks, source commit and integrity hashes. A
fresh clone needs neither sibling source nor vendored tarballs for `npm ci`.
Development can still use the sibling Tano source through the existing Vite and
desktop development launchers. Old local Core exports remain development tools;
they must not replace registry pins in a published consumer.

Stopping tracking prevents future archive growth. It does not remove existing
Git history, and this migration does not rewrite that history.

### First publication of new packages

The existing package-specific token grants write access only to its named packages.
It cannot create `@tano.page/workspace` or `@tano.page/distro-docs`. At the first coordinated release, an authorized
scope maintainer must publish each **prepared registry archive for that release**
with interactive npm authentication and 2FA. Verify its version, integrity and
`tanoCore.sourceCommit` against the release manifest. Then run the credential setup
for all eight existing package names and resume the normal publisher, which checks
and skips the matching version. A placeholder at the final version would prevent
the verified archive from being published. See the credential setup above.
