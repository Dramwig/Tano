// SPDX-License-Identifier: Apache-2.0
import { computed, shallowRef, type Ref } from 'vue';
import type { DataTable, FileSnapshot, Workspace, WorkspaceAdapter, WorkspaceSession } from '@tano.page/protocol';

export const TABLE_TAB_PREFIX = 'table:';
export const tableTabId = (id: string) => `${TABLE_TAB_PREFIX}${id}`;
export const isTableTab = (id: string) => id.startsWith(TABLE_TAB_PREFIX);
export const tableFileId = (id: string) => (isTableTab(id) ? id.slice(TABLE_TAB_PREFIX.length) : id);

export interface WorkspaceDataTableRecordLike {
  fileId: string;
  path: string;
  table: DataTable;
  draft: DataTable;
  snapshot: FileSnapshot;
  saving: boolean;
  error: string;
  unavailable: boolean;
  undo: { before: DataTable; after: DataTable }[];
  redo: { before: DataTable; after: DataTable }[];
}

export interface WorkspaceDataTableControllerContext {
  adapter: WorkspaceAdapter;
  workspace: () => Workspace | null;
  serial: <T>(operation: () => Promise<T>) => Promise<T>;
  refresh: () => Promise<void>;
  autoSave?: () => boolean;
}

export interface WorkspaceDataTableControllerPort {
  readonly records: Ref<WorkspaceDataTableRecordLike[]>;
  readonly errors: Ref<string[]>;
  reload(): Promise<void>;
  reset(): void;
  clearTimer(): void;
  edit(id: string, mutate: (table: DataTable) => void, recordUndo?: boolean): void;
  persistAll(): Promise<boolean>;
  create(template?: 'blank' | 'parts', source?: DataTable, parent?: string): Promise<string>;
  undo(id: string, redo?: boolean): void;
  retry(id: string): Promise<void>;
  discard(id: string): Promise<void>;
  dirty(state: WorkspaceDataTableRecordLike): boolean;
  drafts(): NonNullable<WorkspaceSession['dataTables']>;
  restore(drafts: NonNullable<WorkspaceSession['dataTables']>): Promise<void>;
}

export type WorkspaceDataTableControllerFactory = (
  context: WorkspaceDataTableControllerContext,
) => WorkspaceDataTableControllerPort;

export function createWorkspaceDataTableHost(context: WorkspaceDataTableControllerContext) {
  const active = shallowRef<WorkspaceDataTableControllerPort>();
  const records = computed<WorkspaceDataTableRecordLike[]>({
    get: () => active.value?.records.value ?? [],
    set: (next) => {
      if (active.value) active.value.records.value = next;
    },
  });
  const errors = computed<string[]>({
    get: () => active.value?.errors.value ?? [],
    set: (next) => {
      if (active.value) active.value.errors.value = next;
    },
  });

  function attach(factory: WorkspaceDataTableControllerFactory): () => Promise<void> {
    const controller = factory(context);
    active.value = controller;
    if (context.workspace()) {
      void controller.reload();
    }
    return async () => {
      try {
        await controller.persistAll();
      } finally {
        controller.reset();
        if (active.value === controller) {
          active.value = undefined;
        }
      }
    };
  }

  return {
    records,
    errors,
    attach,
    reload: () => (active.value ? active.value.reload() : Promise.resolve()),
    reset: () => active.value?.reset(),
    clearTimer: () => active.value?.clearTimer(),
    edit: (id: string, mutate: (table: DataTable) => void, recordUndo?: boolean) =>
      active.value?.edit(id, mutate, recordUndo),
    persistAll: () => (active.value ? active.value.persistAll() : Promise.resolve(true)),
    create: (template?: 'blank' | 'parts', source?: DataTable, parent?: string) =>
      active.value
        ? active.value.create(template, source, parent)
        : Promise.reject(new Error('数据表模块未启用')),
    undo: (id: string, redo?: boolean) => active.value?.undo(id, redo),
    retry: (id: string) => (active.value ? active.value.retry(id) : Promise.resolve()),
    discard: (id: string) => (active.value ? active.value.discard(id) : Promise.resolve()),
    dirty: (state: WorkspaceDataTableRecordLike) => (active.value ? active.value.dirty(state) : false),
    drafts: () => (active.value ? active.value.drafts() : []),
    restore: (drafts: NonNullable<WorkspaceSession['dataTables']>) =>
      active.value ? active.value.restore(drafts) : Promise.resolve(),
  };
}

export type WorkspaceDataTableHost = ReturnType<typeof createWorkspaceDataTableHost>;
