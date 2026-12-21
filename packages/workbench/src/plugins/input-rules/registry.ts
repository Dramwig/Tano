// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import { ref, type Ref } from 'vue';
import type { PluginInputRuleDefinition } from '@tano.page/protocol';
import {
  inputRuleKey,
  resolveEditorInputRules,
  type ActiveEditorInputRule,
  type EditorInputRuleConflict,
  type ResolvedEditorInputRules,
} from '@tano.page/protocol/editor-runtime';

export const INPUT_RULES_PREFS_KEY = 'tano.editor.input-rules.v1';

export type InputRuleProviderOrigin = 'factory' | 'user' | 'workspace' | 'community';

export interface InputRuleProviderEntry {
  readonly moduleId: string;
  readonly moduleName: string;
  readonly origin: InputRuleProviderOrigin;
  readonly rules: readonly PluginInputRuleDefinition[];
}

export interface EditorInputRulesRegistry {
  readonly version: Ref<number>;
  registerProvider(entry: InputRuleProviderEntry): () => void;
  listProviders(): readonly InputRuleProviderEntry[];
  getProvider(moduleId: string): InputRuleProviderEntry | undefined;
  readStoredToggle(moduleId: string, ruleId: string): boolean | undefined;
  isRuleEnabled(moduleId: string, rule: PluginInputRuleDefinition): boolean;
  setRuleEnabled(moduleId: string, ruleId: string, enabled: boolean): void;
  resolveRules(): ResolvedEditorInputRules;
  getConflictsForModule(moduleId: string): readonly EditorInputRuleConflict[];
  onDidChange(listener: () => void): () => void;
}

interface StoredProviderRegistration {
  token: symbol;
  entry: InputRuleProviderEntry;
}

function getStorage(
  explicit?: Pick<Storage, 'getItem' | 'setItem'>,
): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  if (explicit) return explicit;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function readStoredToggles(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): Record<string, boolean> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(INPUT_RULES_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeStoredToggles(
  toggles: Record<string, boolean>,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  if (!storage) return;
  try {
    storage.setItem(INPUT_RULES_PREFS_KEY, JSON.stringify(toggles));
  } catch {
    // Ignore storage quota errors for device-local rule toggles.
  }
}

export function createEditorInputRulesRegistry(options?: {
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}): EditorInputRulesRegistry {
  const storage = getStorage(options?.storage);
  const toggles: Record<string, boolean> = readStoredToggles(storage);
  // Keep registrations per moduleId in insertion order so hot-swap (new bind before old dispose)
  // never loses the incoming provider when the predecessor disposes.
  const registrations = new Map<string, StoredProviderRegistration[]>();
  const listeners = new Set<() => void>();
  const version = ref(0);

  function notify() {
    version.value += 1;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  function activeEntryFor(moduleId: string): InputRuleProviderEntry | undefined {
    const stack = registrations.get(moduleId);
    return stack?.length ? stack[stack.length - 1]!.entry : undefined;
  }

  function listProviders(): readonly InputRuleProviderEntry[] {
    void version.value;
    const out: InputRuleProviderEntry[] = [];
    for (const stack of registrations.values()) {
      if (stack.length) out.push(stack[stack.length - 1]!.entry);
    }
    return out;
  }

  function readStoredToggle(moduleId: string, ruleId: string): boolean | undefined {
    const key = inputRuleKey(moduleId, ruleId);
    return Object.hasOwn(toggles, key) ? toggles[key] : undefined;
  }

  function isRuleEnabled(moduleId: string, rule: PluginInputRuleDefinition): boolean {
    void version.value;
    // Companion rules sharing a sibling `pairWith` rule follow the primary rule's toggle.
    const provider = activeEntryFor(moduleId);
    const primary = rule.pairWith
      ? provider?.rules.find((candidate) => candidate.id === rule.pairWith)
      : undefined;
    const effectiveRule = primary ?? rule;
    const stored = readStoredToggle(moduleId, effectiveRule.id);
    if (stored !== undefined) return stored;
    return effectiveRule.defaultEnabled !== false;
  }

  function setRuleEnabled(moduleId: string, ruleId: string, enabled: boolean): void {
    const key = inputRuleKey(moduleId, ruleId);
    if (toggles[key] === enabled) return;
    toggles[key] = enabled;
    writeStoredToggles(toggles, storage);
    notify();
  }

  function resolveRules(): ResolvedEditorInputRules {
    void version.value;
    const enabledRules: ActiveEditorInputRule[] = [];
    for (const provider of listProviders()) {
      for (const rule of provider.rules) {
        if (!isRuleEnabled(provider.moduleId, rule)) continue;
        enabledRules.push({
          ...rule,
          moduleId: provider.moduleId,
          moduleName: provider.moduleName,
        });
      }
    }
    return resolveEditorInputRules(enabledRules);
  }

  function getConflictsForModule(moduleId: string): readonly EditorInputRuleConflict[] {
    const resolved = resolveRules();
    return resolved.conflicts.filter((conflict) =>
      conflict.rules.some((participant) => participant.moduleId === moduleId),
    );
  }

  function registerProvider(entry: InputRuleProviderEntry): () => void {
    const token = Symbol(entry.moduleId);
    const normalized: InputRuleProviderEntry = Object.freeze({
      moduleId: entry.moduleId,
      moduleName: entry.moduleName || entry.moduleId,
      origin: entry.origin,
      rules: Object.freeze(entry.rules.map((rule) => Object.freeze({ ...rule }))),
    });
    const stack = registrations.get(entry.moduleId) ?? [];
    stack.push({ token, entry: normalized });
    registrations.set(entry.moduleId, stack);
    notify();

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const current = registrations.get(entry.moduleId);
      if (!current) return;
      const idx = current.findIndex((item) => item.token === token);
      if (idx === -1) return;
      current.splice(idx, 1);
      if (!current.length) registrations.delete(entry.moduleId);
      notify();
    };
  }

  return {
    version,
    registerProvider,
    listProviders,
    getProvider: (moduleId) => {
      void version.value;
      return activeEntryFor(moduleId);
    },
    readStoredToggle,
    isRuleEnabled,
    setRuleEnabled,
    resolveRules,
    getConflictsForModule,
    onDidChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const registriesByPinia = new WeakMap<Pinia, EditorInputRulesRegistry>();
let latestRegistry: EditorInputRulesRegistry | undefined;

export function registerEditorInputRulesRegistry(
  pinia: Pinia,
  registry: EditorInputRulesRegistry,
): () => void {
  registriesByPinia.set(pinia, registry);
  latestRegistry = registry;
  return () => {
    if (registriesByPinia.get(pinia) === registry) registriesByPinia.delete(pinia);
    if (latestRegistry === registry) latestRegistry = undefined;
  };
}

export function resolveEditorInputRulesRegistry(
  pinia?: Pinia | null,
): EditorInputRulesRegistry | undefined {
  if (pinia) return registriesByPinia.get(pinia);
  return latestRegistry;
}
