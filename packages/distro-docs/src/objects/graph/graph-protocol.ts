import type { FileEntry, WorkspaceRelation } from '@tano.page/protocol';
import type { GraphPhysics } from '../graph-layout';
import type { GraphContentUpdate, GraphUiSnapshot } from './graph-engine';
import type { GraphTheme } from './graph-renderer';

export type GraphWorkerRequest =
  | { type: 'init'; canvas: OffscreenCanvas; width: number; height: number; dpr: number; theme: GraphTheme }
  | { type: 'resize'; width: number; height: number; dpr: number }
  | { type: 'theme'; theme: GraphTheme }
  | { type: 'reducedMotion'; reduced: boolean }
  | { type: 'visible'; visible: boolean }
  | { type: 'physics'; physics: GraphPhysics }
  | { type: 'showOrphans'; show: boolean }
  | { type: 'clearCache' }
  | { type: 'ingestContents'; updates: GraphContentUpdate[]; seq?: number }
  | { type: 'removeCachedIds'; ids: string[] }
  | { type: 'commitGraph'; files: FileEntry[]; relations: WorkspaceRelation[]; seq: number }
  | { type: 'fit' }
  | { type: 'zoom'; factor: number; anchor?: { x: number; y: number } }
  | { type: 'panBy'; dx: number; dy: number }
  | { type: 'wheel'; deltaY: number; deltaMode: number; x: number; y: number }
  | { type: 'pointerDown'; pointerId: number; x: number; y: number }
  | { type: 'pointerMove'; pointerId: number; x: number; y: number; timestamp?: number }
  | { type: 'pointerUp'; pointerId: number; cancelled: boolean; modKey?: boolean }
  | { type: 'pointerLeave' }
  | { type: 'cancelGesture' }
  | { type: 'focusNextNode'; reverse: boolean }
  | { type: 'setFocusedNode'; id: string }
  | { type: 'openFocusedNode' }
  | { type: 'clearSelection' }
  | { type: 'dispose' };

export type GraphWorkerResponse =
  | { type: 'snapshot'; snapshot: GraphUiSnapshot }
  | { type: 'openNode'; id: string }
  | { type: 'committed'; seq: number }
  | { type: 'error'; message: string };
