// SPDX-License-Identifier: Apache-2.0
import type { FileSnapshot, WorkspaceObject } from '@tano/protocol';

export interface ObjectRecord {
  object: WorkspaceObject;
  path: string;
  snapshot: FileSnapshot;
  /** View metadata only; never serialized into a workspace object. */
  source?: { scope: 'personal' | 'workspace'; id: string; name: string };
}
