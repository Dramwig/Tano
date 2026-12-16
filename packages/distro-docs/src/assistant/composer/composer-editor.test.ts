// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerEditor, composerEditorOf, type ComposerEditorSegment } from './composer-editor';

const P = '\u2002';
let element: HTMLElement;
let editor: ComposerEditor;
afterEach(() => { editor?.destroy(); element?.remove(); });

/** `@token` runs wrapped in EN SPACE separators are references, like the assistant composer. */
function segment(text: string): ComposerEditorSegment[] {
  const out: ComposerEditorSegment[] = [];
  const pattern = new RegExp(`${P}@[^${P}\\s]+${P}`, 'g');
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) out.push({ kind: 'text', text: text.slice(last, match.index) });
    out.push({ kind: 'reference', text: match[0], key: match[0].trim() });
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

function mount(value = '', extra: Partial<ConstructorParameters<typeof ComposerEditor>[1]> = {}) {
  element = document.createElement('div');
  element.tabIndex = 0;
  document.body.append(element);
  const changes: string[] = [];
  editor = new ComposerEditor(element, {
    value,
    segment,
    renderReference: (host, reference) => { host.textContent = reference.text.trim().slice(1); },
    clipboardText: text => text.replaceAll(P, ' '),
    onChange: next => changes.push(next),
    ...extra,
  });
  editor.focus();
  return changes;
}
function input(inputType: string, data?: string) {
  const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  element.dispatchEvent(event);
  return event;
}
function type(text: string) { for (const character of text) input('insertText', character); }
function key(name: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  element.dispatchEvent(event);
  return event;
}

describe('ComposerEditor', () => {
  it('renders references as real, non-editable inline elements in a single layer', () => {
    mount(`看${P}@a.md${P}和`);
    const nodes = [...element.childNodes];
    expect(nodes.map(node => node.nodeName)).toEqual(['#text', 'SPAN', '#text', 'BR']);
    expect((nodes[1] as HTMLElement).getAttribute('contenteditable')).toBe('false');
    expect(nodes[1]!.textContent).toBe('a.md');
    expect(element.getAttribute('contenteditable')).toBe('true');
    expect(composerEditorOf(element)).toBe(editor);
  });

  it('gives the caret a zero-width text anchor beside references that have no neighbouring text', () => {
    mount(`${P}@a.md${P}${P}@b.md${P}`);
    const nodes = [...element.childNodes].map(node => node.nodeType === 3 ? JSON.stringify(node.nodeValue) : node.nodeName);
    // start, between the two references, and at the end — so the caret is never drawn inside a reference's padding
    expect(nodes).toEqual(['"\u200b"', 'SPAN', '"\u200b"', 'SPAN', '"\u200b"', 'BR']);
    const selection = window.getSelection()!;
    expect([selection.anchorNode?.nodeValue, selection.anchorOffset]).toEqual(['\u200b', 1]);
    type('x');
    expect(editor.value).toBe(`${P}@a.md${P}${P}@b.md${P}x`);
    expect(element.textContent).not.toContain('\u200bx');
    editor.setSelectionRange(0, 0);
    type('y');
    expect(editor.value).toBe(`y${P}@a.md${P}${P}@b.md${P}x`);
    expect(editor.value).not.toContain('\u200b');
  });

  it('applies typing through the model and undoes a continuous run in one step', () => {
    const changes = mount();
    type('1111111111111111');
    expect(editor.value).toBe('1111111111111111');
    expect(element.textContent).toBe('1111111111111111');
    expect(changes.at(-1)).toBe('1111111111111111');
    expect(key('z', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(editor.value).toBe('');
    expect(key('y', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(editor.value).toBe('1111111111111111');
    expect(input('historyUndo').defaultPrevented).toBe(true);
    expect(editor.value).toBe('');
  });

  it('deletes a reference as one unit and never leaves the caret inside it', () => {
    const reference = `${P}@a.md${P}`;
    mount(`x${reference}y`);
    // A caret inside a reference moves to the nearer edge.
    editor.setSelectionRange(3, 3);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([1, 1]);
    editor.setSelectionRange(6, 6);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([1 + reference.length, 1 + reference.length]);
    input('deleteContentBackward');
    expect(editor.value).toBe('xy');
    expect(editor.selectionStart).toBe(1);
    expect(element.querySelector('[data-composer-reference]')).toBeNull();
    editor.undo();
    editor.setSelectionRange(1, 1);
    input('deleteContentForward');
    expect(editor.value).toBe('xy');
    editor.undo();
    // A selection that cuts into a reference grows to cover it.
    editor.setSelectionRange(0, 3);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([0, 1 + reference.length]);
    input('deleteContentBackward');
    expect(editor.value).toBe('y');
  });

  it('splits undo steps on newlines and caret moves, and caps the length', () => {
    mount('', { maxLength: 6 });
    type('ab');
    input('insertLineBreak');
    type('cd');
    editor.setSelectionRange(0, 0);
    type('Z');
    expect(editor.value).toBe('Zab\ncd');
    type('overflow');
    expect(editor.value).toBe('Zab\ncd');
    const steps: string[] = [];
    while (editor.undo()) steps.push(editor.value);
    expect(steps).toEqual(['ab\ncd', 'ab\n', 'ab', '']);
  });

  it('reads IME compositions back from the DOM and puts the caret after the committed text', () => {
    mount(`前${P}@a.md${P}`);
    type('x');
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    // The browser writes the composition into the DOM itself.
    const text = document.createTextNode('你好');
    element.insertBefore(text, element.lastChild);
    window.getSelection()!.collapse(element, 0);
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
    expect(editor.value).toBe(`前${P}@a.md${P}x你好`);
    expect(editor.selectionStart).toBe(editor.value.length);
    // Typing and the committed composition form one continuous run.
    editor.undo();
    expect(editor.value).toBe(`前${P}@a.md${P}`);
  });

  it('pastes and copies plain text, keeping separators out of the clipboard', () => {
    mount(`a${P}@a.md${P}b`);
    editor.setSelectionRange(0, editor.value.length);
    const store = new Map<string, string>();
    const clipboardData = { getData: (type: string) => store.get(type) ?? '', setData: (type: string, value: string) => store.set(type, value) };
    const copy = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(copy, 'clipboardData', { value: clipboardData });
    element.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(true);
    expect(store.get('text/plain')).toBe('a @a.md b');
    editor.setSelectionRange(editor.value.length, editor.value.length);
    store.set('text/plain', '\r\nline');
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: clipboardData });
    element.dispatchEvent(paste);
    expect(editor.value).toBe(`a${P}@a.md${P}b\nline`);
  });

  it('keeps external value changes out of the DOM while composing and amends normalisation into the last step', () => {
    const onChange = vi.fn();
    mount('', { onChange });
    type('hi');
    editor.setValue('hi!', { history: 'amend' });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(element.textContent).toBe('hi!');
    editor.undo();
    expect(editor.value).toBe('');
    editor.redo();
    expect(editor.value).toBe('hi!');
    editor.setValue('', { history: 'reset' });
    expect(editor.canUndo()).toBe(false);
  });
});
