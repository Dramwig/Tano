import type { FileEntry, WorkspaceRelation } from '@tano.page/protocol';
import type { GraphPhysics } from '../graph-layout';
import {
  GraphEngine,
  type GraphContentUpdate,
  type GraphUiSnapshot,
} from './graph-engine';
import type { GraphWorkerRequest, GraphWorkerResponse } from './graph-protocol';
import type { GraphTheme } from './graph-renderer';

export interface GraphHostCallbacks {
  onSnapshot: (snapshot: GraphUiSnapshot) => void;
  onOpenNode: (id: string) => void;
  onWorkerFailed?: () => void;
}

/**
 * Isolates all heavy graph work (Markdown link parsing, graph construction,
 * force-directed physics, hit-testing, and Canvas 2D rendering) inside a
 * dedicated Web Worker using OffscreenCanvas when available.
 *
 * Falls back transparently to an in-process Canvas 2D GraphEngine when Worker
 * or OffscreenCanvas is unsupported (e.g., jsdom unit tests or legacy WebViews).
 */
export class GraphHost {
  private worker: Worker | null = null;
  private local: GraphEngine | null = null;
  private commitSeq = 0;
  private pendingCommits = new Map<number, () => void>();
  private disposed = false;
  private isolated = false;
  private pendingMove: { pointerId: number; x: number; y: number; timestamp?: number } | null = null;
  private pendingMoveFrame: number | ReturnType<typeof setTimeout> | undefined;
  private pendingMoveUsesRaf = false;

  constructor(private callbacks: GraphHostCallbacks) {}

  get isIsolatedInWorker(): boolean {
    return this.isolated;
  }

  /** Exposed for unit tests running in non-Worker environments. */
  get debugEngine(): GraphEngine | null {
    return this.local;
  }

  mount(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    dpr: number,
    theme: GraphTheme,
    allowWorker = true,
  ): void {
    this.unmountCanvas();
    const canIsolate =
      allowWorker &&
      typeof Worker === 'function' &&
      typeof canvas.transferControlToOffscreen === 'function';

    if (canIsolate) {
      try {
        const offscreen = canvas.transferControlToOffscreen();
        const worker = new Worker(new URL('./graph.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = (event: MessageEvent<GraphWorkerResponse>) => {
          if (this.disposed || worker !== this.worker) return;
          const msg = event.data;
          if (msg.type === 'snapshot') {
            this.callbacks.onSnapshot(msg.snapshot);
          } else if (msg.type === 'openNode') {
            this.callbacks.onOpenNode(msg.id);
          } else if (msg.type === 'committed') {
            const resolve = this.pendingCommits.get(msg.seq);
            if (resolve) {
              this.pendingCommits.delete(msg.seq);
              resolve();
            }
          }
        };
        worker.onerror = () => {
          if (this.disposed || worker !== this.worker) return;
          this.terminateWorker();
          this.callbacks.onWorkerFailed?.();
        };
        this.worker = worker;
        this.isolated = true;
        const initMsg: GraphWorkerRequest = {
          type: 'init',
          canvas: offscreen,
          width,
          height,
          dpr,
          theme,
        };
        worker.postMessage(initMsg, [offscreen]);
        return;
      } catch {
        this.terminateWorker();
      }
    }

    // Fallback: main-thread budgeted GraphEngine on regular HTMLCanvasElement.
    this.isolated = false;
    const engine = new GraphEngine({
      onSnapshot: (snapshot) => {
        if (!this.disposed) this.callbacks.onSnapshot(snapshot);
      },
      onOpenNode: (id) => {
        if (!this.disposed) this.callbacks.onOpenNode(id);
      },
    });
    engine.setTheme(theme);
    engine.resize(width, height, dpr);
    engine.attachCanvas(canvas);
    this.local = engine;
  }

  resize(width: number, height: number, dpr: number): void {
    if (this.worker) this.post({ type: 'resize', width, height, dpr });
    else this.local?.resize(width, height, dpr);
  }

  setTheme(theme: GraphTheme): void {
    if (this.worker) this.post({ type: 'theme', theme });
    else this.local?.setTheme(theme);
  }

  setReducedMotion(reduced: boolean): void {
    if (this.worker) this.post({ type: 'reducedMotion', reduced });
    else this.local?.setReducedMotion(reduced);
  }

  setVisible(visible: boolean): void {
    if (!visible) this.cancelPendingMove();
    if (this.worker) this.post({ type: 'visible', visible });
    else this.local?.setVisible(visible);
  }

  setPhysics(physics: GraphPhysics): void {
    const plain: GraphPhysics = {
      center: physics.center,
      attraction: physics.attraction,
      repulsion: physics.repulsion,
      distance: physics.distance,
    };
    if (this.worker) this.post({ type: 'physics', physics: plain });
    else this.local?.setPhysics(plain);
  }

  setShowOrphans(show: boolean): void {
    if (this.worker) this.post({ type: 'showOrphans', show });
    else this.local?.setShowOrphans(show);
  }

  clearCache(): void {
    if (this.worker) this.post({ type: 'clearCache' });
    else this.local?.clearCache();
  }

  ingestContents(updates: GraphContentUpdate[]): void {
    if (!updates.length) return;
    if (this.worker) this.post({ type: 'ingestContents', updates });
    else this.local?.ingestContents(updates);
  }

  removeCachedIds(ids: string[]): void {
    if (!ids.length) return;
    if (this.worker) this.post({ type: 'removeCachedIds', ids });
    else this.local?.removeCachedIds(ids);
  }

  commitGraph(files: FileEntry[], relations: readonly WorkspaceRelation[]): Promise<void> {
    if (this.worker) {
      const seq = ++this.commitSeq;
      // Strip reactive Vue proxies into plain structured-cloneable records before postMessage.
      const plainFiles: FileEntry[] = files.map((file) => ({
        id: file.id,
        path: file.path,
        name: file.name,
        kind: file.kind,
        size: file.size,
        modified: file.modified,
      }));
      const plainRelations: WorkspaceRelation[] = relations.map((rel) => ({
        id: rel.id,
        type: rel.type,
        source: { type: rel.source.type, id: rel.source.id },
        target: { type: rel.target.type, id: rel.target.id },
      }));
      return new Promise<void>((resolve) => {
        this.pendingCommits.set(seq, resolve);
        this.post({ type: 'commitGraph', files: plainFiles, relations: plainRelations, seq });
      });
    }
    this.local?.commitGraph(files, relations);
    return Promise.resolve();
  }

  fit(): void {
    if (this.worker) this.post({ type: 'fit' });
    else this.local?.fit();
  }

  zoom(factor: number, anchor?: { x: number; y: number }): void {
    if (this.worker) this.post({ type: 'zoom', factor, anchor });
    else this.local?.zoom(factor, anchor);
  }

  panBy(dx: number, dy: number): void {
    if (this.worker) this.post({ type: 'panBy', dx, dy });
    else this.local?.panBy(dx, dy);
  }

  wheel(deltaY: number, deltaMode: number, x: number, y: number): void {
    this.cancelPendingMove();
    if (this.worker) this.post({ type: 'wheel', deltaY, deltaMode, x, y });
    else this.local?.wheel(deltaY, deltaMode, x, y);
  }

  pointerDown(pointerId: number, x: number, y: number): void {
    this.cancelPendingMove();
    if (this.worker) this.post({ type: 'pointerDown', pointerId, x, y });
    else this.local?.pointerDown(pointerId, x, y);
  }

  pointerMove(pointerId: number, x: number, y: number, timestamp?: number): void {
    if (this.worker) {
      // Coalesce high-frequency pointermove events (125-1000Hz) to at most one Worker message per frame.
      this.pendingMove = { pointerId, x, y, timestamp };
      if (this.pendingMoveFrame === undefined) {
        if (typeof requestAnimationFrame === 'function') {
          this.pendingMoveUsesRaf = true;
          this.pendingMoveFrame = requestAnimationFrame(() => this.flushPendingMove());
        } else {
          this.pendingMoveUsesRaf = false;
          this.pendingMoveFrame = setTimeout(() => this.flushPendingMove(), 16);
        }
      }
      return;
    }
    this.local?.pointerMove(pointerId, x, y, timestamp);
  }

  pointerUp(pointerId: number, cancelled: boolean, modKey = false): void {
    this.flushPendingMove();
    if (this.worker) this.post({ type: 'pointerUp', pointerId, cancelled, modKey });
    else this.local?.pointerUp(pointerId, cancelled, modKey);
  }

  pointerLeave(): void {
    this.cancelPendingMove();
    if (this.worker) this.post({ type: 'pointerLeave' });
    else this.local?.pointerLeave();
  }

  cancelGesture(): void {
    this.cancelPendingMove();
    if (this.worker) this.post({ type: 'cancelGesture' });
    else this.local?.cancelGesture(true);
  }

  focusNextNode(reverse: boolean): void {
    if (this.worker) this.post({ type: 'focusNextNode', reverse });
    else this.local?.focusNextNode(reverse);
  }

  setFocusedNode(id: string): void {
    if (this.worker) this.post({ type: 'setFocusedNode', id });
    else this.local?.setFocusedNode(id);
  }

  openFocusedNode(): void {
    if (this.worker) this.post({ type: 'openFocusedNode' });
    else this.local?.openFocusedNode();
  }

  clearSelection(): void {
    if (this.worker) this.post({ type: 'clearSelection' });
    else this.local?.clearSelection();
  }

  dispose(): void {
    this.disposed = true;
    this.unmountCanvas();
  }

  private flushPendingMove(): void {
    const move = this.pendingMove;
    this.cancelPendingMove();
    if (move && this.worker) {
      this.post({
        type: 'pointerMove',
        pointerId: move.pointerId,
        x: move.x,
        y: move.y,
        timestamp: move.timestamp,
      });
    }
  }

  private cancelPendingMove(): void {
    this.pendingMove = null;
    if (this.pendingMoveFrame === undefined) return;
    if (this.pendingMoveUsesRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pendingMoveFrame as number);
    } else {
      clearTimeout(this.pendingMoveFrame as ReturnType<typeof setTimeout>);
    }
    this.pendingMoveFrame = undefined;
  }

  private post(message: GraphWorkerRequest): void {
    this.worker?.postMessage(message);
  }

  private terminateWorker(): void {
    this.cancelPendingMove();
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'dispose' } satisfies GraphWorkerRequest);
      } catch {
        // Ignore postMessage failure on terminated worker.
      }
      this.worker.terminate();
      this.worker = null;
    }
    this.isolated = false;
    for (const resolve of this.pendingCommits.values()) resolve();
    this.pendingCommits.clear();
  }

  private unmountCanvas(): void {
    this.terminateWorker();
    if (this.local) {
      this.local.dispose();
      this.local = null;
    }
  }
}
