// SPDX-License-Identifier: Apache-2.0
import { parseSandboxPackage } from '@tano/kernel';
import { buildKernelTools, kernelToolHints, kernelToolSummary } from '@tano/workbench/kernel/factory-tools';
import manifest from './manifest.json';
import worker from './worker.js?raw';

const schemas = buildKernelTools(false).map(tool => tool.function);
const toolSource = schemas.map(({ name, description, parameters }) => [
  '  {',
  `    name: ${JSON.stringify(name)},`,
  `    description: ${JSON.stringify(description)},`,
  `    parameters: ${JSON.stringify(parameters)},`,
  '  },',
].join('\n'));
const bundledSource = [
  'const baseTools = [',
  ...toolSource,
  '];',
  `const basePrompt = ${JSON.stringify([kernelToolSummary, ...kernelToolHints], null, 2)};`,
  worker,
].join('\n');

export const factoryAgentSuite = parseSandboxPackage({ manifest, worker: bundledSource }, 'factory');
