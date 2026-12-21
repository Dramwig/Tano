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
  strongBootstrap: { status: 'dev', note: 'Isolated seed workbench and supervised module generation (ADR 0005).' },
  sandboxProbe: { status: 'dev', note: 'Isolated ephemeral sandbox dry-run probe primitive (kernel.modules.probe / sandbox.probe).' },
  composableDistro: { status: 'dev', note: 'Device profiles, suites and first-launch composition (ADR 0005).' },
  modelGateway: { status: 'dev', note: 'Opt-in local desktop inference gateway (ADR 0005).' },
  settingsRegistry: { status: 'stable', note: 'Declarative settings registry and reorganized settings panel information architecture.' },
  executionService: { status: 'dev', note: 'Independent execution service and agent runtime module (ADR 0004 tano.execution).' },
  replaceableShell: { status: 'dev', note: 'Intent-based contribution points, shell.host capability, and replaceable shell modules (ADR 0007).' },
  terminalTabs: { status: 'dev', note: 'Desktop integrated PTY terminal tabs (tano.terminal).' },
  browserTabs: { status: 'dev', note: 'Desktop native child-webview browser tabs (tano.browser).' },
});
// Optional env keeps the pure API usable in Node as well as Vite consumers.
export const featureChannel = resolveFeatureChannel(import.meta.env ?? {});
export const isFeatureEnabled = createFeatureGate(features, featureChannel).isEnabled;
