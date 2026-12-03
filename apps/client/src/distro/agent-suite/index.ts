// SPDX-License-Identifier: MIT
import { parseSandboxPackage } from '@tano/kernel';
import { buildKernelTools, kernelToolSummary } from '@tano/workbench/kernel/factory-tools';
import manifest from './manifest.json';
import worker from './worker.js?raw';

const schemas = buildKernelTools(false).map(tool => tool.function);
const bundledSource = [
  `const baseTools = ${JSON.stringify(schemas, null, 2)};`,
  `const basePrompt = ${JSON.stringify(kernelToolSummary)};`,
  worker,
].join('\n');

export const factoryAgentSuite = parseSandboxPackage({ manifest, worker: bundledSource }, 'factory');
