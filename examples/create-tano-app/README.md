# `create-tano-app` Template (ADR 0003 W6)

> SPDX-License-Identifier: Apache-2.0

A minimal, workspace-less third-party workbench application built exclusively on published `@tano.page/*` packages (`@tano.page/kernel`, `@tano.page/protocol`, `@tano.page/workbench`) — with zero dependency on `@tano.page/workspace` or `@tano.page/distro-docs`.

## Run locally

```powershell
npm install
npm run typecheck
npm run build
npm run dev
```

## Isolated tarball verification (from the Tano repository)

```powershell
npm run core:registry:prepare
npm run template:smoke
```
