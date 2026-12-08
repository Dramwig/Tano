// SPDX-License-Identifier: Apache-2.0
import { deadline } from '../sandbox/watchdog.js';
import { SANDBOX_LIMITS } from '../sandbox/index.js';
import { errorMessage, type ModuleScope } from '../scope.js';
import type { CapabilityBinding, CapabilityCaller, CapabilityConfig, Disposer, ModuleManifest } from '../types.js';
import type { StageIssue, StageReport } from './index.js';

export type BindingProvider = { scope?: ModuleScope; binding?: CapabilityBinding };

export interface CapabilityBindingPlan {
  readonly report: StageReport;
  readonly descriptions: readonly string[];
  assertAvailable(): void;
  probe(caller: CapabilityCaller): Promise<StageReport>;
  apply(caller: CapabilityCaller, track: (capability: string, provider: BindingProvider, withdraw: Disposer) => void): void;
}

export function planCapabilityBindings(
  manifest: ModuleManifest,
  lookup: (name: string) => BindingProvider | undefined,
): CapabilityBindingPlan {
  const errors: StageIssue[] = [];
  const warnings: StageIssue[] = [];
  const descriptions: string[] = [];
  const entries: Array<{ name: string; config: CapabilityConfig; provider: BindingProvider; binding: CapabilityBinding }> = [];
  for (const [index, { name, config }] of (manifest.requires ?? []).entries()) {
    if (config === undefined) continue;
    const location = `manifest.requires[${index}].config`;
    const provider = lookup(name);
    if (!provider) {
      errors.push({ code: 'missing_binding_provider', location, message: `No provider for configured capability "${name}"` });
      continue;
    }
    const binding = provider.binding;
    if (!binding) {
      errors.push({ code: 'unsupported_binding', location, message: `Capability "${name}" does not accept config` });
      continue;
    }
    try {
      const result = binding.validate(config, manifest);
      if (result) {
        errors.push(...result.errors);
        warnings.push(...result.warnings);
        if (result.errors.length) continue;
      }
      const lines = binding.describe(config, manifest);
      if (!Array.isArray(lines) || lines.some(line => typeof line !== 'string')) {
        throw new Error('Binding descriptions must be text');
      }
      descriptions.push(...lines);
      entries.push({ name, config, provider, binding });
    } catch (error) {
      errors.push({ code: 'invalid_binding', location, message: errorMessage(error) });
    }
  }
  function assertAvailable() {
    if (errors.length) throw new Error(errors[0].message);
    for (const { name, provider } of entries) {
      if (lookup(name) !== provider) throw new Error(`Binding provider "${name}" changed after preflight`);
    }
  }
  return {
    report: { errors, warnings },
    descriptions: Object.freeze(descriptions),
    assertAvailable,
    async probe(caller) {
      const report: { errors: StageIssue[]; warnings: StageIssue[] } = { errors: [], warnings: [] };
      for (const { name, config, binding } of entries) {
        if (!binding.probe) continue;
        try {
          assertAvailable();
          const result = await deadline(() => binding.probe!(manifest.id, config, caller),
            SANDBOX_LIMITS.probeMs, `Binding probe timed out: ${name}`, caller.signal);
          if (result) {
            report.warnings.push(...result.warnings);
            report.errors.push(...result.errors);
          }
        } catch (error) {
          report.errors.push({ code: 'binding_probe_failed', location: name, message: errorMessage(error) });
        }
        if (report.errors.length) break;
      }
      return report;
    },
    apply(caller, track) {
      assertAvailable();
      for (const { name, config, provider, binding } of entries) {
        caller.signal.throwIfAborted();
        const withdraw = binding.bind(manifest.id, config, caller);
        if (typeof withdraw !== 'function') throw new Error(`Binding "${name}" did not return a disposer`);
        track(name, provider, withdraw);
      }
    },
  };
}
