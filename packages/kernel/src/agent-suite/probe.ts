// SPDX-License-Identifier: Apache-2.0
import type { StageResult } from '../modules/index.js';
import { parseSandboxPackage } from '../modules/package.js';
import type { SandboxedModulePackage } from '../sandbox/index.js';
import type { ModuleManifest } from '../types.js';
import {
  AGENT_HARNESS, AGENT_SUITE_CONTRACT, AGENT_SUITE_ID, MODULES_CAPABILITY, REQUIRED_AGENT_TOOLS,
  type AgentHarnessDescription, type AgentSelfTestReport,
} from './contract.js';

const toolName = /^kernel_[a-z][a-z0-9_]{0,55}$/;

export function validateSuiteManifest(manifest: ModuleManifest) {
  if (manifest.id === AGENT_SUITE_ID) {
    if (manifest.domain !== 'sandboxed' || manifest.provides?.length !== 1 ||
      manifest.provides[0] !== AGENT_HARNESS || manifest.surfaces?.length ||
      !manifest.requires?.some(({ name, optional }) => name === MODULES_CAPABILITY && !optional)) {
      throw new Error('agent.suite must be a headless sandbox providing agent.harness and requiring kernel.modules');
    }
  } else if (manifest.provides?.includes(AGENT_HARNESS)) {
    throw new Error('Only agent.suite may provide agent.harness');
  }
}

export function validateDescription(input: unknown, version: string): AgentHarnessDescription {
  const description = input as Partial<AgentHarnessDescription> | undefined;
  if (description?.contract !== AGENT_SUITE_CONTRACT || description.version !== version) {
    throw new Error(`agent.harness describe() must report contract 1 and manifest version ${version}`);
  }
  if (!Array.isArray(description.promptHints) || description.promptHints.length > 16 ||
    description.promptHints.some(hint => typeof hint !== 'string' || !hint.trim() || hint.length > 2000)) {
    throw new Error('agent.harness describe() returned invalid prompt hints');
  }
  if (!Array.isArray(description.tools) || description.tools.length > 16 || description.tools.some(tool =>
    !tool || typeof tool.name !== 'string' || !toolName.test(tool.name) ||
    typeof tool.description !== 'string' || !tool.description.trim() || tool.description.length > 2500 ||
    !tool.parameters || tool.parameters.type !== 'object' || Array.isArray(tool.parameters))) {
    throw new Error('agent.harness describe() returned invalid kernel tool schemas');
  }
  const names = new Set(description.tools.map(tool => tool.name));
  if (names.size !== description.tools.length || !REQUIRED_AGENT_TOOLS.every(name => names.has(name))) {
    throw new Error('agent.harness describe() must list each required kernel tool exactly once');
  }
  return structuredClone(description) as AgentHarnessDescription;
}

export function createAgentProbe(
  source: SandboxedModulePackage,
  prepare: (pkg: SandboxedModulePackage) => Promise<StageResult>,
) {
  let read = false;
  let staging = false;
  let draft: Extract<StageResult, { ok: true }> | undefined;
  let installed = false;
  return {
    readSource(id: string) {
      if (id !== AGENT_SUITE_ID) throw new Error('The self-test must read the active agent.suite source');
      read = true;
      return source;
    },
    async stage(input: unknown): Promise<StageResult> {
      if (!read || staging) throw new Error('The self-test must read the source before staging one copy');
      staging = true;
      const pkg = parseSandboxPackage(input, source.manifest.origin === 'factory' ? 'factory' : 'user');
      const expected = { ...source, manifest: { ...source.manifest, version: pkg.manifest.version } };
      if (pkg.manifest.version === source.manifest.version || JSON.stringify(pkg) !== JSON.stringify(expected)) {
        throw new Error('The self-test draft must change only the version of the source it read');
      }
      const result = await prepare(pkg);
      if (!result.ok) throw new Error(`The self-test stage tool failed: ${result.error}`);
      draft = result;
      return result;
    },
    stagedWrite(method: string, args: readonly unknown[]) {
      if (method !== 'install') return;
      if (!draft || args[0] !== draft.draftId || installed) {
        throw new Error('The self-test must call install with the draft it just staged');
      }
      installed = true;
    },
    verify(input: unknown) {
      const report = input as Partial<AgentSelfTestReport> | undefined;
      if (!read || report?.readSource?.id !== AGENT_SUITE_ID || report.readSource.version !== source.manifest.version) {
        throw new Error('The self-test did not report reading the active agent.suite source');
      }
      if (!draft || !report.stage?.ok || report.stage.draftId !== draft.draftId || report.stage.hash !== draft.hash) {
        throw new Error('The self-test did not report the verified draft receipt');
      }
      if (!installed || report.install?.ok !== false || report.install.reason !== 'staged') {
        throw new Error('The self-test install tool did not return staged');
      }
    },
  };
}
