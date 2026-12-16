// SPDX-License-Identifier: Apache-2.0
import { parseSandboxPackage } from '@tano.page/kernel';
import manifest from './manifest.json?raw';
import worker from './worker.js?raw';
import html from './ui.html?raw';
import css from './ui.css?raw';
import source from './ui.js?raw';
export const factoryAgentChat = parseSandboxPackage({ manifest: JSON.parse(manifest), worker, ui: { html, css, source } }, 'factory');
