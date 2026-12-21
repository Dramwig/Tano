// SPDX-License-Identifier: Apache-2.0
import { parseSandboxPackage } from '@tano.page/kernel';
import manifest from './manifest.json?raw';
import worker from './worker.js?raw';

export const catalogAdapter = parseSandboxPackage({ manifest: JSON.parse(manifest), worker }, 'factory');
