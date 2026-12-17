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
  settingsRegistry: { status: 'dev', note: 'Declarative settings registry and reorganized settings panel information architecture.' },
  executionService: { status: 'dev', note: 'Independent execution service and agent runtime module (ADR 0004 tano.execution).' },
});
// Optional env keeps the pure API usable in Node as well as Vite consumers.
export const featureChannel = resolveFeatureChannel(import.meta.env ?? {});
export const isFeatureEnabled = createFeatureGate(features, featureChannel).isEnabled;
