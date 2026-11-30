import { createComposerHistory, type ComposerEditKind, type ComposerHistory, type ComposerSnapshot } from './composer-history';

/**
 * Single-layer composer editor.
 *
 * The composer used to be a transparent <textarea> laid over a mirror that drew
 * the inline references, which required both layers to agree on every glyph
 * width. Here a single contenteditable element owns both text and caret:
 * references are real, non-editable inline elements that take up their own
 * width, so nothing has to be kept in sync.
 *
 * The plain string (`value`) stays the source of truth. Every edit is applied to
 * that string first (from `beforeinput`), then the DOM is re-rendered from it, so
 * the undo stack sees every change. Edits the browser performs on its own (IME
 * composition, unknown input types) are read back from the DOM afterwards.
 */
export type ComposerEditorSegment =
  | { kind: 'text'; text: string }
  | { kind: 'reference'; text: string; key: string };

type ReferenceSegment = Extract<ComposerEditorSegment, { kind: 'reference' }>;

export interface ComposerEditorOptions {
  value?: string;
  maxLength?: number;
  /** Split the text into plain runs and atomic references; the runs must concatenate back to `text`. */
  segment(text: string): ComposerEditorSegment[];
  /** Fill a freshly created reference element (icon + name). */
  renderReference(host: HTMLElement, segment: ReferenceSegment): void;
  disposeReference?(host: HTMLElement): void;
  /** Text placed on the clipboard for a copied slice of the value. */
  clipboardText?(text: string): string;
  /** Fired after the user changed the value (typing, deleting, paste, undo…). */
  onChange?(value: string, inputType: string): void;
  onSelectionChange?(): void;
  onCompositionChange?(composing: boolean): void;
}

export type ComposerHistoryMode = 'record' | 'amend' | 'reset' | 'none';

/** Minimal caret API shared with code that used to talk to the textarea. */
export interface ComposerTextControl {
  focus(options?: FocusOptions): void;
  setSelectionRange(start: number, end: number, direction?: 'forward' | 'backward'): void;
}

interface Span { start: number; end: number }

const REFERENCE_ATTRIBUTE = 'data-composer-reference';
/**
 * Zero-width caret anchor. A caret at an element boundary next to a reference
 * (start/end of a line, between two references) is drawn by Chromium at the end
 * of the reference's own text, i.e. inside its padding. Putting a zero-width text
 * node there gives the caret real text to sit in, outside the reference's box.
 * Anchors never reach the value: every ZWSP is dropped when reading the DOM.
 */
const ANCHOR = '\u200B';
const anchors = /\u200B/g;
const TAIL_ATTRIBUTE = 'data-composer-tail';
const editors = new WeakMap<HTMLElement, ComposerEditor>();

/** The editor mounted on an element (used by tests and outside helpers). */
export function composerEditorOf(element: Element | null | undefined): ComposerEditor | undefined {
  return element instanceof HTMLElement ? editors.get(element) : undefined;
}

function isReference(node: Node | null): node is HTMLElement {
  return !!node && node.nodeType === 1 && (node as Element).hasAttribute(REFERENCE_ATTRIBUTE);
}
function isTail(node: Node | null) {
  return !!node && node.nodeType === 1 && (node as Element).hasAttribute(TAIL_ATTRIBUTE);
}
/** DOM offset of the `count`-th value character in a text node, stepping past caret anchors. */
function domOffset(value: string, count: number) {
  let index = 0;
  for (let seen = 0; index < value.length; index++) {
    if (value[index] === ANCHOR) continue;
    if (seen === count) break;
    seen++;
  }
  return index;
}
function isBlock(node: Node) {
  return node.nodeType === 1 && /^(DIV|P|LI|H[1-6]|BLOCKQUOTE|PRE)$/.test((node as Element).tagName);
}

const graphemes = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;
const words = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'word' }) : undefined;

export class ComposerEditor implements ComposerTextControl {
  readonly element: HTMLElement;
  private readonly options: ComposerEditorOptions;
  private readonly maxLength: number;
  private readonly history: ComposerHistory;
  private readonly referenceText = new WeakMap<HTMLElement, string>();
  private readonly tail: HTMLBRElement;
  private text: string;
  private start: number;
  private end: number;
  private direction: 'forward' | 'backward' = 'forward';
  private references: Span[] = [];
  private composing = false;
  private compositionBase: ComposerSnapshot | undefined;
  private writingSelection = false;
  private pointerDown = false;
  private readonly listeners: Array<[EventTarget, string, EventListener]> = [];

  constructor(element: HTMLElement, options: ComposerEditorOptions) {
    this.element = element;
    this.options = options;
    this.maxLength = options.maxLength ?? Infinity;
    this.text = options.value ?? '';
    this.start = this.end = this.text.length;
    this.history = createComposerHistory(this.text);
    this.tail = element.ownerDocument.createElement('br');
    this.tail.setAttribute(TAIL_ATTRIBUTE, '');
    element.setAttribute('contenteditable', 'true');
    element.setAttribute('spellcheck', 'false');
    element.setAttribute('autocorrect', 'off');
    element.setAttribute('autocapitalize', 'off');
    element.setAttribute('translate', 'no');
    if (!element.hasAttribute('role')) element.setAttribute('role', 'textbox');
    element.setAttribute('aria-multiline', 'true');
    element.replaceChildren(this.tail);
    this.render(true);
    const listen = (target: EventTarget, type: string, listener: (event: never) => void) => {
      const bound = listener.bind(this) as EventListener;
      target.addEventListener(type, bound);
      this.listeners.push([target, type, bound]);
    };
    listen(element, 'beforeinput', this.onBeforeInput);
    listen(element, 'input', this.onInput);
    listen(element, 'keydown', this.onKeyDown);
    listen(element, 'compositionstart', this.onCompositionStart);
    listen(element, 'compositionend', this.onCompositionEnd);
    listen(element, 'paste', this.onPaste);
    listen(element, 'copy', this.onCopy);
    listen(element, 'cut', this.onCut);
    listen(element, 'dragstart', this.onDragStart);
    listen(element, 'focus', this.onFocus);
    listen(element, 'mousedown', this.onMouseDown);
    listen(element.ownerDocument, 'selectionchange', this.onSelectionChange);
    editors.set(element, this);
  }

  destroy() {
    for (const [target, type, listener] of this.listeners) target.removeEventListener(type, listener);
    this.listeners.length = 0;
    for (const node of [...this.element.childNodes]) if (isReference(node)) this.options.disposeReference?.(node);
    editors.delete(this.element);
  }

  // ---- textarea-like surface -------------------------------------------------

  get value() { return this.text; }
  get selectionStart() { this.syncFromDom(); return this.start; }
  get selectionEnd() { this.syncFromDom(); return this.end; }
  get selectionDirection() { this.syncFromDom(); return this.direction; }
  get isComposing() { return this.composing; }
  get referenceSpans(): readonly Span[] { return this.references; }

  hasFocus() {
    return this.element.ownerDocument.activeElement === this.element;
  }

  focus(options?: FocusOptions) {
    if (!this.hasFocus()) this.element.focus(options);
    this.writeSelection(!options?.preventScroll);
  }

  setSelectionRange(start: number, end: number, direction: 'forward' | 'backward' = 'forward') {
    const span = this.expand(this.clamp(Math.min(start, end)), this.clamp(Math.max(start, end)));
    this.start = span.start;
    this.end = span.end;
    this.direction = direction;
    this.history.syncSelection(this.start, this.end);
    this.writeSelection(true);
  }

  /** Replace the value from outside (store updates, autocomplete, reference sync). */
  setValue(text: string, options: { history?: ComposerHistoryMode; selection?: readonly [number, number] } = {}) {
    const mode = options.history ?? 'record';
    const selection = options.selection ?? [text.length, text.length];
    const changed = text !== this.text;
    if (!changed && !options.selection && mode !== 'reset') return;
    this.text = text;
    if (!this.composing) this.render();
    const span = this.expand(this.clamp(selection[0]), this.clamp(selection[1]));
    this.start = span.start;
    this.end = span.end;
    this.direction = 'forward';
    const snapshot = { text, start: this.start, end: this.end };
    if (mode === 'reset') this.history.reset(snapshot);
    else if (mode === 'amend') this.history.amend(snapshot);
    else if (mode === 'record') this.history.record(snapshot, 'discrete');
    if (!this.composing) this.writeSelection(true);
  }

  /** Re-segment the current value (e.g. when the set of known references changed). */
  refresh() {
    if (!this.composing) {
      this.render();
      this.writeSelection(false);
    }
  }

  resetHistory() {
    this.history.reset({ text: this.text, start: this.start, end: this.end });
  }

  canUndo() { return this.history.canUndo(); }
  canRedo() { return this.history.canRedo(); }

  undo() { return this.travel(this.history.undo(), 'historyUndo'); }
  redo() { return this.travel(this.history.redo(), 'historyRedo'); }

  /** Insert text at the selection, as if typed or pasted. */
  insertText(text: string, kind: ComposerEditKind = 'discrete', inputType = 'insertText') {
    this.syncFromDom();
    this.replace(this.start, this.end, text, kind, inputType);
  }

  // ---- editing ---------------------------------------------------------------

  private travel(snapshot: ComposerSnapshot | null, inputType: string) {
    if (!snapshot || this.composing) return false;
    this.text = snapshot.text;
    this.render();
    const span = this.expand(this.clamp(snapshot.start), this.clamp(snapshot.end));
    this.start = span.start;
    this.end = span.end;
    this.direction = 'forward';
    this.writeSelection(true);
    this.options.onChange?.(this.text, inputType);
    return true;
  }

  private replace(start: number, end: number, insert: string, kind: ComposerEditKind, inputType: string) {
    const span = this.expand(start, end);
    const room = this.maxLength - (this.text.length - (span.end - span.start));
    let text = insert.replace(/\r\n?/g, '\n');
    if (text.length > room) text = text.slice(0, Math.max(0, room));
    if (!text && span.start === span.end) return;
    // A caret moved by the user since the last edit starts a new undo step.
    this.history.syncSelection(this.start, this.end);
    const caret = span.start + text.length;
    this.commit(this.text.slice(0, span.start) + text + this.text.slice(span.end), caret, caret, kind, inputType);
  }

  private commit(text: string, start: number, end: number, kind: ComposerEditKind, inputType: string) {
    this.text = text;
    this.render();
    const span = this.expand(this.clamp(start), this.clamp(end));
    this.start = span.start;
    this.end = span.end;
    this.direction = 'forward';
    this.history.record({ text, start: this.start, end: this.end }, kind);
    this.writeSelection(true);
    this.options.onChange?.(text, inputType);
  }

  /** Pick up whatever the browser changed by itself (IME, unhandled input types). */
  private reconcile(inputType: string, kind: ComposerEditKind, base?: ComposerSnapshot) {
    const text = this.serialize(this.element).slice(0, this.maxLength);
    let selection: Span | null = this.readDomSelection();
    // At compositionend the DOM selection can still sit where the composition began;
    // the committed text replaced the selection it started from, so derive the caret from that.
    if (base) {
      const caret = base.start + text.length - (base.text.length - (base.end - base.start));
      if (caret >= base.start && caret <= text.length && text.startsWith(base.text.slice(0, base.start))
        && text.endsWith(base.text.slice(base.end))) selection = { start: caret, end: caret };
    }
    if (text === this.text) {
      if (!this.isCanonical()) { this.render(); this.writeSelection(false); }
      return;
    }
    const caret = selection ?? { start: text.length, end: text.length };
    this.commit(text, caret.start, caret.end, kind, inputType);
  }

  private onBeforeInput(event: InputEvent) {
    const type = event.inputType;
    if (this.composing || type === 'insertCompositionText' || type === 'deleteCompositionText' || type === 'insertFromComposition') return;
    if (type === 'historyUndo' || type === 'historyRedo') {
      event.preventDefault();
      if (type === 'historyUndo') this.undo(); else this.redo();
      return;
    }
    if (type.startsWith('format')) { event.preventDefault(); return; }
    this.syncFromDom();
    if (type.startsWith('insert')) {
      const text = type === 'insertLineBreak' || type === 'insertParagraph'
        ? '\n'
        : event.data ?? event.dataTransfer?.getData('text/plain') ?? null;
      if (text === null) return;
      event.preventDefault();
      let span: Span = { start: this.start, end: this.end };
      if (type === 'insertReplacementText' || type === 'insertFromDrop') span = this.targetRange(event) ?? span;
      const kind: ComposerEditKind = type === 'insertText' && !text.includes('\n') ? 'insert' : 'discrete';
      this.replace(span.start, span.end, text, kind, type);
      return;
    }
    if (!type.startsWith('delete')) return;
    event.preventDefault();
    let { start, end } = this;
    if (start === end || type === 'deleteByDrag') {
      const target = this.targetRange(event);
      if (type === 'deleteContentBackward') start = this.previousBoundary(start);
      else if (type === 'deleteContentForward') end = this.nextBoundary(end);
      else if (target && target.start !== target.end) ({ start, end } = target);
      else if (type.startsWith('deleteWord')) {
        if (type.endsWith('Backward')) start = this.previousWord(start); else end = this.nextWord(end);
      } else if (type.endsWith('Backward')) start = this.lineStart(start);
      else if (type.endsWith('Forward')) end = this.lineEnd(end);
    }
    if (start === end) return;
    const kind: ComposerEditKind = type === 'deleteContentBackward' || type === 'deleteContentForward' ? 'delete' : 'discrete';
    this.replace(start, end, '', kind, type);
  }

  private onInput(event: Event) {
    if (this.composing) return;
    const type = (event as InputEvent).inputType ?? '';
    this.reconcile(type || 'insertText', type.startsWith('delete') ? 'delete' : 'insert');
  }

  private onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.ctrlKey && !event.metaKey) {
      this.stepOverReference(event);
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'z') {
      event.preventDefault();
      if (event.shiftKey) this.redo(); else this.undo();
    } else if (key === 'y' && !event.shiftKey) {
      event.preventDefault();
      this.redo();
    }
  }

  /**
   * Left/Right cross a reference in one press. Native movement would also stop
   * on the zero-width anchor beside it, which looks like a key press that did nothing.
   */
  private stepOverReference(event: KeyboardEvent) {
    this.syncFromDom();
    const backward = event.key === 'ArrowLeft';
    if (!event.shiftKey && this.start !== this.end) return;
    const anchor = this.direction === 'backward' ? this.end : this.start;
    const head = this.start === this.end ? this.start : this.direction === 'backward' ? this.start : this.end;
    const reference = this.references.find(span => backward ? span.end === head : span.start === head);
    if (!reference) return;
    event.preventDefault();
    const next = backward ? reference.start : reference.end;
    if (!event.shiftKey) this.setSelectionRange(next, next);
    else this.setSelectionRange(Math.min(anchor, next), Math.max(anchor, next), next < anchor ? 'backward' : 'forward');
    this.options.onSelectionChange?.();
  }

  private onCompositionStart() {
    this.syncFromDom();
    this.history.syncSelection(this.start, this.end);
    this.compositionBase = { text: this.text, start: this.start, end: this.end };
    this.composing = true;
    this.options.onCompositionChange?.(true);
  }

  private onCompositionEnd() {
    this.composing = false;
    const base = this.compositionBase;
    this.compositionBase = undefined;
    this.reconcile('insertFromComposition', 'insert', base);
    this.options.onCompositionChange?.(false);
  }

  private onPaste(event: ClipboardEvent) {
    const data = event.clipboardData;
    const text = !event.defaultPrevented && typeof data?.getData === 'function' ? data.getData('text/plain') : '';
    if (!text) return;
    // Paste as plain text only; rich HTML would otherwise land inside the editable element.
    event.preventDefault();
    this.insertText(text, 'discrete', 'insertFromPaste');
  }

  private clipboardSlice() {
    this.syncFromDom();
    if (this.start === this.end) return null;
    const slice = this.text.slice(this.start, this.end);
    return this.options.clipboardText ? this.options.clipboardText(slice) : slice;
  }

  private onCopy(event: ClipboardEvent) {
    const text = this.clipboardSlice();
    if (text === null || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', text);
  }

  private onCut(event: ClipboardEvent) {
    const text = this.clipboardSlice();
    if (text === null || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', text);
    this.replace(this.start, this.end, '', 'discrete', 'deleteByCut');
  }

  private onDragStart(event: DragEvent) {
    const text = this.clipboardSlice();
    if (!event.dataTransfer) return;
    // Dropping copies; moving text inside the composer would need two edits against a stale range.
    event.dataTransfer.effectAllowed = 'copy';
    if (text !== null) event.dataTransfer.setData('text/plain', text);
  }

  /**
   * Like a textarea, focusing by keyboard or script returns to the last caret
   * (browsers would put it at the start); a click places its own caret.
   */
  private onFocus() {
    if (this.pointerDown) return;
    queueMicrotask(() => { if (!this.pointerDown && !this.composing) this.writeSelection(false); });
  }

  /** Clicking a reference puts the caret on the nearer side (browsers always pick the end). */
  private onMouseDown(event: MouseEvent) {
    this.pointerDown = true;
    this.element.ownerDocument.addEventListener('mouseup', () => { this.pointerDown = false; }, { once: true, capture: true });
    if (event.button !== 0 || event.shiftKey || event.detail > 1 || !(event.target instanceof Element)) return;
    const reference = event.target.closest(`[${REFERENCE_ATTRIBUTE}]`);
    if (!reference || !this.element.contains(reference)) return;
    event.preventDefault();
    const rect = reference.getBoundingClientRect();
    const start = this.offsetBefore(reference);
    const caret = event.clientX < rect.left + rect.width / 2 ? start : start + this.serialize(reference).length;
    if (!this.hasFocus()) this.element.focus({ preventScroll: true });
    this.setSelectionRange(caret, caret);
    this.options.onSelectionChange?.();
  }

  private onSelectionChange() {
    if (this.writingSelection || this.composing || !this.hasFocus()) return;
    const selection = this.readDomSelection();
    if (!selection) return;
    this.start = selection.start;
    this.end = selection.end;
    this.direction = selection.direction;
    this.history.syncSelection(this.start, this.end);
    this.options.onSelectionChange?.();
  }

  // ---- boundaries ------------------------------------------------------------

  private clamp(position: number) {
    return Math.max(0, Math.min(this.text.length, Number.isFinite(position) ? position : this.text.length));
  }

  /** Grow a span so it never cuts a reference; a caret inside one moves to the nearer edge. */
  private expand(start: number, end: number): Span {
    let from = start;
    let to = end;
    for (const reference of this.references) {
      if (from === to && from > reference.start && from < reference.end) {
        const edge = from - reference.start < reference.end - from ? reference.start : reference.end;
        return { start: edge, end: edge };
      }
      if (reference.start < from && reference.end > from) from = reference.start;
      if (reference.start < to && reference.end > to) to = reference.end;
    }
    return { start: from, end: to };
  }

  private previousBoundary(position: number) {
    const reference = this.references.find(span => span.end === position);
    if (reference) return reference.start;
    if (position <= 0) return 0;
    if (graphemes) {
      let last = 0;
      for (const { index } of graphemes.segment(this.text.slice(Math.max(0, position - 32), position))) last = index;
      return Math.max(0, position - 32) + last;
    }
    const code = this.text.charCodeAt(position - 1);
    return position - (code >= 0xdc00 && code <= 0xdfff && position > 1 ? 2 : 1);
  }

  private nextBoundary(position: number) {
    const reference = this.references.find(span => span.start === position);
    if (reference) return reference.end;
    if (position >= this.text.length) return this.text.length;
    if (graphemes) {
      const first = graphemes.segment(this.text.slice(position, position + 32))[Symbol.iterator]().next().value;
      return position + (first?.segment.length ?? 1);
    }
    const code = this.text.charCodeAt(position);
    return position + (code >= 0xd800 && code <= 0xdbff ? 2 : 1);
  }

  private previousWord(position: number) {
    const reference = this.references.find(span => span.end === position);
    if (reference) return reference.start;
    const before = this.text.slice(0, position);
    if (!words) return before.replace(/\S*\s*$/u, '').length;
    const parts = [...words.segment(before)];
    let index = parts.length - 1;
    while (index > 0 && !parts[index]!.isWordLike && /^\s+$/u.test(parts[index]!.segment)) index--;
    return parts[index]?.index ?? 0;
  }

  private nextWord(position: number) {
    const reference = this.references.find(span => span.start === position);
    if (reference) return reference.end;
    const after = this.text.slice(position);
    if (!words) return position + (/^\s*\S*/u.exec(after)?.[0].length ?? 0);
    const parts = [...words.segment(after)];
    let index = 0;
    while (index < parts.length - 1 && !parts[index]!.isWordLike && /^\s+$/u.test(parts[index]!.segment)) index++;
    const part = parts[index];
    return part ? position + part.index + part.segment.length : position;
  }

  private lineStart(position: number) {
    const start = this.text.lastIndexOf('\n', position - 1) + 1;
    return start === position ? Math.max(0, position - 1) : start;
  }

  private lineEnd(position: number) {
    const found = this.text.indexOf('\n', position);
    const end = found < 0 ? this.text.length : found;
    return end === position ? Math.min(this.text.length, position + 1) : end;
  }

  // ---- DOM <-> model ---------------------------------------------------------

  private segments(): ComposerEditorSegment[] {
    const segments = this.text ? this.options.segment(this.text) : [];
    // Never trust a segmentation that does not round-trip.
    if (segments.map(segment => segment.text).join('') !== this.text) return this.text ? [{ kind: 'text', text: this.text }] : [];
    const merged: ComposerEditorSegment[] = [];
    for (const segment of segments) {
      if (!segment.text) continue;
      const last = merged[merged.length - 1];
      if (segment.kind === 'text' && last?.kind === 'text') last.text += segment.text;
      else merged.push({ ...segment });
    }
    return merged;
  }

  /** Segments plus a caret anchor wherever a reference has no text to hold the caret beside it. */
  private layout(segments: ComposerEditorSegment[]): Array<ComposerEditorSegment | { kind: 'anchor' }> {
    const nodes: Array<ComposerEditorSegment | { kind: 'anchor' }> = [];
    for (const [index, segment] of segments.entries()) {
      if (segment.kind === 'reference') {
        const previous = nodes[nodes.length - 1];
        if (!previous || previous.kind === 'reference' || (previous.kind === 'text' && previous.text.endsWith('\n'))) nodes.push({ kind: 'anchor' });
        nodes.push(segment);
        if (segments[index + 1]?.kind !== 'text') nodes.push({ kind: 'anchor' });
      } else nodes.push(segment);
    }
    return nodes;
  }

  private isCanonical(segments = this.segments()) {
    const layout = this.layout(segments);
    const nodes = this.element.childNodes;
    if (nodes.length !== layout.length + 1 || nodes[nodes.length - 1] !== this.tail) return false;
    return layout.every((item, index) => {
      const node = nodes[index]!;
      if (item.kind === 'anchor') return node.nodeType === 3 && node.nodeValue === ANCHOR;
      if (item.kind === 'text') return node.nodeType === 3 && node.nodeValue === item.text;
      return isReference(node) && node.dataset.referenceKey === item.key && this.referenceText.get(node) === item.text;
    });
  }

  private render(force = false) {
    const segments = this.segments();
    let position = 0;
    this.references = [];
    for (const segment of segments) {
      if (segment.kind === 'reference') this.references.push({ start: position, end: position + segment.text.length });
      position += segment.text.length;
    }
    this.element.toggleAttribute('data-empty', !this.text);
    if (!force && this.isCanonical(segments)) return;
    // Keep existing reference elements (and their rendered icons) where possible.
    const pool = new Map<string, HTMLElement[]>();
    for (const node of [...this.element.childNodes]) {
      if (!isReference(node)) continue;
      const id = `${node.dataset.referenceKey}\u0000${this.referenceText.get(node)}`;
      pool.set(id, [...(pool.get(id) ?? []), node]);
    }
    const document = this.element.ownerDocument;
    const nodes: Node[] = this.layout(segments).map(segment => {
      if (segment.kind === 'anchor') return document.createTextNode(ANCHOR);
      if (segment.kind === 'text') return document.createTextNode(segment.text);
      const reused = pool.get(`${segment.key}\u0000${segment.text}`)?.shift();
      if (reused) return reused;
      const host = document.createElement('span');
      host.setAttribute(REFERENCE_ATTRIBUTE, '');
      host.setAttribute('contenteditable', 'false');
      host.dataset.referenceKey = segment.key;
      this.referenceText.set(host, segment.text);
      this.options.renderReference(host, segment);
      return host;
    });
    this.writingSelection = true;
    this.element.replaceChildren(...nodes, this.tail);
    this.writingSelection = false;
    for (const leftovers of pool.values()) for (const node of leftovers) this.options.disposeReference?.(node);
  }

  private serialize(node: Node): string {
    if (node.nodeType === 3) return (node.nodeValue ?? '').replace(anchors, '');
    if (node.nodeType !== 1) return '';
    if (isReference(node)) return this.referenceText.get(node) ?? '';
    if (isTail(node)) return '';
    if ((node as Element).tagName === 'BR') return '\n';
    let text = '';
    for (const child of node.childNodes) {
      if (child !== node.firstChild && isBlock(child) && !text.endsWith('\n')) text += '\n';
      text += this.serialize(child);
    }
    return text;
  }

  private offsetBefore(node: Node): number {
    let total = 0;
    let current: Node | null = node;
    while (current && current !== this.element) {
      for (let sibling = current.previousSibling; sibling; sibling = sibling.previousSibling) total += this.serialize(sibling).length;
      current = current.parentNode;
    }
    return total;
  }

  private domToOffset(node: Node, offset: number): number {
    for (let current: Node | null = node; current && current !== this.element; current = current.parentNode) {
      if (isReference(current)) {
        const start = this.offsetBefore(current);
        return current === node && offset === 0 ? start : start + this.serialize(current).length;
      }
    }
    if (node.nodeType === 3) return this.offsetBefore(node) + (node.nodeValue ?? '').slice(0, offset).replace(anchors, '').length;
    let total = node === this.element ? 0 : this.offsetBefore(node);
    const children = node.childNodes;
    for (let index = 0; index < offset && index < children.length; index++) total += this.serialize(children[index]!).length;
    return total;
  }

  private offsetToDom(position: number): [Node, number] {
    let total = 0;
    const children = [...this.element.childNodes];
    for (const [index, child] of children.entries()) {
      if (child === this.tail) return [this.element, index];
      const length = this.serialize(child).length;
      if (child.nodeType === 3) {
        const value = child.nodeValue ?? '';
        // After a trailing newline the caret belongs to the next line: the next anchor, or before the tail.
        if (position === total + length && value.endsWith('\n')) {
          const next = children[index + 1];
          if (next && next !== this.tail && next.nodeType === 3) { total += length; continue; }
          return [this.element, index + 1];
        }
        if (position <= total + length) return [child, domOffset(value, position - total)];
      } else if (position <= total) return [this.element, index];
      total += length;
    }
    return [this.element, children.length];
  }

  private readDomSelection(): (Span & { direction: 'forward' | 'backward' }) | null {
    const selection = this.element.ownerDocument.getSelection();
    if (!selection?.rangeCount || !selection.anchorNode || !selection.focusNode) return null;
    if (!this.element.contains(selection.anchorNode) || !this.element.contains(selection.focusNode)) return null;
    const anchor = this.domToOffset(selection.anchorNode, selection.anchorOffset);
    const focus = this.domToOffset(selection.focusNode, selection.focusOffset);
    const span = this.expand(this.clamp(Math.min(anchor, focus)), this.clamp(Math.max(anchor, focus)));
    return { ...span, direction: focus < anchor ? 'backward' : 'forward' };
  }

  /** Refresh the model selection from the live DOM selection while focused. */
  private syncFromDom() {
    if (this.composing || !this.hasFocus()) return;
    const selection = this.readDomSelection();
    if (!selection) return;
    this.start = selection.start;
    this.end = selection.end;
    this.direction = selection.direction;
  }

  private targetRange(event: InputEvent): Span | null {
    const range = event.getTargetRanges?.()[0];
    if (!range || !this.element.contains(range.startContainer) || !this.element.contains(range.endContainer)) return null;
    const start = this.domToOffset(range.startContainer, range.startOffset);
    const end = this.domToOffset(range.endContainer, range.endOffset);
    return this.expand(this.clamp(Math.min(start, end)), this.clamp(Math.max(start, end)));
  }

  private writeSelection(reveal: boolean) {
    if (!this.hasFocus()) return;
    const selection = this.element.ownerDocument.getSelection();
    if (!selection) return;
    const [anchorNode, anchorOffset] = this.offsetToDom(this.direction === 'backward' ? this.end : this.start);
    const [focusNode, focusOffset] = this.offsetToDom(this.direction === 'backward' ? this.start : this.end);
    this.writingSelection = true;
    try {
      if (selection.anchorNode !== anchorNode || selection.anchorOffset !== anchorOffset
        || selection.focusNode !== focusNode || selection.focusOffset !== focusOffset) {
        selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      }
    } finally {
      this.writingSelection = false;
    }
    if (reveal) this.revealCaret(focusNode, focusOffset);
  }

  /** Programmatic selections do not scroll; keep the caret inside the scrollable box. */
  private revealCaret(node: Node, offset: number) {
    const element = this.element;
    if (element.scrollHeight <= element.clientHeight) return;
    if ((this.direction === 'backward' ? this.start : this.end) === this.text.length) {
      element.scrollTop = element.scrollHeight;
      return;
    }
    const range = element.ownerDocument.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    let rect = range.getClientRects?.()[0] as DOMRect | undefined;
    if (!rect || !rect.height) {
      // A collapsed range at an element boundary has no box; measure what sits next to it.
      const after = node === element ? element.childNodes[offset] : undefined;
      const before = node === element ? element.childNodes[offset - 1] : undefined;
      const neighbour = after?.nodeType === 1 ? after : before?.nodeType === 1 ? before : undefined;
      rect = (neighbour as Element | undefined)?.getBoundingClientRect();
    }
    if (!rect?.height) return;
    const box = element.getBoundingClientRect();
    if (rect.top < box.top) element.scrollTop -= box.top - rect.top;
    else if (rect.bottom > box.bottom) element.scrollTop += rect.bottom - box.bottom;
  }
}
