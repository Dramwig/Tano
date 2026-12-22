import {
  nativeConvertFileSrc as convertFileSrc,
  nativeSaveDialog as save,
} from '@tano.page/workbench/platform/native-bridge';
import {
  basename,
  relativeWorkspaceReference,
  resolveWorkspaceReference,
  safeRemoteImage,
} from '@tano.page/protocol';
import { workspaceInvoke as invoke } from '../workspace/distro/native';
import { resolveUnifiedMountPath } from '../workspace/mounts/unified-space-adapter';
import type { Workspace } from '@tano.page/protocol';
import type { AttachmentService } from '@tano.page/workbench/protocol-registry';

export type { AttachmentService };

export const nativeAttachments: AttachmentService = {
  imageUrl, importAttachment, exportAttachment,
  async writeSpreadsheet(workspaceId, path, bytes, expected) {
    const target = resolveUnifiedMountPath(workspaceId, path);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return invoke<string>('write_spreadsheet', { workspaceId: target.workspaceId, path: target.path, content: btoa(binary), expected });
  },
  async readAttachment(workspaceId, path) {
    const target = resolveUnifiedMountPath(workspaceId, path);
    const content = await invoke<string>('read_attachment', { workspaceId: target.workspaceId, path: target.path });
    return Uint8Array.from(atob(content), char => char.charCodeAt(0));
  },
};

export function imageUrl(
  workspace: Workspace | null,
  documentPath: string,
  reference: string,
): string | null {
  const remote = safeRemoteImage(reference);
  if (remote) return remote;
  if (!workspace) return null;
  const path = resolveWorkspaceReference(documentPath, reference);
  const file = workspace.files.find((entry) => entry.path === path && entry.kind === 'file');
  if (!file) return null;
  const target = resolveUnifiedMountPath(workspace.id, file.path);
  return `${convertFileSrc(`${target.workspaceId}/${target.path}`, 'tano-asset')}?v=${file.modified}-${file.size}`;
}

export async function importAttachment(
  workspaceId: string,
  documentPath: string,
  file: File,
  requireImage: boolean,
) {
  if (file.size > 50 * 1024 * 1024) throw new Error('附件不能超过 50 MiB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  const docTarget = resolveUnifiedMountPath(workspaceId, documentPath);
  const result = await invoke<{ path: string; name: string; image: boolean }>('import_attachment', {
    workspaceId: docTarget.workspaceId,
    name: file.name,
    content: btoa(binary),
    requireImage,
  });
  return { ...result, url: relativeWorkspaceReference(docTarget.path, result.path) };
}

export async function exportAttachment(workspaceId: string, path: string) {
  const destination = await save({ title: '导出附件副本', defaultPath: basename(path) });
  const target = resolveUnifiedMountPath(workspaceId, path);
  if (destination) await invoke('export_attachment', { workspaceId: target.workspaceId, path: target.path, destination });
}

export async function openExternalUrl(url: string) {
  await invoke('open_external_url', { url });
}

export async function openWorkspaceEntry(workspaceId: string, path: string, reveal: boolean) {
  const target = resolveUnifiedMountPath(workspaceId, path);
  await invoke('open_workspace_entry', { workspaceId: target.workspaceId, path: target.path, reveal });
}

export function workspaceEntryPath(workspaceId: string, path: string) {
  const target = resolveUnifiedMountPath(workspaceId, path);
  return invoke<string>('workspace_entry_path', { workspaceId: target.workspaceId, path: target.path });
}

export function resourceMarkdown(resource: { url: string; name: string; image: boolean }) {
  const label = resource.name.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]/g, ' ');
  return `${resource.image ? '!' : ''}[${label}](${resource.url})`;
}
