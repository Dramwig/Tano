# Tano CSV & Code Viewer — Workspace Without Markdown Distro (ADR 0003 W7)

Reference workbench distribution built on **L0 (`@tano.page/kernel`) + L1 (`@tano.page/protocol`, `@tano.page/workbench`) + L2 (`@tano.page/workspace`)**, deliberately omitting `@tano.page/distro-docs`, `tano.editor.markdown`, and `tano.objects`.

## What It Proves

- **File workspace without Markdown/Objects**: loads `tano.workspace` and a read-only CSV/code viewer (`csv.viewer`) without `tano.editor.markdown` or `tano.objects`.
- **External edit protection & conflict preservation**: uses `DemoAdapter` (`@tano.page/workspace/adapter`) base-hash conditional writes; stale writes never silently overwrite external edits and preserve both versions via a conflict copy.
- **Workspace module trust**: blocks `.tano/modules/` workspace modules when the workspace is untrusted, and activates them in the sandboxed domain once workspace trust and approval are granted.

## Commands

```bash
npm install
npm run typecheck
npm test
npm run build
```
