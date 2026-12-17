/// <reference types="vite/client" />
// SPDX-License-Identifier: Apache-2.0
import {
  createFeatureGate,
  defineFeatures,
  resolveFeatureChannel,
  type FeatureChannel,
  type FeatureDefinition,
} from '@tano.page/protocol/features';

export { createFeatureGate, defineFeatures, resolveFeatureChannel };
export type { FeatureChannel, FeatureDefinition };

export const features = defineFeatures({
  assistantClipboardAttachments: { status: 'stable', note: 'Paste local files and images into the assistant composer.' },
  codeFileEditing: { status: 'stable', note: 'In-place CodeMirror editing with three-way merge for plain-text and source code files.' },
  desktopGitSync: { status: 'stable', note: 'Desktop local Git inspection and background synchronization module (tano.git).' },
  desktopMailClient: { status: 'stable', note: 'Desktop native IMAP/SMTP mail client with calendar and document integration.' },
  markdownSpacingAutocomplete: { status: 'stable', note: 'Insert real Markdown spaces at mixed-script boundaries while editing.' },
  sshRemoteWorkspace: { status: 'stable', note: 'Connect to remote SSH servers to browse, preview, and edit workspaces.' },
  workbenchUiTree: { status: 'stable', note: 'Agent UI Tree Protocol (AUTP) semantic workbench tree for built-in assistant and external harness agents.' },
  settingsRegistry: { status: 'dev', note: 'Declarative settings registry and reorganized settings panel information architecture.' },
  editorInputRules: { status: 'stable', note: 'Declarative editor.input-rules capability and factory Chinese input rules sandbox module.' },
  executionService: { status: 'dev', note: 'Independent execution service and agent runtime module (ADR 0004 tano.execution).' },
});
// Optional env keeps the pure API usable in Node as well as Vite consumers.
export const featureChannel = resolveFeatureChannel(import.meta.env ?? {});
export const isFeatureEnabled = createFeatureGate(features, featureChannel).isEnabled;
