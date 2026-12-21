// SPDX-License-Identifier: Apache-2.0
import { contentReferences } from '@tano.page/editor/content-references';
import { documentLinkDetails, parseDocumentMarkdown } from '@tano.page/editor/document-links';
import { referenceKey, type ReferenceTarget } from '@tano.page/protocol';
import { readHelpCompleted, recordHelpCompleted, type HelpChecklistId } from '@tano.page/workbench/help/help-checklist';
import type { Root, RootContent } from 'mdast';

export const markdownMilestones = ['heading', 'bold', 'italic', 'bullet-list', 'ordered-list', 'todo-list',
  'quote', 'code-block', 'inline-code', 'table', 'divider', 'external-link', 'image', 'footnote',
  'strikethrough', 'math', 'mermaid'] as const;

function featureCounts(tree: Root) {
  const counts = new Map<HelpChecklistId, number>();
  const add = (id: HelpChecklistId) => counts.set(id, (counts.get(id) ?? 0) + 1);
  const references = new Set<string>(), definitions = new Set<string>();
  function visit(node: Root | RootContent) {
    switch (node.type) {
      case 'heading': add('heading'); break;
      case 'strong': add('bold'); break;
      case 'emphasis': add('italic'); break;
      case 'delete': add('strikethrough'); break;
      case 'math': case 'inlineMath': if (node.value.trim()) add('math'); break;
      case 'list': add(node.ordered ? 'ordered-list' : 'bullet-list'); break;
      case 'listItem': if (typeof node.checked === 'boolean') add('todo-list'); break;
      case 'blockquote': add('quote'); break;
      case 'code':
        if (node.value.trim()) {
          add('code-block');
          if (node.lang === 'mermaid') add('mermaid');
        }
        break;
      case 'inlineCode': if (node.value.trim()) add('inline-code'); break;
      case 'table': add('table'); break;
      case 'thematicBreak': add('divider'); break;
      case 'link': if (/^https?:\/\//i.test(node.url)) add('external-link'); break;
      case 'image': if (node.url) add('image'); break;
      case 'footnoteReference': references.add(node.identifier); break;
      case 'footnoteDefinition': definitions.add(node.identifier); break;
    }
    if ('children' in node) for (const child of node.children) visit(child);
  }
  visit(tree);
  counts.set('footnote', [...references].filter(id => definitions.has(id)).length);
  return counts;
}

const snapshots = new Map<string, { counts: ReturnType<typeof featureCounts>; links: ReturnType<typeof documentLinkDetails> }>();
export function helpMarkdownSnapshot(content: string) {
  let snapshot = snapshots.get(content);
  if (!snapshot) {
    const parsed = parseDocumentMarkdown(content);
    snapshot = { counts: featureCounts(parsed.tree), links: documentLinkDetails(content, parsed) };
  }
  snapshots.delete(content);
  snapshots.set(content, snapshot);
  if (snapshots.size > 2) snapshots.delete(snapshots.keys().next().value!);
  return snapshot;
}

export function newMarkdownMilestones(before: string, after: string): HelpChecklistId[] {
  const previous = helpMarkdownSnapshot(before).counts, current = helpMarkdownSnapshot(after).counts;
  return markdownMilestones.filter(id => (current.get(id) ?? 0) > (previous.get(id) ?? 0));
}

/** Called for an accepted local edit, never for loading or receiving document content. */
export function recordHelpDocumentEdit(id: string, before: string, after: string, targets: readonly ReferenceTarget[]) {
  if (typeof window === 'undefined' || before.trim() === after.trim() || !after.trim()) return;
  recordHelpCompleted('welcome', 'empty-document');
  const completed = readHelpCompleted();
  if (markdownMilestones.some(milestone => !completed.includes(milestone))) {
    try { recordHelpCompleted(...newMarkdownMilestones(before, after)); }
    catch { /* An unfinished syntax fragment must never interrupt the editor. */ }
  }
  if (completed.includes('document')) return;
  const source = targets.find(target => target.type === 'document' && target.id === id);
  if (!source) return;
  try {
    const links = (content: string) => contentReferences(targets, new Map([[referenceKey(source), content]]),
      content => helpMarkdownSnapshot(content).links)
      .filter(edge => edge.target.type === 'document' && edge.target.id !== id && !edge.missing && !edge.archived)
      .map(edge => referenceKey(edge.target));
    const previous = new Set(links(before));
    if (links(after).some(key => !previous.has(key))) recordHelpCompleted('document');
  } catch { /* Guidance must never interrupt editing malformed or partial Markdown. */ }
}
