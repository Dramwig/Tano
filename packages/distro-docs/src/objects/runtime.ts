// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceObjectsRuntime } from '@tano.page/workspace/stores/workspace-knowledge';
import { loadObjects, saveObject } from './workspace-objects';
import { loadRelations, saveRelationChange } from './workspace-relations';

export function createWorkspaceObjectsRuntime(): WorkspaceObjectsRuntime {
  return {
    loadObjects,
    saveObject,
    loadRelations,
    saveRelationChange,
  };
}
