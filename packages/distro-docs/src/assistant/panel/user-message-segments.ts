// SPDX-License-Identifier: Apache-2.0
import type { AssistantAttachmentInfo, AssistantMessage, AssistantSource } from '@tano.page/protocol';
import {
  findInlineReferences,
  indexInlineTargets,
  paddedInlineRanges,
  splitInlineReferences,
  type InlineReferenceTarget,
} from '../composer/inline-references';
import type { ImagePreviewInfo } from './attachment-previews';

export type ComposerReference = InlineReferenceTarget & {
  label: string;
  path?: string;
  attaches: boolean;
  previewUrl?: string;
  dims?: string;
};

export type UserMessageSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'reference';
      targetKind: 'file' | 'plugin' | 'attachment';
      targetId: string;
      name: string;
      path?: string;
      tooltip?: string;
      previewUrl?: string;
      dims?: string;
      source?: AssistantSource;
      clickable: boolean;
    };

export interface BuildUserMessageSegmentsInput {
  message: AssistantMessage;
  sources: readonly AssistantSource[];
  sentPreviews: ReadonlyMap<string, ImagePreviewInfo>;
  composerReferenceTargets: readonly ComposerReference[];
  composerReferenceIndex: ReturnType<typeof indexInlineTargets<ComposerReference>>;
  referenceTargets: readonly { type: string; path?: string }[];
  sentAttachmentLabel: (attachment: Pick<AssistantAttachmentInfo, 'name'>) => string;
  inlineReferenceDisplayName: (text: string) => string;
  composerReferenceLabel: (target: ComposerReference) => string;
}

export function buildUserMessageSegments(input: BuildUserMessageSegmentsInput): UserMessageSegment[] {
  const {
    message,
    sources,
    sentPreviews,
    composerReferenceTargets,
    composerReferenceIndex,
    referenceTargets,
    sentAttachmentLabel,
    inlineReferenceDisplayName,
    composerReferenceLabel,
  } = input;
  const attachments = message.attachments ?? [];
  const targets: ComposerReference[] = [];
  const knownTokens = new Set<string>();
  for (const [index, attachment] of attachments.entries()) {
    const token = `@${attachment.name}`;
    if (knownTokens.has(token)) continue;
    knownTokens.add(token);
    const preview = sentPreviews.get(`${message.id}:${attachment.name}`);
    targets.push({
      kind: 'attachment',
      id: `attachment-${index}`,
      token,
      label: sentAttachmentLabel(attachment),
      path: attachment.name,
      attaches: true,
      previewUrl: preview?.url,
      dims: preview?.dims,
    });
  }
  for (const target of composerReferenceTargets) {
    if (knownTokens.has(target.token)) continue;
    knownTokens.add(target.token);
    targets.push(target);
  }
  for (const source of sources) {
    const token = `@${source.path}`;
    if (knownTokens.has(token)) continue;
    knownTokens.add(token);
    targets.push({ kind: 'file', id: source.fileId, token, label: source.path, path: source.path, attaches: true });
  }
  const index = attachments.length === 0 && targets.length === composerReferenceTargets.length
    ? composerReferenceIndex
    : indexInlineTargets(targets);
  const ranges = paddedInlineRanges(message.content, findInlineReferences(message.content, index));
  const sourceByFileId = new Map<string, AssistantSource>();
  const sourceByPath = new Map<string, AssistantSource>();
  for (const source of sources) {
    if (!sourceByFileId.has(source.fileId)) sourceByFileId.set(source.fileId, source);
    if (!sourceByPath.has(source.path)) sourceByPath.set(source.path, source);
  }
  return splitInlineReferences(message.content, ranges).map(segment => {
    if (segment.kind === 'text') return segment;
    const { target } = segment;
    const source = target.kind === 'file'
      ? (sourceByFileId.get(target.id) ?? (target.path ? sourceByPath.get(target.path) : undefined))
      : undefined;
    const name = target.kind === 'attachment' ? target.label : inlineReferenceDisplayName(segment.text);
    const workspaceRef = target.kind === 'attachment' && target.path
      ? referenceTargets.find(item => (item.type === 'document' || item.type === 'asset') && item.path === target.path)
      : undefined;
    return {
      kind: 'reference',
      targetKind: target.kind,
      targetId: target.id,
      name,
      path: target.path,
      tooltip: target.previewUrl ? undefined : composerReferenceLabel(target),
      previewUrl: target.previewUrl,
      dims: target.dims,
      source,
      clickable: target.kind === 'file' || !!target.previewUrl || !!workspaceRef,
    };
  });
}
