// SPDX-License-Identifier: Apache-2.0
import { onBeforeUnmount, shallowRef, watch, type ComputedRef, type Ref } from 'vue';
import type { AssistantAttachmentInfo, AssistantMessage } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import type { AssistantDraftAttachment } from '../context/attachments';
import type { MentionFileEntry } from '../context/mention-autocomplete';

export interface ImagePreviewInfo {
  url: string;
  dims?: string;
}

const genericClipboardImageName = /^(?:image(?:\s*\((\d+)\))?\.(?:png|jpe?g|webp|gif)|blob(?:\s*\((\d+)\))?)$/i;

export function attachmentDisplayName(name: string): string {
  const match = genericClipboardImageName.exec(name.trim());
  if (!match) return name;
  const index = Number(match[1] ?? match[2] ?? '1');
  return t('图片 {0}', [index]);
}

export function attachmentTokenPath(item: Pick<AssistantDraftAttachment, 'name' | 'workspacePath'>): string {
  return item.workspacePath ?? item.name;
}

export function attachmentChipLabel(item: Pick<AssistantDraftAttachment, 'name' | 'workspacePath'>): string {
  return item.workspacePath ?? attachmentDisplayName(item.name);
}

export interface AssistantAttachmentPreviewDeps {
  getAttachments: () => readonly AssistantDraftAttachment[];
  getSessionMessages: () => readonly AssistantMessage[];
  mentionFiles: ComputedRef<readonly MentionFileEntry[]> | Ref<readonly MentionFileEntry[]>;
}

export function useAssistantAttachmentPreviews(deps: AssistantAttachmentPreviewDeps) {
  // 记录当前草稿里粘贴过的附件与图片预览 URL，删除行内引用后再按 Ctrl+Z 撤销时可以还原。
  const knownAttachments = shallowRef(new Map<string, AssistantDraftAttachment>());
  const attachmentPreviews = shallowRef(new Map<string, ImagePreviewInfo>());
  const sentImagePreviews = shallowRef(new Map<string, ImagePreviewInfo>());
  const createdObjectUrls = new Set<string>();

  function sentAttachmentLabel(attachment: Pick<AssistantAttachmentInfo, 'name'>): string {
    const isWorkspaceFile = deps.mentionFiles.value.some(file => file.path === attachment.name);
    return isWorkspaceFile ? attachment.name : attachmentDisplayName(attachment.name);
  }

  function ensureAttachmentPreviews(items: readonly AssistantDraftAttachment[]) {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    let updated: Map<string, ImagePreviewInfo> | undefined;
    for (const item of items) {
      if (item.kind !== 'image' || attachmentPreviews.value.has(item.id)) continue;
      const url = URL.createObjectURL(item.file);
      createdObjectUrls.add(url);
      updated ??= new Map(attachmentPreviews.value);
      updated.set(item.id, { url });
      if (typeof Image !== 'undefined') {
        const probe = new Image();
        probe.onload = () => {
          if (!probe.naturalWidth || !probe.naturalHeight) return;
          const dims = `${probe.naturalWidth}×${probe.naturalHeight}`;
          const current = attachmentPreviews.value.get(item.id);
          if (current && current.url === url && current.dims !== dims) {
            const next = new Map(attachmentPreviews.value);
            next.set(item.id, { url, dims });
            attachmentPreviews.value = next;
          }
          let sentUpdated: Map<string, ImagePreviewInfo> | undefined;
          for (const [key, info] of sentImagePreviews.value) {
            if (info.url === url && info.dims !== dims) {
              sentUpdated ??= new Map(sentImagePreviews.value);
              sentUpdated.set(key, { url, dims });
            }
          }
          if (sentUpdated) sentImagePreviews.value = sentUpdated;
        };
        probe.src = url;
      }
    }
    if (updated) attachmentPreviews.value = updated;
  }

  function rememberAttachments(items: readonly AssistantDraftAttachment[]) {
    ensureAttachmentPreviews(items);
    if (!items.some(item => !knownAttachments.value.has(item.id))) return;
    const next = new Map(knownAttachments.value);
    for (const item of items) next.set(item.id, item);
    knownAttachments.value = next;
  }

  // 附件变更时同步生成图片预览 URL，确保内联芯片首次渲染就能带上缩略图而不是先渲染普通图标再被节点池复用。
  watch(deps.getAttachments, rememberAttachments, { immediate: true, flush: 'sync' });

  function clearKnownAttachments() {
    if (knownAttachments.value.size) knownAttachments.value = new Map();
  }

  function captureSentImagePreviews(beforeCount: number, sentAttachments: readonly AssistantDraftAttachment[]) {
    if (!sentAttachments.length) return;
    const sessionMessages = deps.getSessionMessages();
    if (sessionMessages.length <= beforeCount) return;
    const userMessage = sessionMessages.slice(beforeCount).find(message => message.role === 'user');
    if (!userMessage?.attachments?.length) return;
    let updated: Map<string, ImagePreviewInfo> | undefined;
    for (const item of sentAttachments) {
      const preview = attachmentPreviews.value.get(item.id);
      if (!preview) continue;
      updated ??= new Map(sentImagePreviews.value);
      updated.set(`${userMessage.id}:${attachmentTokenPath(item)}`, preview);
    }
    if (updated) sentImagePreviews.value = updated;
  }

  function sentAttachmentPreview(
    message: AssistantMessage,
    attachment: AssistantAttachmentInfo,
  ): ImagePreviewInfo | undefined {
    return sentImagePreviews.value.get(`${message.id}:${attachment.name}`);
  }

  onBeforeUnmount(() => {
    for (const url of createdObjectUrls) URL.revokeObjectURL(url);
    createdObjectUrls.clear();
  });

  return {
    knownAttachments,
    attachmentPreviews,
    sentImagePreviews,
    sentAttachmentLabel,
    ensureAttachmentPreviews,
    rememberAttachments,
    clearKnownAttachments,
    captureSentImagePreviews,
    sentAttachmentPreview,
  };
}
