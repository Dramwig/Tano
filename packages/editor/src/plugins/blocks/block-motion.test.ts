// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Schema } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import { blockMotion, blockMotionKey } from './block-motion';

const schema = new Schema({ nodes: {
  doc: { content: 'paragraph+' }, paragraph: { content: 'text*', toDOM: () => ['p', 0] }, text: {},
} });
type Call = { element: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions };
let calls: Call[] = [];
let reduced = false;
const row = 30;
beforeEach(() => {
  calls = []; reduced = false;
  vi.stubGlobal('matchMedia', () => ({ get matches() { return reduced; }, addEventListener() {} }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
    calls.push({ element: this, frames, options });
    return { cancel() {}, onfinish: null, oncancel: null } as unknown as Animation;
  } });
  // One block per 30px row; the editor itself spans the viewport.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    const parent = this.parentElement;
    const index = this.matches('.ProseMirror') || !parent ? -1 : [...parent.children].indexOf(this);
    const top = index < 0 ? 0 : index * row;
    const height = index < 0 ? 600 : row;
    return { x: 0, y: top, left: 0, top, right: 600, bottom: top + height, width: 600, height, toJSON() {} } as DOMRect;
  });
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  document.body.innerHTML = '';
});
function editor(...texts: string[]) {
  const root = document.createElement('div'); document.body.append(root);
  const doc = schema.node('doc', null, texts.map(text => schema.node('paragraph', null, text ? [schema.text(text)] : [])));
  return new EditorView(root, { state: EditorState.create({ doc, plugins: [blockMotion()] }) });
}
const translated = (element: Element) => calls.some(call => call.element === element && 'translate' in call.frames[0]! && !('opacity' in call.frames[0]!));
const risen = (element: Element) => calls.some(call => call.element === element && call.frames[0]!.opacity === 0);

it('keeps plain typing on the fast path', () => {
  const view = editor('alpha', 'beta');
  view.dispatch(view.state.tr.insertText('!', 6));
  expect(calls).toEqual([]);
  view.destroy();
});
it('rises a split paragraph in and glides the blocks below it', () => {
  const view = editor('alpha', 'beta');
  view.dispatch(view.state.tr.split(3));
  const blocks = [...view.dom.children];
  expect(blocks).toHaveLength(3);
  expect(risen(blocks[1]!)).toBe(true);
  expect(translated(blocks[2]!)).toBe(true);
  expect(risen(blocks[0]!)).toBe(false);
  view.destroy();
});
it('ghosts a removed block outside the ProseMirror DOM and closes the gap', () => {
  const view = editor('alpha', 'beta', 'gamma');
  view.dispatch(view.state.tr.delete(7, 13));
  const ghost = document.querySelector<HTMLElement>('[data-motion-ghost]');
  expect(ghost?.textContent).toBe('beta');
  expect(view.dom.contains(ghost)).toBe(false);
  expect(ghost!.closest('.tano-block-ghost-layer')).not.toBeNull();
  expect(translated(view.dom.children[1]!)).toBe(true);
  expect(view.state.doc.textContent).toBe('alphagamma');
  view.destroy();
});
it('does nothing when the user prefers reduced motion', () => {
  reduced = true;
  const view = editor('alpha', 'beta');
  view.dispatch(view.state.tr.split(3));
  view.dispatch(view.state.tr.delete(0, 7));
  expect(calls).toEqual([]);
  expect(document.querySelector('[data-motion-ghost]')).toBeNull();
  view.destroy();
});

it('skips identical whole-document replacements and collaboration initial sync resets even on short documents', () => {
  const view = editor('124242342', '234234');
  const identical = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('124242342')]),
    schema.node('paragraph', null, [schema.text('234234')]),
  ]);
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, identical.content));
  expect(calls).toEqual([]);
  expect(document.querySelector('[data-motion-ghost]')).toBeNull();

  const updated = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('synced-a')]),
    schema.node('paragraph', null, [schema.text('synced-b')]),
  ]);
  view.dispatch(
    view.state.tr
      .replaceWith(0, view.state.doc.content.size, updated.content)
      .setMeta('y-sync$', { isChangeOrigin: true, binding: {} }),
  );
  expect(calls).toEqual([]);
  expect(document.querySelector('[data-motion-ghost]')).toBeNull();

  const external = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('external-a')]),
    schema.node('paragraph', null, [schema.text('external-b')]),
  ]);
  view.dispatch(
    view.state.tr
      .replaceWith(0, view.state.doc.content.size, external.content)
      .setMeta(blockMotionKey, false),
  );
  expect(calls).toEqual([]);
  expect(document.querySelector('[data-motion-ghost]')).toBeNull();
  view.destroy();
});

describe('in-block height changes', () => {
  type Observed = { callback: ResizeObserverCallback; targets: Set<Element> };
  let observers: Observed[] = [];
  beforeEach(() => {
    observers = [];
    vi.stubGlobal('ResizeObserver', class {
      private record: Observed;
      constructor(callback: ResizeObserverCallback) { this.record = { callback, targets: new Set() }; observers.push(this.record); }
      observe(target: Element) { this.record.targets.add(target); }
      unobserve(target: Element) { this.record.targets.delete(target); }
      disconnect() { this.record.targets.clear(); }
    });
  });
  const resize = (element: Element, height: number) => {
    for (const observer of observers) if (observer.targets.has(element))
      observer.callback([{ target: element, borderBoxSize: [{ blockSize: height, inlineSize: 600 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  };
  const caretIn = (view: EditorView, pos: number) => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));

  it('glides the blocks below when typing wraps a line', () => {
    const view = editor('alpha', 'beta', 'gamma');
    caretIn(view, 6);
    const [first, second, third] = [...view.dom.children] as HTMLElement[];
    resize(first!, 30); // initial observation
    view.dispatch(view.state.tr.insertText(' and more', 6));
    resize(first!, 60);
    expect(translated(second!)).toBe(true);
    expect(translated(third!)).toBe(true);
    const frames = calls.find(call => call.element === second)!.frames;
    expect(frames[0]!.translate).toBe('0 -30px');
    view.destroy();
  });
  it('ignores height changes that no edit caused', () => {
    const view = editor('alpha', 'beta');
    caretIn(view, 6);
    const first = view.dom.children[0]!;
    resize(first, 30);
    resize(first, 60); // e.g. the window got narrower
    expect(calls).toEqual([]);
    view.destroy();
  });
});
