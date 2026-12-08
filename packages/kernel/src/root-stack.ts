// SPDX-License-Identifier: Apache-2.0
import type { ModuleScope } from './scope.js';
import type { Disposer, ModuleManifest } from './types.js';

export type TakeoverRenderer = (bar: HTMLElement, manifest: ModuleManifest, exit: () => void) => Disposer | void;

interface Visibility {
  value: string;
  priority: string;
  inert: boolean;
  ariaHidden: string | null;
}

export interface RootMount {
  scope: ModuleScope;
  element: HTMLElement;
  content: HTMLElement;
  takeover: boolean;
  hidden?: Visibility;
  barCleanup?: Disposer;
}

function hide(mount: RootMount) {
  if (mount.hidden) return;
  const { element } = mount;
  mount.hidden = {
    value: element.style.getPropertyValue('visibility'),
    priority: element.style.getPropertyPriority('visibility'),
    inert: element.hasAttribute('inert'),
    ariaHidden: element.getAttribute('aria-hidden'),
  };
  element.style.setProperty('visibility', 'hidden', 'important');
  element.setAttribute('inert', '');
  element.setAttribute('aria-hidden', 'true');
}

function reveal(mount: RootMount) {
  const { element, hidden } = mount;
  if (!hidden) return;
  element.style.setProperty('visibility', hidden.value, hidden.priority);
  element.toggleAttribute('inert', hidden.inert);
  if (hidden.ariaHidden === null) element.removeAttribute('aria-hidden');
  else element.setAttribute('aria-hidden', hidden.ariaHidden);
  mount.hidden = undefined;
}

export class RootStack {
  readonly #mounts: RootMount[] = [];
  readonly #overlays = new Set<RootMount>();
  #host?: HTMLElement;
  #originalPosition?: { value: string; priority: string };
  #topTakeover?: RootMount;

  constructor(
    private readonly exit?: () => void,
    private readonly renderBar?: TakeoverRenderer,
    private readonly onTakeover?: (manifest: ModuleManifest | undefined) => void,
  ) {}

  attach(host: HTMLElement) {
    if (this.#host && this.#host !== host) throw new Error('A root host is already attached');
    this.#host = host;
  }

  get host(): HTMLElement {
    if (!this.#host) throw new Error('Attach a root host first');
    return this.#host;
  }

  get top(): RootMount | undefined {
    return this.#mounts.at(-1);
  }

  includes(scope: ModuleScope) {
    return this.#mounts.some(mount => mount.scope === scope);
  }

  inspect() {
    return this.#mounts.map(mount => mount.scope.manifest.id);
  }

  create(scope: ModuleScope, staged: boolean, takeover: boolean): RootMount {
    const doc = this.host.ownerDocument;
    const element = doc.createElement('div');
    let content = element;
    let barCleanup: Disposer | undefined;
    if (takeover) {
      element.dataset.kernelTakeover = scope.manifest.id;
      element.style.cssText = 'display:flex;flex-direction:column;background:var(--paper,#fff);color:var(--text,#222);z-index:2147483647';
      const bar = doc.createElement('header');
      bar.style.flex = 'none';
      content = doc.createElement('div');
      content.style.cssText = 'flex:1;min-height:0;overflow:hidden';
      element.append(bar, content);
      if (this.renderBar) {
        const cleanup = this.renderBar(bar, scope.manifest, () => this.exit?.());
        if (cleanup) barCleanup = cleanup;
      } else {
        const name = doc.createElement('span');
        name.textContent = scope.manifest.id;
        const exit = doc.createElement('button');
        exit.type = 'button';
        exit.textContent = 'Exit takeover';
        exit.addEventListener('click', () => this.exit?.());
        bar.append(name, exit);
      }
    }
    const mount = { scope, element, content, takeover, barCleanup };
    if (staged || takeover) {
      this.#attachOverlay(mount);
      element.style.position = 'absolute';
      element.style.inset = '0';
      hide(mount);
      this.host.append(element);
    } else {
      this.host.replaceChildren(element);
      this.publish(mount);
    }
    return mount;
  }

  publish(next: RootMount | undefined, previous?: ModuleScope) {
    const index = previous ? this.#mounts.findIndex(mount => mount.scope === previous) : -1;
    if (index >= 0) {
      const [replaced] = this.#mounts.splice(index, 1, ...(next ? [next] : []));
      replaced.element.remove();
    } else if (next) this.#mounts.push(next);
    if (next && !next.takeover && next.hidden) {
      next.element.style.removeProperty('position');
      next.element.style.removeProperty('inset');
      this.#dropOverlay(next);
    }
    this.#update();
  }

  remove(mount: RootMount) {
    const index = this.#mounts.indexOf(mount);
    if (index >= 0) this.#mounts.splice(index, 1);
    mount.element.remove();
    this.#dropOverlay(mount);
    if (index >= 0) this.#update();
  }

  #attachOverlay(mount: RootMount) {
    const { host } = this;
    const position = host.ownerDocument.defaultView?.getComputedStyle(host).position;
    if (!this.#overlays.size && (!position || position === 'static')) {
      this.#originalPosition = {
        value: host.style.getPropertyValue('position'),
        priority: host.style.getPropertyPriority('position'),
      };
      host.style.setProperty('position', 'relative');
    }
    this.#overlays.add(mount);
  }

  #dropOverlay(mount: RootMount) {
    if (!this.#overlays.delete(mount) || this.#overlays.size || !this.#originalPosition) return;
    const { value, priority } = this.#originalPosition;
    this.host.style.setProperty('position', value, priority);
    this.#originalPosition = undefined;
  }

  #update() {
    const top = this.top;
    for (const mount of this.#mounts) {
      if (mount === top) reveal(mount);
      else hide(mount);
    }
    const takeover = top?.takeover ? top : undefined;
    if (takeover === this.#topTakeover) return;
    this.#topTakeover = takeover;
    this.onTakeover?.(takeover?.scope.manifest);
  }
}
