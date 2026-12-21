// SPDX-License-Identifier: Apache-2.0
import type { ObjectRecord, WorkspaceObject } from '../workspace/objects';

export interface CalendarPort {
  parse(ics: string): {
    name: string; description: string; start?: string; end?: string; allDay?: boolean;
    conflicts: ObjectRecord[];
  } | undefined;
  writable(): boolean;
  create(draft: Pick<WorkspaceObject, 'type' | 'name' | 'description' | 'archived' | 'properties'>,
    scope: 'personal' | 'workspace', workspaceId?: string): Promise<ObjectRecord>;
}
