import { serializerCtx } from '@milkdown/kit/core';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import { markdownPositionMap } from '../core/mode-selection';

export type ExternalDecorationTone = 'info' | 'accent' | 'warning' | 'danger' | 'muted';

export interface ExternalEditorDecoration {
  key: string;
  /** UTF-16 offset range in the document Markdown source. */
  from: number;
  to: number;
  tone?: ExternalDecorationTone;
  badge?: string;
  tooltip?: string;
  onClick?: () => void;
}

export interface ExternalCodeBlockRenderer {
  id?: string;
  languages: readonly string[];
  label: string;
  height?: number;
  mount(
    container: HTMLElement,
    context: {
      language: string;
      source: string;
      readonly: boolean;
      updateSource: (nextSource: string) => void;
    },
  ): {
    update(context: { language: string; source: string; readonly: boolean }): void;
    dispose(): void;
  };
}

/** A host-owned block target, e.g. `:::embed` of a data table or a `:::button` action. */
export interface ExternalBlockTarget {
  kind: 'embed' | 'button';
  url: string;
}
export interface ExternalBlockContext extends ExternalBlockTarget {
  title: string;
  readonly: boolean;
  /** Open the editor's own title/link panel for this block. */
  editLink: () => void;
}
/**
 * Lets the host render live content (data table views, action buttons) inside embed-like blocks.
 * Markdown stays a plain link, so other editors still see a readable reference.
 */
export interface ExternalBlockRenderer {
  id?: string;
  matches(target: ExternalBlockTarget): boolean;
  mount(container: HTMLElement, context: ExternalBlockContext): {
    update(context: ExternalBlockContext): void;
    dispose(): void;
  };
}

export const externalDecorationsKey = new PluginKey('tano-external-decorations');
export const codeBlockRendererSyncKey = new PluginKey<ReadonlyMap<string, number>>(
  'tano-code-block-renderer-sync',
);

export function codeBlockRendererByLanguage(
  renderers: readonly ExternalCodeBlockRenderer[] | undefined,
): Map<string, ExternalCodeBlockRenderer> {
  const map = new Map<string, ExternalCodeBlockRenderer>();
  if (!renderers?.length) return map;
  for (const renderer of renderers) {
    for (const rawLang of renderer.languages) {
      const lang = rawLang.trim().toLowerCase();
      if (lang && !map.has(lang)) map.set(lang, renderer);
    }
  }
  return map;
}

export function sameExternalCodeBlockRenderer(
  prev: ExternalCodeBlockRenderer | undefined,
  next: ExternalCodeBlockRenderer | undefined,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  if (prev.id && next.id) {
    return (
      prev.id === next.id &&
      prev.label === next.label &&
      prev.height === next.height
    );
  }
  return false;
}

export function diffCodeBlockRendererLanguages(
  previous: ReadonlyMap<string, ExternalCodeBlockRenderer>,
  next: ReadonlyMap<string, ExternalCodeBlockRenderer>,
): Set<string> {
  const affected = new Set<string>();
  const languages = new Set([...previous.keys(), ...next.keys()]);
  for (const lang of languages) {
    if (!sameExternalCodeBlockRenderer(previous.get(lang), next.get(lang))) {
      affected.add(lang);
    }
  }
  return affected;
}

export function docHasCodeBlockLanguages(
  doc: ProseMirrorNode,
  languages: ReadonlySet<string>,
): boolean {
  if (!languages.size) return false;
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === 'code_block') {
      const lang = String(node.attrs.language ?? '').trim().toLowerCase();
      if (lang && languages.has(lang)) {
        found = true;
        return false;
      }
    }
    return true;
  });
  return found;
}

/**
 * Forces ProseMirror to re-evaluate (and rebuild) only `code_block` NodeViews whose
 * language renderer changed (register, unregister, or hot-swap), without touching
 * unaffected blocks, document content, selection, or undo history.
 */
export function createCodeBlockRendererSyncPlugin() {
  return $prose(
    () =>
      new Plugin<ReadonlyMap<string, number>>({
        key: codeBlockRendererSyncKey,
        state: {
          init: () => new Map<string, number>(),
          apply(tr, prev) {
            const affected = tr.getMeta(codeBlockRendererSyncKey) as ReadonlySet<string> | undefined;
            if (!affected?.size) return prev;
            const next = new Map(prev);
            for (const lang of affected) {
              next.set(lang, (next.get(lang) ?? 0) + 1);
            }
            return next;
          },
        },
        props: {
          decorations(state) {
            const revisions = codeBlockRendererSyncKey.getState(state);
            if (!revisions?.size) return DecorationSet.empty;
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== 'code_block') return;
              const lang = String(node.attrs.language ?? '').trim().toLowerCase();
              const rev = lang ? revisions.get(lang) : undefined;
              if (rev !== undefined) {
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, {}, { tanoCodeBlockRendererRev: rev }),
                );
              }
            });
            return decorations.length ? DecorationSet.create(state.doc, decorations) : DecorationSet.empty;
          },
        },
      }),
  );
}

export function createExternalDecorationsPlugin(options: {
  getDecorations: () => readonly ExternalEditorDecoration[];
  getMarkdown: () => string;
  getFrontmatterPrefix: () => string;
}) {
  return $prose(
    (ctx) =>
      new Plugin({
        key: externalDecorationsKey,
        props: {
          handleClick(_view, _pos, event) {
            const target = event.target as HTMLElement | null;
            const hit = target?.closest?.<HTMLElement>('[data-plugin-deco-key]');
            if (!hit) return false;
            const key = hit.dataset.pluginDecoKey;
            const item = options.getDecorations().find((entry) => entry.key === key);
            if (!item?.onClick) return false;
            event.preventDefault();
            item.onClick();
            return true;
          },
          decorations(state) {
            const items = options.getDecorations();
            if (!items.length) return DecorationSet.empty;
            const markdown = options.getMarkdown();
            if (!markdown) return DecorationSet.empty;
            const serializer = ctx.get(serializerCtx);
            const prefix = options.getFrontmatterPrefix();
            const map = markdownPositionMap(state.doc, markdown, (node) => prefix + serializer(node));
            const maxPos = state.doc.content.size;
            const decorations: Decoration[] = [];
            for (const item of items) {
              const tone = item.tone ?? 'accent';
              const clampedFrom = Math.max(0, Math.min(item.from, markdown.length));
              const clampedTo = Math.max(clampedFrom, Math.min(item.to, markdown.length));
              const proseFrom = Math.max(0, Math.min(map.toProse(clampedFrom), maxPos));
              const proseTo = Math.max(proseFrom, Math.min(map.toProse(clampedTo), maxPos));
              if (proseTo > proseFrom) {
                decorations.push(
                  Decoration.inline(proseFrom, proseTo, {
                    class: `tano-plugin-deco tano-plugin-deco-${tone}${item.onClick ? ' is-clickable' : ''}`,
                    ...(item.tooltip ? { title: item.tooltip } : {}),
                    ...(item.onClick ? { 'data-plugin-deco-key': item.key } : {}),
                  }),
                );
              }
              if (item.badge) {
                const badgeText = item.badge;
                const tooltip = item.tooltip;
                const onClick = item.onClick;
                const key = item.key;
                decorations.push(
                  Decoration.widget(
                    proseTo,
                    (view) => {
                      const doc = view.dom.ownerDocument;
                      const el = doc.createElement(onClick ? 'button' : 'span');
                      if (el instanceof view.dom.ownerDocument.defaultView!.HTMLButtonElement) {
                        el.type = 'button';
                      }
                      el.className = `tano-plugin-badge tano-plugin-badge-${tone}${onClick ? ' is-clickable' : ''}`;
                      el.contentEditable = 'false';
                      el.textContent = badgeText;
                      if (tooltip) el.title = tooltip;
                      if (onClick) {
                        el.dataset.pluginDecoKey = key;
                        el.addEventListener('mousedown', (e) => e.preventDefault());
                        el.addEventListener('click', (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onClick();
                        });
                      }
                      return el;
                    },
                    { side: 1, key: `badge:${key}:${proseTo}:${badgeText}:${tone}` },
                  ),
                );
              }
            }
            return decorations.length ? DecorationSet.create(state.doc, decorations) : DecorationSet.empty;
          },
        },
      }),
  );
}
