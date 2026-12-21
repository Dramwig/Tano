// SPDX-License-Identifier: Apache-2.0
import { watch } from 'vue';
import { recommendedModulesPath, type Workspace, type WorkspaceAdapter } from '@tano.page/protocol';
import { suggestModules, type CompositionSession } from '@tano.page/workbench/distro/composition';

const limit = 16 * 1024;

export function parseRecommendations(text: string): { modules: string[]; reason: string } | undefined {
  if (new TextEncoder().encode(text).length > limit) return;
  let data;
  try { data = JSON.parse(text); } catch { return; }
  if (!data || Object.keys(data).some(key => key !== 'modules' && key !== 'reason')) return;
  const { modules, reason = '' } = data;
  if (!Array.isArray(modules) || modules.length > 50 || new Set(modules).size !== modules.length ||
      modules.some(id => typeof id !== 'string' || id.length > 128 ||
        !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/.test(id)) ||
      typeof reason !== 'string' || reason.length > 500 || /[\p{Cc}\p{Cf}]/u.test(reason)) return;
  return { modules, reason };
}

export function watchRecommendations(
  session: CompositionSession, current: () => Workspace | null, adapter: Pick<WorkspaceAdapter, 'read'>,
  show = suggestModules,
) {
  return watch(() => {
    const workspace = current();
    const file = workspace?.files.find(f => f.path === recommendedModulesPath);
    if (!workspace?.id || !file || file.kind !== 'file' || !(file.size >= 0 && file.size <= limit)) return;
    return JSON.stringify([workspace.id, workspace.path, file.id, file.size, file.modified, file.contentHash, session.enabled]);
  }, async (key, _, onCleanup) => {
    const workspace = current();
    if (!key || !workspace) return;
    let cancelled = false;
    let close: (() => void) | undefined;
    onCleanup(() => { cancelled = true; close?.(); });
    const storageKey = 'tano:ignored-recommendation:' + workspace.id;
    try {
      const { content } = await adapter.read(recommendedModulesPath);
      const rule = parseRecommendations(content);
      if (!rule || cancelled) return;
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))))
        .map(byte => byte.toString(16).padStart(2, '0')).join('');
      if (cancelled || workspace.id !== current()?.id || workspace.path !== current()?.path) return;
      try { if (localStorage.getItem(storageKey) === hash) return; } catch { /* Storage may be disabled. */ }
      close = show(session, rule.modules, rule.reason, () => {
        if (!cancelled) localStorage.setItem(storageKey, hash);
      });
    } catch { /* Missing, unreadable or changed optional rules never prevent opening a workspace. */ }
  }, { immediate: true });
}
