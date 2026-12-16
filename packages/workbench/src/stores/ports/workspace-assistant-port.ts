// SPDX-License-Identifier: Apache-2.0
import { effectScope, ref, shallowRef, type Ref, type ShallowRef } from 'vue';
import type { WorkspaceCapabilities } from '@tano/editor/runtime';
import type {
  AssistantPreview,
  AssistantProposal,
  AssistantSource,
  AssistantToolCall,
  DocumentSuggestion,
  FileRegistry,
  FileSnapshot,
  ReferenceIdentity,
  ReferenceTarget,
  RelationTypeDefinition,
  Workspace,
  WorkspaceAdapter,
  WorkspaceRelation,
} from '@tano/protocol';
import type { StructureSnapshot, structureProposal } from '@tano/protocol/assistant-structures';
import type { queryTasks, TaskQuery } from '@tano/protocol/assistant-tasks';
import type { useDocumentIndex } from '../../documents/document-index';
import type { OpenDocument } from '../../documents/document-session';
import type { ObjectRecord } from '../../workspace/object-record';
import type { SuggestionState } from '../../workspace/workspace-suggestions';
import type { WorkspaceDataTableHost } from './workspace-data-table-port';
import type { Activity } from '../workspace-types';

export const ASSISTANT_TAB_ID = 'view:assistant';

export type AssistantScope = Pick<Workspace, 'id' | 'path'> & { epoch?: number };

export interface AssistantAppliedReceipt {
  signature?: string;
  before: string;
  after: string;
  hash: string;
  fileId: string;
}

export type AssistantProposalReviewResult =
  | { status: 'preview'; preview: AssistantPreview; applied?: undefined }
  | { status: 'stale'; preview: AssistantPreview | undefined; applied?: undefined }
  | { status: 'conflict'; preview: AssistantPreview; applied?: undefined }
  | { status: 'saved'; applied: AssistantAppliedReceipt; preview?: undefined };

export type DocumentSuggestionAcceptResult =
  | { status: 'saved'; state: SuggestionState }
  | { status: 'preview'; preview: AssistantPreview | undefined; state: SuggestionState };

export type AssistantTaskQueryResult = ReturnType<typeof queryTasks> & {
  complete: boolean;
  errors: string[];
};

export interface SuggestionPersistenceHooks {
  flush: () => Promise<void>;
  pending: () => boolean;
}

export interface WorkspaceAssistantBridgeDeps {
  adapter: WorkspaceAdapter;
  workspace: Ref<Workspace | null>;
  fileRegistry: Ref<FileRegistry | null>;
  documents: Ref<OpenDocument[]>;
  documentIndex: ReturnType<typeof useDocumentIndex>;
  dataTables: WorkspaceDataTableHost;
  capabilities: Ref<WorkspaceCapabilities>;
  objects: Ref<ObjectRecord[]>;
  objectErrors: Ref<string[]>;
  relations: Ref<WorkspaceRelation[]>;
  relationError: Ref<string>;
  getRelationBase: () => FileSnapshot | null;
  relationDefinitions: Ref<RelationTypeDefinition[]>;
  referenceTargets: Ref<ReferenceTarget[]>;
  tabIds: Ref<string[]>;
  tabAliases: Ref<Map<string, string>>;
  activeId: Ref<string>;
  tabTarget: (id: string) => string;
  removeTabAlias: (id: string) => void;
  removeTabNavigation: (id: string) => void;
  layoutPending: (doc: OpenDocument) => boolean;
  serial: <T>(task: () => Promise<T>) => Promise<T>;
  writable: () => void;
  refreshObjects: () => Promise<void>;
  getReferenceContext: (
    identity: ReferenceIdentity,
    draft?: string,
    expected?: Pick<Workspace, 'id' | 'path'>,
  ) => Promise<unknown>;
  activity: (
    label: string,
    detail: string,
    kind: Activity['kind'],
    change?: Activity['change'],
  ) => void;
  assistantEpoch?: Ref<number>;
  suggestionPersistence?: ShallowRef<SuggestionPersistenceHooks | undefined>;
}

export interface WorkspaceAssistantBridgePort {
  assistantEpoch: Ref<number>;
  suggestionPersistence: ShallowRef<SuggestionPersistenceHooks | undefined>;
  resetForWorkspaceChange: () => void;
  assistantReferenceContext: (scope: AssistantScope, identity: ReferenceIdentity) => Promise<unknown>;
  assistantRules: (scope: AssistantScope) => Promise<{ path: string; content: string }[]>;
  assistantStructures: (
    scope: AssistantScope,
  ) => Promise<StructureSnapshot & { relations: WorkspaceRelation[] }>;
  proposeAssistantStructure: (
    scope: AssistantScope,
    runId: string,
    call: AssistantToolCall,
    snapshot?: StructureSnapshot,
  ) => Promise<ReturnType<typeof structureProposal>>;
  assistantTaskQuery: (
    scope: AssistantScope,
    input: TaskQuery,
    snapshot: StructureSnapshot,
  ) => Promise<AssistantTaskQueryResult>;
  assistantSnapshot: (scope: AssistantScope, fileId: string) => Promise<AssistantSource>;
  assistantSearch: (
    scope: AssistantScope,
    query: string,
  ) => Promise<{ fileId: string; path: string; excerpt: string }[]>;
  reviewAssistantProposal: (
    scope: AssistantScope,
    proposal: AssistantProposal,
    accepted?: AssistantPreview,
    automatic?: boolean,
    signal?: AbortSignal,
    external?: boolean,
  ) => Promise<AssistantProposalReviewResult>;
  readDocumentSuggestions: (scope: AssistantScope, fileId: string) => Promise<SuggestionState>;
  writeDocumentSuggestions: (
    scope: AssistantScope,
    state: SuggestionState,
    records: DocumentSuggestion[],
  ) => Promise<SuggestionState>;
  acceptDocumentSuggestion: (
    scope: AssistantScope,
    state: SuggestionState,
    id: string,
    accepted?: AssistantPreview,
  ) => Promise<DocumentSuggestionAcceptResult>;
  setSuggestionPersistence: (hooks?: SuggestionPersistenceHooks) => void;
}

export type WorkspaceAssistantBridgeFactory = (
  deps: WorkspaceAssistantBridgeDeps,
) => WorkspaceAssistantBridgePort;

const disabledError = () => Promise.reject(new Error('助手模块未启用'));

export function createWorkspaceAssistantHost(deps: WorkspaceAssistantBridgeDeps) {
  const assistantEpoch = deps.assistantEpoch ?? ref(0);
  const suggestionPersistence =
    deps.suggestionPersistence ?? shallowRef<SuggestionPersistenceHooks | undefined>();
  const active = shallowRef<WorkspaceAssistantBridgePort>();

  function attach(factory: WorkspaceAssistantBridgeFactory): () => void {
    const scope = effectScope(true);
    const bridge = scope.run(() =>
      factory({
        ...deps,
        assistantEpoch,
        suggestionPersistence,
      }),
    )!;
    active.value = bridge;
    return () => {
      scope.stop();
      if (active.value === bridge) {
        active.value = undefined;
      }
    };
  }

  function resetForWorkspaceChange() {
    if (active.value) {
      active.value.resetForWorkspaceChange();
    } else {
      assistantEpoch.value++;
    }
  }

  function setSuggestionPersistence(hooks?: SuggestionPersistenceHooks) {
    suggestionPersistence.value = hooks;
    active.value?.setSuggestionPersistence(hooks);
  }

  return {
    attach,
    assistantEpoch,
    suggestionPersistence,
    resetForWorkspaceChange,
    setSuggestionPersistence,
    assistantReferenceContext: (scope: AssistantScope, identity: ReferenceIdentity) =>
      active.value ? active.value.assistantReferenceContext(scope, identity) : disabledError(),
    assistantRules: (scope: AssistantScope) =>
      active.value ? active.value.assistantRules(scope) : disabledError(),
    assistantStructures: (scope: AssistantScope) =>
      active.value ? active.value.assistantStructures(scope) : disabledError(),
    proposeAssistantStructure: (
      scope: AssistantScope,
      runId: string,
      call: AssistantToolCall,
      snapshot?: StructureSnapshot,
    ) =>
      active.value
        ? active.value.proposeAssistantStructure(scope, runId, call, snapshot)
        : disabledError(),
    assistantTaskQuery: (
      scope: AssistantScope,
      input: TaskQuery,
      snapshot: StructureSnapshot,
    ) => (active.value ? active.value.assistantTaskQuery(scope, input, snapshot) : disabledError()),
    assistantSnapshot: (scope: AssistantScope, fileId: string) =>
      active.value ? active.value.assistantSnapshot(scope, fileId) : disabledError(),
    assistantSearch: (scope: AssistantScope, query: string) =>
      active.value ? active.value.assistantSearch(scope, query) : disabledError(),
    reviewAssistantProposal: (
      scope: AssistantScope,
      proposal: AssistantProposal,
      accepted?: AssistantPreview,
      automatic = false,
      signal?: AbortSignal,
      external = false,
    ) =>
      active.value
        ? active.value.reviewAssistantProposal(
            scope,
            proposal,
            accepted,
            automatic,
            signal,
            external,
          )
        : disabledError(),
    readDocumentSuggestions: (scope: AssistantScope, fileId: string) =>
      active.value ? active.value.readDocumentSuggestions(scope, fileId) : disabledError(),
    writeDocumentSuggestions: (
      scope: AssistantScope,
      state: SuggestionState,
      records: DocumentSuggestion[],
    ) =>
      active.value
        ? active.value.writeDocumentSuggestions(scope, state, records)
        : disabledError(),
    acceptDocumentSuggestion: (
      scope: AssistantScope,
      state: SuggestionState,
      id: string,
      accepted?: AssistantPreview,
    ) =>
      active.value
        ? active.value.acceptDocumentSuggestion(scope, state, id, accepted)
        : disabledError(),
  };
}

export type WorkspaceAssistantHost = ReturnType<typeof createWorkspaceAssistantHost>;
