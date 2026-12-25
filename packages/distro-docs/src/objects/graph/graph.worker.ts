import { GraphEngine } from './graph-engine';
import type { GraphWorkerRequest, GraphWorkerResponse } from './graph-protocol';

function post(message: GraphWorkerResponse): void {
  self.postMessage(message);
}

const engine = new GraphEngine({
  onSnapshot: (snapshot) => post({ type: 'snapshot', snapshot }),
  onOpenNode: (id) => post({ type: 'openNode', id }),
});

self.onmessage = (event: MessageEvent<GraphWorkerRequest>) => {
  const msg = event.data;
  try {
    switch (msg.type) {
      case 'init':
        engine.setTheme(msg.theme);
        engine.resize(msg.width, msg.height, msg.dpr);
        engine.attachCanvas(msg.canvas);
        break;
      case 'resize':
        engine.resize(msg.width, msg.height, msg.dpr);
        break;
      case 'theme':
        engine.setTheme(msg.theme);
        break;
      case 'reducedMotion':
        engine.setReducedMotion(msg.reduced);
        break;
      case 'visible':
        engine.setVisible(msg.visible);
        break;
      case 'physics':
        engine.setPhysics(msg.physics);
        break;
      case 'showOrphans':
        engine.setShowOrphans(msg.show);
        break;
      case 'clearCache':
        engine.clearCache();
        break;
      case 'ingestContents':
        engine.ingestContents(msg.updates);
        break;
      case 'removeCachedIds':
        engine.removeCachedIds(msg.ids);
        break;
      case 'commitGraph':
        engine.commitGraph(msg.files, msg.relations);
        post({ type: 'committed', seq: msg.seq });
        break;
      case 'fit':
        engine.fit();
        break;
      case 'zoom':
        engine.zoom(msg.factor, msg.anchor);
        break;
      case 'panBy':
        engine.panBy(msg.dx, msg.dy);
        break;
      case 'wheel':
        engine.wheel(msg.deltaY, msg.deltaMode, msg.x, msg.y);
        break;
      case 'pointerDown':
        engine.pointerDown(msg.pointerId, msg.x, msg.y);
        break;
      case 'pointerMove':
        engine.pointerMove(msg.pointerId, msg.x, msg.y, msg.timestamp);
        break;
      case 'pointerUp':
        engine.pointerUp(msg.pointerId, msg.cancelled, msg.modKey);
        break;
      case 'pointerLeave':
        engine.pointerLeave();
        break;
      case 'cancelGesture':
        engine.cancelGesture(true);
        break;
      case 'focusNextNode':
        engine.focusNextNode(msg.reverse);
        break;
      case 'setFocusedNode':
        engine.setFocusedNode(msg.id);
        break;
      case 'openFocusedNode':
        engine.openFocusedNode();
        break;
      case 'clearSelection':
        engine.clearSelection();
        break;
      case 'dispose':
        engine.dispose();
        break;
    }
  } catch (reason) {
    post({
      type: 'error',
      message: reason instanceof Error ? reason.message : String(reason),
    });
  }
};
