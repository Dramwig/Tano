# Tano Core 0.17.0

- merge: integrate the Core 0.17.0 release candidate (54932e7)
- fix(motion,workbench): prevent scale-induced layout jumps in sidebar and plan list motion (8de5b4e)
- feat(plans,native): add ICS subscriptions, Google Tasks, and Dida365/TickTick sync (52cf662)
- feat(plans,native): add multi-source calendar sync, Outlook Calendar, and home workspace aggregation (dd52a40)
- feat(workbench): add calendar tasks view, animated plan switcher, and UI polish (3b80e3f)
- feat(workbench): add calendar timeline drag-pan, viewport range highlight, and anchored quick-create (8856176)
- fix(core,workbench,ci): remediate standards audit findings across storage, mail, SSH, WCAG and workflows (ecc86dc)
- feat(workbench): reorganize settings and add selective SSH host import (a65438b)
- perf(objects): batch-read workspace objects with incremental reuse and native snapshot cache (8b8492e)
- feat(workbench): polish calendar timeline header, elastic overscroll scrollbars, and viewport indexing (de7aa86)
- fix(workbench): preserve window control and switch styling (3a54fb1)
- feat(workbench): refine calendar filters and quick creation (29333b8)
- feat(workbench): morph every calendar scale change day by day with Motion (a768de6)
- feat(workbench): morph calendar scale changes with native view transitions (400c270)
- fix(workbench): zoom calendar scales without stretching text (33cfe2f)
- feat(workbench): anchored zoom transitions between calendar scales (c7133db)
- feat(mail): add cross-provider folder tree and multi-account workflow (539ee79)
- feat(workbench): staggered page entrance motion with a settings switch (19d18eb)
- fix(workbench): calibrate light-mode raised card optics for grounded slab depth (a289bbc)
- fix(workbench): remove outer bezel rings from raised card material (d43a8c7)
- fix(mail): fix app-data account persistence and provider connection edge cases (b5efe43)
- fix(workbench): streamline Outlook OAuth account dialog and setup docs (083811d)
- fix(workbench): align inset layout sidebar geometry with continuous layout (25923d4)
- merge: integrate parallel SSH workspace, Outlook OAuth, code editor, and UI polish into dev (9877cbb)
- feat(core,workbench): integrate parallel SSH workspace, Outlook OAuth, code editor, and UI polish (a7128cb)
- chore(release): sync Core 0.16.0 into development (bab43cd)
- refactor(workbench): enforce orthogonal appearance axes and calibrate raised cards (af1bf7d)

## 仍为未完成状态的功能（未随本版本开启）

- assistantClipboardAttachments: Paste local files and images into the assistant composer.
- codeFileEditing: In-place CodeMirror editing with three-way merge for plain-text and source code files.
- desktopMailClient: Desktop native IMAP/SMTP mail client with calendar and document integration.
- markdownSpacingAutocomplete: Insert real Markdown spaces at mixed-script boundaries while editing.
- sshRemoteWorkspace: Connect to remote SSH servers to browse, preview, and edit workspaces.
