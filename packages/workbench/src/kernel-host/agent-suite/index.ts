// SPDX-License-Identifier: Apache-2.0
import { parseSandboxPackage } from '@tano.page/kernel';
import { buildKernelTools, kernelToolHints, seedToolHints, kernelToolSummary } from '../../kernel/tool-definitions';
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
function bundle(hints: readonly string[]) {
  const bundledSource = [
    'const baseTools = [',
    ...toolSource,
    '];',
    `const basePrompt = ${JSON.stringify([kernelToolSummary, ...hints], null, 2)};`,
    worker,
  ].join('\n');
  return parseSandboxPackage({ manifest, worker: bundledSource }, 'factory');
}

export const factoryAgentSuite = bundle(kernelToolHints);
export const seedAgentSuite = bundle(seedToolHints);
