# `@tano.page/create-tano-app`

> SPDX-License-Identifier: Apache-2.0

Zero-dependency CLI scaffolder for creating standalone workbench applications built exclusively on `@tano.page/kernel`, `@tano.page/protocol`, and `@tano.page/workbench` (without `@tano.page/workspace` or `@tano.page/distro-docs`).

## Usage

```powershell
# From npm (once published)
npx @tano.page/create-tano-app my-app --template minimal

# From this repository
node tools/create-tano-app/bin/create-tano-app.mjs my-app --template board
```

## Available templates

- `minimal` — Minimal workspace-less workbench module (`examples/create-tano-app`)
- `board` — Kanban board reference distro (`examples/workbench-distros/board`)
- `csv-viewer` — CSV table viewer reference distro (`examples/workbench-distros/csv-viewer`)

## Packaging

```powershell
npm --prefix tools/create-tano-app test
npm --prefix tools/create-tano-app pack --dry-run
```
