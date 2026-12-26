// SPDX-License-Identifier: Apache-2.0
import type { Ref, WritableComputedRef } from 'vue';
import {
  fileHandlers,
  relativeWorkspaceReference,
  type AssistantSession,
  type FileEntry,
} from '@tano.page/protocol';
import { nativeAttachments } from '@tano.page/workspace/files/attachments';
import type { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { t } from '@tano.page/workbench/i18n';
import type { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import {
  assistantAttachmentBytes,
  describeAssistantAttachment,
  maxAssistantAttachments,
  type AssistantDraftAttachment,
} from '../context/attachments';

export interface AssistantAttachmentActionDeps {
  attachmentsEnabled: boolean;
  queueEnabled: boolean;
  workspace: ReturnType<typeof useWorkspaceStore>;
  runtime: ReturnType<typeof useWorkbenchRuntime>;
  opened: Ref<boolean>;
  session: Ref<AssistantSession | null>;
  attachments: WritableComputedRef<AssistantDraftAttachment[]>;
  loading: Ref<boolean>;
  applying: Ref<boolean>;
  busy: Ref<boolean>;
}

export function createAssistantAttachmentActions(deps: AssistantAttachmentActionDeps) {
  const {
    attachmentsEnabled,
    queueEnabled,
    workspace,
    runtime,
    opened,
    session,
    attachments,
    loading,
    applying,
    busy,
  } = deps;

  function addClipboardAttachments(
    pasted: readonly File[],
    fingerprints?: readonly (string | undefined)[],
    workspacePaths?: readonly (string | undefined)[],
  ): { notice: string; items: AssistantDraftAttachment[] } {
    if (!attachmentsEnabled || !workspace.workspace || loading.value || applying.value || (!queueEnabled && busy.value))
      return { notice: t('当前无法添加附件'), items: [] };
    let notice = '';
    const next = [...attachments.value];
    const items: AssistantDraftAttachment[] = [];
    let bytes = next.reduce((total, item) => total + (item.workspacePath && item.kind !== 'image' ? 0 : item.file.size), 0);
    for (const [index, file] of pasted.entries()) {
      const attachment = describeAssistantAttachment(file, fingerprints?.[index], workspacePaths?.[index]);
      if (!attachment) {
        notice ||= t('无法读取附件：{0}', [file.name]);
        continue;
      }
      // 同一张图片多次粘贴时复用已有附件，只上传一份，正文各处共享同一索引。
      const existing = attachment.kind === 'image' && attachment.fingerprint
        ? next.find(item => item.kind === 'image' && item.file.size === attachment.file.size && item.fingerprint === attachment.fingerprint)
        : undefined;
      if (existing) {
        items.push(existing);
        continue;
      }
      if (next.length >= maxAssistantAttachments) {
        notice ||= t('一次最多添加 {0} 个附件', [maxAssistantAttachments]);
        break;
      }
      if (next.some(item => item.name === attachment.name)) {
        const dot = attachment.name.lastIndexOf('.');
        const stem = dot > 0 ? attachment.name.slice(0, dot) : attachment.name;
        const ext = dot > 0 ? attachment.name.slice(dot) : '';
        let suffix = 2;
        while (next.some(item => item.name === `${stem} (${suffix})${ext}`)) suffix++;
        attachment.name = `${stem} (${suffix})${ext}`;
      }
      const countsTowardUpload = !(attachment.workspacePath && attachment.kind !== 'image');
      if (countsTowardUpload && bytes + file.size > assistantAttachmentBytes.text + assistantAttachmentBytes.media) {
        notice ||= t('附件超过大小限制：{0}', [attachment.name]);
        continue;
      }
      next.push(attachment);
      items.push(attachment);
      if (countsTowardUpload) bytes += file.size;
    }
    attachments.value = next;
    return { notice, items };
  }

  function removeAttachment(id: string) {
    if (!loading.value && !applying.value && (queueEnabled || !busy.value)) {
      attachments.value = attachments.value.filter(item => item.id !== id);
    }
  }

  async function attachWorkspaceFileWithResult(
    file: Pick<FileEntry, 'path' | 'name'>,
  ): Promise<{ attached: boolean; alreadyAttached?: boolean; item?: AssistantDraftAttachment; notice: string }> {
    const currentWorkspace = workspace.workspace;
    const targetSessionId = session.value?.id;
    if (!attachmentsEnabled || !currentWorkspace || (!queueEnabled && busy.value) || loading.value || applying.value) {
      return { attached: false, notice: t('当前无法添加附件') };
    }
    const fingerprint = `workspace:${currentWorkspace.id}:${file.path}`;
    const existing = attachments.value.find(item => item.fingerprint === fingerprint);
    if (existing) return { attached: false, alreadyAttached: true, item: existing, notice: '' };
    if (attachments.value.length >= maxAssistantAttachments) {
      return { attached: false, notice: t('一次最多添加 {0} 个附件', [maxAssistantAttachments]) };
    }
    const attachmentService = runtime.attachments
      ?? (runtime.native && runtime.adapter.mode === 'desktop' ? nativeAttachments : undefined);
    let bytes: Uint8Array | undefined;
    try {
      if (attachmentService?.readAttachment) {
        bytes = await attachmentService.readAttachment(currentWorkspace.id, file.path);
      } else if (attachmentService?.imageUrl) {
        const url = attachmentService.imageUrl(currentWorkspace, '', relativeWorkspaceReference('', file.path));
        if (!url) return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
        const response = await fetch(url);
        if (!response.ok) return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
        bytes = new Uint8Array(await response.arrayBuffer());
      } else {
        return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
      }
    } catch {
      return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
    }
    if (
      !opened.value ||
      session.value?.id !== targetSessionId ||
      (!queueEnabled && busy.value) ||
      loading.value ||
      applying.value ||
      workspace.workspace?.id !== currentWorkspace.id
    ) {
      return { attached: false, notice: '' };
    }
    const afterExisting = attachments.value.find(item => item.fingerprint === fingerprint);
    if (afterExisting) return { attached: false, alreadyAttached: true, item: afterExisting, notice: '' };
    const mime = fileHandlers.resolve(file.path).mimeType;
    const attachmentFile = new File([bytes.slice().buffer], file.name, { type: mime });
    const added = addClipboardAttachments([attachmentFile], [fingerprint], [file.path]);
    return { attached: added.items.length > 0, item: added.items[0], notice: added.notice };
  }

  async function attachWorkspaceFile(file: Pick<FileEntry, 'path' | 'name'>): Promise<boolean> {
    const result = await attachWorkspaceFileWithResult(file);
    return result.attached;
  }

  return {
    addClipboardAttachments,
    removeAttachment,
    attachWorkspaceFileWithResult,
    attachWorkspaceFile,
  };
}
