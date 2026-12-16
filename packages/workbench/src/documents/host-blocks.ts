import { shallowReactive } from 'vue';
import type { ExternalBlockContext, ExternalBlockRenderer } from '@tano.page/editor/external-decorations';
import { resolveWorkspaceReference } from '@tano.page/protocol';

/**
 * Page blocks that render live workspace content. Markdown keeps a plain link:
 *
 *   :::embed  → [任务看板](任务.table.json#看板)        live, editable table view
 *   :::button → [新增支出](收支.table.json?类型=支出)  adds a prefilled record
 *
 * The editor only receives a container; the document pane teleports real workbench
 * components into it so they keep the full injection context (store, window, runtime).
 */
export interface HostBlockSlot {
  id: number;
  element: HTMLElement;
  context: ExternalBlockContext;
}

export const isDataTableTarget = (url: string) => /\.table\.json(?:[?#]|$)/i.test(url);

const decode = (text: string) => {
  try { return decodeURIComponent(text); } catch { return text; }
};

/** Split `path?field=value&…#view` relative to the page that contains the block. */
export function parseDataTableTarget(url: string, documentPath: string) {
  const hashIndex = url.indexOf('#');
  const beforeHash = hashIndex < 0 ? url : url.slice(0, hashIndex);
  const view = hashIndex < 0 ? '' : decode(url.slice(hashIndex + 1));
  const queryIndex = beforeHash.indexOf('?');
  const reference = queryIndex < 0 ? beforeHash : beforeHash.slice(0, queryIndex);
  const values: Record<string, string> = {};
  if (queryIndex >= 0)
    for (const pair of beforeHash.slice(queryIndex + 1).split('&')) {
      if (!pair) continue;
      const separator = pair.indexOf('=');
      const key = decode((separator < 0 ? pair : pair.slice(0, separator)).replace(/\+/g, ' '));
      if (key) values[key] = decode((separator < 0 ? '' : pair.slice(separator + 1)).replace(/\+/g, ' '));
    }
  const path = resolveWorkspaceReference(documentPath, reference);
  return path ? { path, view, values } : null;
}

export function createHostBlocks() {
  const slots = shallowReactive(new Map<number, HostBlockSlot>());
  let next = 0;
  const renderer: ExternalBlockRenderer = {
    id: 'tano.data-table',
    matches: (target) => isDataTableTarget(target.url),
    mount(element, context) {
      const id = ++next;
      slots.set(id, { id, element, context });
      return {
        update: (updated) => slots.set(id, { id, element, context: updated }),
        dispose: () => slots.delete(id),
      };
    },
  };
  return { slots, renderers: [renderer] as readonly ExternalBlockRenderer[] };
}
