import { computed, onScopeDispose, ref, shallowRef, type Ref } from 'vue';
import { contentReferences, referenceContext } from '@tano.page/editor/content-references';
import type { WorkspaceCapabilities } from '@tano.page/editor/runtime';
import {
  assetTargets,
  coreRelationTypes,
  documentTargets,
  FileRegistry,
  isMarkdown,
  isWorkspaceInternalPath,
  newShortId,
  objectDirectory,
  objectTypeRegistry,
  parseObject,
  referenceKey,
  relationKey,
  validateObjectProperties,
  validateRelation,
  WorkspaceAccessRevokedError,
  type FileSnapshot,
  type ReferenceIdentity,
  type ReferenceTarget,
  type Workspace,
  type WorkspaceAdapter,
  type WorkspaceObject,
  type WorkspaceRelation,
} from '@tano.page/protocol';
import type { useDocumentIndex } from '../documents/document-index';
import type { OpenDocument } from '../documents/document-session';
import {
  loadFileMetadata,
  markdownFileMetadata,
  saveFileMetadata,
  type FileMetadataState,
} from '../files/file-metadata';
import { recordHelpCompleted, recordHelpPlanEdit } from '@tano.page/workbench/help/help-checklist';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { InstalledObjectPlugin } from '@tano.page/workbench/stores/ports/workspace-plugins-port';
import type {
  WorkspaceDocumentTemplate,
  WorkspaceTemplatesRuntime,
} from '@tano.page/workbench/stores/ports/workspace-templates-port';
import type { Activity, ObjectRecord } from './workspace-types';

export type WorkspaceRelationChange =
  | { add: WorkspaceRelation }
  | { remove: WorkspaceRelation }
  | {
      replace: {
        type: string;
        target: ReferenceIdentity;
        previous: WorkspaceRelation[];
        next: WorkspaceRelation[];
      };
    };

export interface WorkspaceObjectsRuntime {
  loadObjects: (
    adapter: Pick<WorkspaceAdapter, 'read' | 'readBatch'>,
    workspace: Workspace,
    options?: {
      beforeValidate?: () => Promise<void>;
      previous?: readonly ObjectRecord[];
      concurrency?: number;
    },
  ) => Promise<{ records: ObjectRecord[]; errors: string[] }>;
  saveObject: (
    adapter: Pick<WorkspaceAdapter, 'read' | 'readBatch' | 'write' | 'create' | 'refresh' | 'reserveObjectId'>,
    record: ObjectRecord,
    draft: WorkspaceObject,
  ) => Promise<ObjectRecord>;
  loadRelations: (
    adapter: WorkspaceAdapter,
    workspace: Workspace,
  ) => Promise<{ file: { relations: WorkspaceRelation[] }; snapshot: FileSnapshot | null }>;
  saveRelationChange: (
    adapter: WorkspaceAdapter,
    base: FileSnapshot | null,
    change: WorkspaceRelationChange,
  ) => Promise<{ file: { relations: WorkspaceRelation[] }; snapshot: FileSnapshot }>;
}

export interface WorkspaceRepeatPreview {
  sourceId: string;
  sourceHash: string;
  seriesId: string;
  seriesHash: string;
  relationBase: string;
  object: WorkspaceObject;
  relations: WorkspaceRelation[];
}

export interface WorkspaceTaskRepeatRuntime {
  previewTaskRepeat: (
    record: ObjectRecord,
    relations: WorkspaceRelation[],
    series?: ObjectRecord,
  ) => Promise<WorkspaceRepeatPreview | null>;
  repeatRelations: (object: WorkspaceObject, relations: WorkspaceRelation[]) => WorkspaceRelation[];
}

export interface WorkspaceKnowledgeDeps {
  adapter: WorkspaceAdapter;
  workspace: Ref<Workspace | null>;
  fileRegistry: Ref<FileRegistry | null>;
  documents: Ref<OpenDocument[]>;
  documentIndex: ReturnType<typeof useDocumentIndex>;
  capabilities: Ref<WorkspaceCapabilities>;
  installedPlugins: Ref<InstalledObjectPlugin[]>;
  serial: <T>(task: () => Promise<T>) => Promise<T>;
  writable: () => void;
  activity: (
    label: string,
    detail: string,
    kind: Activity['kind'],
    change?: Activity['change'],
  ) => void;
  loadWorkspacePart: (
    part: 'plugins' | 'objects' | 'relations',
    load: () => Promise<unknown>,
  ) => Promise<void>;
  refreshPlugins: (current: Workspace) => Promise<void>;
  disposePluginExecutor: () => void;
}

export function createWorkspaceKnowledge(deps: WorkspaceKnowledgeDeps) {
  const {
    adapter,
    workspace,
    fileRegistry,
    documents,
    documentIndex,
    capabilities,
    installedPlugins,
    serial,
    writable,
    activity,
    loadWorkspacePart,
    refreshPlugins,
    disposePluginExecutor,
  } = deps;

  const objects = ref<ObjectRecord[]>([]);
  const objectErrors = ref<string[]>([]);
  const relations = ref<WorkspaceRelation[]>([]);
  const relationError = ref('');
  let relationBase: FileSnapshot | null = null;
  const objectsRuntime = shallowRef<WorkspaceObjectsRuntime>();
  const taskRepeatRuntime = shallowRef<WorkspaceTaskRepeatRuntime>();
  const templatesRuntime = shallowRef<WorkspaceTemplatesRuntime>();

  function requireObjectsRuntime(): WorkspaceObjectsRuntime {
    const runtime = objectsRuntime.value;
    if (!runtime) throw new Error('对象与关系模块未启用');
    return runtime;
  }

  function requireTaskRepeatRuntime(): WorkspaceTaskRepeatRuntime {
    const runtime = taskRepeatRuntime.value;
    if (!runtime) throw new Error('计划重复任务模块未启用');
    return runtime;
  }

  function requireTemplatesRuntime(): WorkspaceTemplatesRuntime {
    const runtime = templatesRuntime.value;
    if (!runtime) throw new Error('文档模板模块未启用');
    return runtime;
  }

  function attachTemplatesRuntime(runtime: WorkspaceTemplatesRuntime): () => void {
    templatesRuntime.value = runtime;
    return () => {
      if (templatesRuntime.value === runtime) {
        templatesRuntime.value = undefined;
      }
    };
  }

  function attachObjectsRuntime(runtime: WorkspaceObjectsRuntime): () => void {
    objectsRuntime.value = runtime;
    if (workspace.value) {
      void refreshObjects();
    }
    return () => {
      if (objectsRuntime.value === runtime) {
        objectsRuntime.value = undefined;
        resetKnowledge(true);
      }
    };
  }

  function attachTaskRepeatRuntime(runtime: WorkspaceTaskRepeatRuntime): () => void {
    taskRepeatRuntime.value = runtime;
    return () => {
      if (taskRepeatRuntime.value === runtime) {
        taskRepeatRuntime.value = undefined;
      }
    };
  }

  const relationDefinitions = computed(() => [
    ...coreRelationTypes,
    ...installedPlugins.value
      .filter((item) => item.enabled)
      .flatMap((item) => item.manifest.relationTypes),
  ]);
  const objectDefinitions = ref(objectTypeRegistry.list());
  onScopeDispose(
    objectTypeRegistry.subscribe(() => {
      objectDefinitions.value = objectTypeRegistry.list();
    }),
  );

  const fileReferenceTargets = computed<ReferenceTarget[]>(() =>
    workspace.value
      ? [
          ...documentTargets(workspace.value.id, workspace.value.files),
          ...assetTargets(workspace.value.id, workspace.value.files),
        ]
      : [],
  );
  const referenceTargets = computed<ReferenceTarget[]>(() => {
    const current = workspace.value;
    if (!current) return [];
    const definitionsByType = new Map(objectDefinitions.value.map((entry) => [entry.type, entry]));
    const objectTargets: ReferenceTarget[] = [];
    for (const { object, path } of objects.value) {
      const definition = definitionsByType.get(object.type) ?? objectTypeRegistry.get(object.type);
      if (definition?.storage !== 'record') continue;
      try {
        validateObjectProperties(object.type, object.properties);
      } catch {
        continue;
      }
      objectTargets.push({
        workspace: current.id,
        type: object.type,
        id: object.id,
        name: object.name,
        description: object.description,
        archived: object.archived,
        path,
        properties: object.properties,
      });
    }
    return [...fileReferenceTargets.value, ...objectTargets];
  });

  // File metadata changes independently of open-document drafts and object loads.
  // Keep its traversal/serialization cached across those more frequent updates.
  const referenceFilesRevision = computed((previous?: { key: string; version: number }) => {
    const key = JSON.stringify([
      workspace.value?.id,
      workspace.value?.path,
      workspace.value?.files.map((file) => [
        file.id,
        file.path,
        file.modified,
        file.size,
        file.contentHash,
      ]),
    ]);
    return previous?.key === key ? previous : { key, version: (previous?.version ?? 0) + 1 };
  });
  const referenceRevision = computed(() =>
    JSON.stringify([
      referenceFilesRevision.value.version,
      documents.value.map((doc) => [doc.id, documentIndex.revision(doc)]),
      objects.value.map((record) => [
        record.object.id,
        record.object.description,
        record.object.name,
        record.object.archived,
      ]),
    ]),
  );

  const referenceDocumentCache = new Map<string, { stamp: string; content: string }>();

  function clearRevokedReferences(error: unknown) {
    if (!(error instanceof WorkspaceAccessRevokedError)) return;
    if (workspace.value) workspace.value = { ...workspace.value, files: [], readOnly: true };
    objects.value = [];
    relations.value = [];
    relationBase = null;
    disposePluginExecutor();
    referenceDocumentCache.clear();
  }

  async function refreshObjects() {
    const current = workspace.value;
    if (!current) return;
    referenceDocumentCache.clear();
    const pluginsReady = loadWorkspacePart('plugins', () => refreshPlugins(current));
    const runtime = objectsRuntime.value;
    if (!runtime) {
      resetKnowledge(true);
      await pluginsReady;
      return;
    }
    await Promise.all([
      pluginsReady,
      loadWorkspacePart('objects', async () => {
        // Read ahead in batch/parallel, then validate custom object properties
        // only after plugin schemas are registered. Reuse unchanged records by contentHash.
        const loaded = await runtime.loadObjects(adapter, current, {
          beforeValidate: () => pluginsReady,
          previous: objects.value,
        });
        if (objectsRuntime.value !== runtime) return;
        objects.value = loaded.records;
        objectErrors.value = loaded.errors;
      }),
      loadWorkspacePart('relations', async () => {
        try {
          const loadedRelations = await runtime.loadRelations(adapter, current);
          if (objectsRuntime.value !== runtime) return;
          relationBase = loadedRelations.snapshot;
          relations.value = loadedRelations.file.relations;
          relationError.value = '';
        } catch (error) {
          if (objectsRuntime.value !== runtime) return;
          relations.value = [];
          relationBase = null;
          relationError.value = `无法读取关系：${String(error)}。原文件已保留，请修复后重试。`;
        }
      }),
    ]);
  }

  // File metadata
  function metadataTarget(id: string, scope: string) {
    const current = workspace.value;
    const file = fileRegistry.value?.get(id);
    if (!current || current.id !== scope || !file || isWorkspaceInternalPath(file.path))
      throw new Error('文件或工作区已变化');
    return { current, file };
  }
  const readFileMetadata = (id: string, scope: string) =>
    serial(async (): Promise<FileMetadataState> => {
      const { current, file } = metadataTarget(id, scope);
      if (isMarkdown(file.path)) {
        const content =
          documentIndex.byId.value.get(id)?.content ?? (await adapter.read(file.path)).content;
        return {
          file: markdownFileMetadata(id, content),
          base: null,
          referenceCount: contentReferences(
            referenceTargets.value,
            new Map([[`document/${id}`, content]]),
          ).length,
        };
      }
      return loadFileMetadata(adapter, current, id);
    });
  const updateFileMetadata = (state: FileMetadataState, scope: string) =>
    serial(async () => {
      const { current, file } = metadataTarget(state.file.fileId, scope);
      if (isMarkdown(file.path)) throw new Error('请在文档属性中编辑 Markdown 属性');
      if (current.readOnly || file.readOnly) throw new Error('你对此文件只有阅读权限');
      const saved = await saveFileMetadata(adapter, state);
      workspace.value = await adapter.refresh();
      return saved;
    });

  // Relations CRUD
  async function editRelation(change: WorkspaceRelationChange, expectedWorkspace: string) {
    return serial(async () => {
      const runtime = requireObjectsRuntime();
      if (workspace.value?.id !== expectedWorkspace)
        throw new Error('工作区已切换，关系未写入其他工作区');
      writable();
      if (!capabilities.value.features.objectReferences)
        throw new Error('「工作区对象与引用」已关闭');
      if (relationError.value) throw new Error(relationError.value);
      const added = 'add' in change ? [change.add] : 'replace' in change ? change.replace.next : [];
      for (const row of added) {
        validateRelation(row, relationDefinitions.value);
        for (const endpoint of [row.source, row.target])
          if (
            !referenceTargets.value.some(
              (target) => referenceKey(target) === referenceKey(endpoint) && !target.archived,
            )
          )
            throw new Error('关系端点不存在、已归档或插件未启用');
      }
      const saved = await runtime.saveRelationChange(adapter, relationBase, change);
      relationBase = saved.snapshot;
      relations.value = saved.file.relations;
      workspace.value = await adapter.refresh();
      await refreshObjects();
      activity(
        '关系已更新',
        'add' in change
          ? change.add.type
          : 'remove' in change
            ? change.remove.type
            : change.replace.type,
        'save',
      );
    });
  }

  function createRelation(type: string, source: ReferenceIdentity, target: ReferenceIdentity) {
    const workspaceId = workspace.value?.id;
    if (!workspaceId) return Promise.reject(new Error('请先打开工作区'));
    return editRelation(
      { add: { id: newShortId(new Set(relations.value.map((row) => row.id))), type, source, target } },
      workspaceId,
    );
  }

  function removeRelation(row: WorkspaceRelation) {
    const workspaceId = workspace.value?.id;
    if (!workspaceId) return Promise.reject(new Error('请先打开工作区'));
    return editRelation({ remove: JSON.parse(JSON.stringify(row)) }, workspaceId);
  }

  function setRelationSource(
    type: string,
    target: ReferenceIdentity,
    source: ReferenceIdentity | null,
  ) {
    const workspaceId = workspace.value?.id;
    if (!workspaceId) return Promise.reject(new Error('请先打开工作区'));
    const previous: WorkspaceRelation[] = JSON.parse(
      JSON.stringify(
        relations.value.filter(
          (row) => row.type === type && referenceKey(row.target) === referenceKey(target),
        ),
      ),
    );
    const existing =
      source && previous.find((row) => referenceKey(row.source) === referenceKey(source));
    const next = source
      ? [
          existing ?? {
            id: newShortId(new Set(relations.value.map((row) => row.id))),
            type,
            source,
            target,
          },
        ]
      : [];
    return editRelation({ replace: { type, target, previous, next } }, workspaceId);
  }

  // Objects CRUD
  async function createObject(
    draft: Pick<WorkspaceObject, 'type' | 'name' | 'description' | 'properties' | 'archived'>,
  ) {
    const workspaceId = workspace.value?.id;
    return serial(async () => {
      requireObjectsRuntime();
      if (!workspaceId || workspace.value?.id !== workspaceId) throw new Error(t('工作区已切换'));
      writable();
      if (!capabilities.value.features.objectReferences)
        throw new Error('「工作区对象与引用」已关闭');
      validateObjectProperties(draft.type, draft.properties);
      workspace.value = await adapter.refresh();
      await refreshObjects();
      if (!adapter.reserveObjectId) throw new Error('此存储适配器尚未实现短 ID 分配');
      if (objectErrors.value.length) throw new Error('请先修复对象格式或重复 ID，再创建对象');
      const id = await adapter.reserveObjectId(objects.value.map(({ object }) => object.id));
      const object = parseObject(JSON.stringify({ ...draft, id, version: 1 }));
      const path = `${objectDirectory}/${object.id}.tano.json`;
      await adapter.create(path, JSON.stringify(object, null, 2) + '\n');
      workspace.value = await adapter.refresh();
      await refreshObjects();
      activity('对象已创建', `${object.name} · ${object.type}`, 'file');
      const record = objects.value.find((record) => record.object.id === object.id)!;
      if (record) recordHelpPlanEdit(undefined, object);
      return record;
    });
  }

  async function updateObject(
    record: ObjectRecord,
    draft: WorkspaceObject,
    expectedWorkspace: string,
  ) {
    return serial(async () => {
      const runtime = requireObjectsRuntime();
      if (workspace.value?.id !== expectedWorkspace)
        throw new Error('工作区已切换，草稿未写入其他工作区');
      writable();
      if (!capabilities.value.features.objectReferences)
        throw new Error('「工作区对象与引用」已关闭');
      const saved = await runtime.saveObject(adapter, record, draft);
      workspace.value = await adapter.refresh();
      await refreshObjects();
      activity('对象已更新', `${saved.object.name} · ${saved.object.type}`, 'save');
      recordHelpPlanEdit(record.object, draft);
      return saved;
    });
  }

  async function deleteObject(record: ObjectRecord, expectedWorkspace: string) {
    return serial(async () => {
      requireObjectsRuntime();
      if (workspace.value?.id !== expectedWorkspace) throw new Error(t('工作区已切换'));
      writable();
      if (!capabilities.value.features.objectReferences)
        throw new Error('「工作区对象与引用」已关闭');
      if (record.object.properties.syncReadOnly === true) throw new Error('此对象为只读');
      if (!adapter.removeObjectFile) throw new Error('此存储适配器不支持安全删除对象');
      const file = fileRegistry.value?.at(record.path);
      if (!file || file.readOnly) throw new Error('对象已不存在或为只读');
      const base = parseObject(record.snapshot.content);
      if (base.id !== record.object.id || base.type !== record.object.type)
        throw new Error('对象身份不一致');
      const result = await adapter.removeObjectFile({
        workspaceId: expectedWorkspace,
        fileId: file.id,
        path: record.path,
        expectedHash: record.snapshot.hash,
      });
      if (result.status !== 'saved') throw new Error('对象已被外部修改或删除，请重新读取后重试');
      // Preserve relation provenance. Missing endpoints remain explicit and can be removed separately.
      workspace.value = await adapter.refresh();
      await refreshObjects();
      activity('对象已删除', record.object.name, 'file');
    });
  }

  // Templates & task repeats
  async function templates(expectedWorkspace: string) {
    const runtime = requireTemplatesRuntime();
    if (workspace.value?.id !== expectedWorkspace) throw new Error(t('工作区已切换'));
    const current = await adapter.refresh();
    const loaded = await runtime.loadTemplates(adapter, current);
    if (workspace.value?.id !== expectedWorkspace) throw new Error(t('工作区已切换'));
    return loaded;
  }

  async function writeTemplate(
    content: string,
    expectedWorkspace: string,
    base?: WorkspaceDocumentTemplate,
  ) {
    return serial(async () => {
      const runtime = requireTemplatesRuntime();
      if (workspace.value?.id !== expectedWorkspace)
        throw new Error('工作区已切换，模板草稿已保留');
      writable();
      workspace.value = await adapter.refresh();
      const path = await runtime.saveTemplate(
        adapter,
        content,
        base,
        new Set(workspace.value.files.map((file) => file.path.split('/').at(-1)!.slice(0, 6))),
      );
      workspace.value = await adapter.refresh();
      recordHelpCompleted('save-template');
      return path;
    });
  }

  async function repeatPreview(record: ObjectRecord, expectedWorkspace: string) {
    return serial(async () => {
      const repeat = requireTaskRepeatRuntime();
      if (workspace.value?.id !== expectedWorkspace) throw new Error(t('工作区已切换'));
      writable();
      workspace.value = await adapter.refresh();
      await refreshObjects();
      const current = objects.value.find((item) => item.object.id === record.object.id);
      if (!current || current.snapshot.hash !== record.snapshot.hash)
        throw new Error('任务已变化，请重新读取再创建下一次');
      const series = objects.value.find(
        (item) => item.object.id === (current.object.properties.repeatSourceId ?? current.object.id),
      );
      if (!series) throw new Error('重复任务来源已不可用');
      return repeat.previewTaskRepeat(current, relations.value, series);
    });
  }

  async function createRepeat(preview: WorkspaceRepeatPreview, expectedWorkspace: string) {
    return serial(async () => {
      const runtime = requireObjectsRuntime();
      const repeat = requireTaskRepeatRuntime();
      if (workspace.value?.id !== expectedWorkspace) throw new Error(t('工作区已切换'));
      writable();
      workspace.value = await adapter.refresh();
      await refreshObjects();
      if (objectErrors.value.length || relationError.value)
        throw new Error('请先处理对象或关系读取错误');
      const source = objects.value.find((item) => item.object.id === preview.sourceId);
      if (
        !source ||
        source.snapshot.hash !== preview.sourceHash ||
        JSON.stringify(repeat.repeatRelations(source.object, relations.value)) !== preview.relationBase
      )
        throw new Error('任务或关联已变化，请重新预览');
      const series = objects.value.find((item) => item.object.id === preview.seriesId);
      if (!series || series.snapshot.hash !== preview.seriesHash)
        throw new Error('重复规则已变化，请重新预览');
      const recomputed = await repeat.previewTaskRepeat(source, relations.value, series);
      if (JSON.stringify(recomputed) !== JSON.stringify(preview))
        throw new Error('重复任务预览已失效');
      const content = JSON.stringify(preview.object, null, 2) + '\n';
      let saved = objects.value.find((item) => item.object.id === preview.object.id);
      if (
        saved &&
        (saved.object.properties.repeatSourceId !== preview.object.properties.repeatSourceId ||
          saved.object.properties.repeatOccurrence !== preview.object.properties.repeatOccurrence)
      )
        throw new Error('下一次任务身份发生冲突，已有文件未改动');
      if (saved && JSON.stringify(saved.object) !== JSON.stringify(preview.object)) return saved;
      for (const row of preview.relations)
        for (const endpoint of [row.source, row.target]) {
          if (referenceKey(endpoint) === referenceKey(preview.object)) continue;
          if (
            !referenceTargets.value.some(
              (target) => !target.archived && referenceKey(target) === referenceKey(endpoint),
            )
          )
            throw new Error('关联目标已不可用');
        }
      try {
        if (!saved) {
          if (workspace.value.files.some((file) => file.id === preview.object.id))
            throw new Error('下一次任务身份与文件冲突');
          await adapter.create(`${objectDirectory}/${preview.object.id}.tano.json`, content);
        }
        for (const row of preview.relations) {
          if (relations.value.some((existing) => relationKey(existing) === relationKey(row)))
            continue;
          if (
            row.type === 'assigned' &&
            relations.value.some(
              (existing) =>
                existing.type === 'assigned' &&
                referenceKey(existing.target) === referenceKey(row.target),
            )
          )
            throw new Error('下一次任务负责人已变化，请检查已有任务');
          const result = await runtime.saveRelationChange(adapter, relationBase, { add: row });
          relationBase = result.snapshot;
          relations.value = result.file.relations;
        }
      } finally {
        workspace.value = await adapter.refresh();
        await refreshObjects();
      }
      saved = objects.value.find((item) => item.object.id === preview.object.id);
      if (!saved) throw new Error('下一次任务已被移除，请刷新');
      return saved;
    });
  }

  // Reference context graph
  function getReferenceContext(
    identity: ReferenceIdentity,
    draft?: string,
    expected = workspace.value
      ? { id: workspace.value.id, path: workspace.value.path }
      : undefined,
  ) {
    return serial(async () => {
      if (!expected || workspace.value?.id !== expected.id || workspace.value.path !== expected.path)
        throw new Error(t('工作区已切换'));
      if (adapter.mode === 'web') {
        try {
          workspace.value = await adapter.refresh();
          await refreshObjects();
        } catch (error) {
          clearRevokedReferences(error);
          throw error;
        }
      }
      const targets = referenceTargets.value.filter(
        (target) => target.type !== 'document' || !isWorkspaceInternalPath(target.path),
      );
      if (
        draft !== undefined &&
        !targets.some((target) => referenceKey(target) === referenceKey(identity))
      )
        targets.push({
          ...identity,
          workspace: expected.id,
          name: '未保存对象',
          path: '',
          description: draft,
        });
      const contents = new Map<string, string>();
      const errors: string[] = [...objectErrors.value];
      for (const target of targets) {
        const key = referenceKey(target);
        if (target.type !== 'document') {
          contents.set(key, target.description ?? '');
          continue;
        }
        try {
          const open = documentIndex.byId.value.get(target.id);
          const stamp = JSON.stringify([
            expected.id,
            expected.path,
            target.path,
            target.modified,
            target.size,
          ]);
          const cached = referenceDocumentCache.get(target.id);
          const content =
            open?.content ??
            (cached?.stamp === stamp ? cached.content : (await adapter.read(target.path)).content);
          if (!open) referenceDocumentCache.set(target.id, { stamp, content });
          contents.set(key, content);
        } catch (error) {
          errors.push(`${target.path}：${String(error)}`);
        }
      }
      if (draft !== undefined) contents.set(referenceKey(identity), draft);
      return referenceContext(contentReferences(targets, contents), identity, errors);
    });
  }

  function resetKnowledge(clearErrors = false) {
    objects.value = [];
    objectErrors.value = [];
    relations.value = [];
    relationBase = null;
    if (clearErrors) relationError.value = '';
  }

  return {
    objects,
    objectErrors,
    objectDefinitions,
    relations,
    relationError,
    getRelationBase: () => relationBase,
    relationDefinitions,
    referenceTargets,
    referenceRevision,
    referenceDocumentCache,
    clearRevokedReferences,
    refreshObjects,
    readFileMetadata,
    updateFileMetadata,
    createRelation,
    removeRelation,
    setRelationSource,
    createObject,
    updateObject,
    deleteObject,
    templates,
    writeTemplate,
    repeatPreview,
    createRepeat,
    getReferenceContext,
    resetKnowledge,
    attachObjectsRuntime,
    attachTaskRepeatRuntime,
    attachTemplatesRuntime,
  };
}
