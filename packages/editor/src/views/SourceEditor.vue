<script setup lang="ts">
import { useEditorWindow } from '../primitives/dom-context';
const window = useEditorWindow();
const document = window.document;

import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  defaultKeymap,
  history,
  historyField,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@codemirror/commands';
import { ChangeSet, Compartment, EditorState, RangeSet, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, gutterLineClass, highlightActiveLineGutter, keymap, lineNumbers, WidgetType } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { confirmEntryReferenceDrop, droppedEntryReferences, entryReferenceDragType, referenceMarkdown } from '@tano.page/protocol';
import type { CommentAnchor, ReferenceIdentity, ReferenceTarget } from '@tano.page/protocol';
import type { SuggestionDecorations } from '@tano.page/protocol';
import type { CommentGeometry } from '../core/layout/comment-projection';
import { mayCompleteSourceSpacing, sourceChanges, sourceSpacingPositions, type SourceHighlightChange, type SourceHighlightUpdate } from '../plugins/source/source-highlight';
import { SourceHighlightParser } from '../plugins/source/source-highlight-parser';
import { captureModeViewport, restoreModeViewport } from '../core/editor-mode';
import type { ModeSelection } from '../core/mode-selection';
import { splitFrontmatter } from '../markdown/syntax';
import { referenceInsertionPoint } from '../core/document-links';
import { continueMarkup, closeMarkupFence, closingBracket, normalizeMarkdownAutocomplete, selectionWrap, workspaceWrapping, chinesePreferencesToInputRules, matchInputRuleEdit, mapTextWithInputRules, mappedInputRuleKey, mappedInputRuleBeforeInput } from '../core/runtime';
import type { ActiveEditorInputRule, EditorPreferences, WorkspaceCapabilities } from '../core/runtime';
import { textSearchRanges } from '../core/search';

const setPageSearch = StateEffect.define<{ query: string; index: number }>();
const setReferenceFlash = StateEffect.define<{ from: number; to: number } | null>();
let referenceFlashTimer: ReturnType<typeof setTimeout> | undefined;
const referenceFlash = StateField.define({
  create: () => Decoration.none,
  update(previous, tr) {
    const request = tr.effects.find(effect => effect.is(setReferenceFlash));
    if (request) {
      const range = request.value;
      return range ? Decoration.set([Decoration.mark({ class: 'tano-reference-flash' }).range(range.from, range.to)]) : Decoration.none;
    }
    return tr.docChanged ? Decoration.none : previous;
  },
  provide: field => EditorView.decorations.from(field),
});
const pageSearch = StateField.define({
  create: () => ({ query: '', index: 0, ranges: Decoration.none }),
  update(previous, tr) {
    const request = tr.effects.find(effect => effect.is(setPageSearch))?.value;
    if (!request && !tr.docChanged) return previous;
    const { query, index } = request ?? previous;
    return { query, index, ranges: Decoration.set(
      textSearchRanges(tr.state.doc.toString(), query).map(({ from, to }, i) =>
        Decoration.mark({ class: `tano-search-match${i === index ? ' tano-search-current' : ''}` }).range(from, to)),
    ) };
  },
  provide: field => EditorView.decorations.from(field, value => value.ranges),
});

const props = defineProps<{
  modelValue: string;
  referenceTargets?: readonly ReferenceTarget[];
  contentRevision?: string;
  showAllLineNumbers?: boolean;
  preferences?: EditorPreferences;
  capabilities?: WorkspaceCapabilities;
  readonly: boolean;
  localNative: boolean;
  commentAnchors?: readonly { id: string; anchor: CommentAnchor }[];
  suggestionMarks?: SuggestionDecorations;
  inputRules?: readonly ActiveEditorInputRule[];
  translate?: (text: string) => string;
}>();
const t = (text: string) => props.translate ? props.translate(text) : text;
const emit = defineEmits<{
  ready: [];
  'update:modelValue': [value: string];
  files: [files: File[], requireImage: boolean, position: number];
  selectionChange: [selected: boolean];
}>();

const host = ref<HTMLElement>();
const readonlyMode = new Compartment();
const undoHistory = new Compartment();
const refreshCommentMarks = StateEffect.define<void>();
let view: EditorView | undefined;
let applyingModel = false;
let chineseCompositionRevision = 0;

class HeadingLineNumber extends GutterMarker {
  readonly elementClass: string;
  constructor(readonly level: string) {
    super();
    this.elementClass = `cm-source-${level}-gutter`;
  }
  eq(other: HeadingLineNumber) { return this.level === other.level; }
}
const setSyntax = StateEffect.define<SourceHighlightUpdate>();
const syntaxParser = new SourceHighlightParser((text, update) => {
  const current = view;
  if (!current || current.state.doc.toString() !== text) return;
  const scroll = current.dom.closest<HTMLElement>('.document-layout');
  const state = current.state;
  const anchor = {
    captureModeSelection: () => state.selection.main,
    restoreModeSelection: () => {},
    modeCursorTop: () => current.coordsAtPos(state.selection.main.head)?.top ?? null,
  };
  const headings: string[] = [];
  state.field(syntaxStyles).headings.between(update.from, update.to, (from, _to, marker) => {
    if (update.full || from < update.to) headings.push(`${from}:${marker.elementClass}`);
  });
  const nextHeadings = update.ranges.filter(range => /^heading-[1-6]$/.test(range.style))
    .map(range => `${state.doc.lineAt(range.from).from}:cm-source-${range.style}-gutter`);
  const headingsChanged = headings.join('|') !== nextHeadings.join('|');
  const bookmark = scroll && headingsChanged && captureModeViewport(anchor, scroll);
  current.dispatch({ effects: setSyntax.of(update) });
  // Heading styles can change wrapped line heights after the worker finishes.
  // Preserve the reading position in the workbench's outer scroll container.
  if (scroll && bookmark) void restoreModeViewport(anchor, scroll, bookmark, false,
    () => current === view && current.state.doc === state.doc && current.state.selection.eq(state.selection));
});
interface SourceSyntax { decorations: DecorationSet; headings: RangeSet<GutterMarker> }
function updateSyntax(previous: SourceSyntax, state: EditorState, update?: SourceHighlightUpdate): SourceSyntax {
  if (!update || (!update.full && update.from === update.to && !update.ranges.length)) return previous;
  const marks = [], headings = [];
  for (const range of update.ranges) {
    marks.push(Decoration.mark({ class: `cm-source-${range.style}` }).range(range.from, range.to));
    if (/^heading-[1-6]$/.test(range.style)) {
      const from = state.doc.lineAt(range.from).from;
      marks.push(Decoration.line({ class: `cm-source-${range.style}-line` }).range(from));
      headings.push(new HeadingLineNumber(range.style).range(from));
    }
  }
  const filter = (from: number) => from < update.from || from >= update.to;
  return {
    decorations: (update.full ? Decoration.none : previous.decorations).update({
      filterFrom: update.from, filterTo: update.to, filter, add: marks, sort: true,
    }),
    headings: (update.full ? RangeSet.empty : previous.headings).update({
      filterFrom: update.from, filterTo: update.to, filter, add: headings, sort: true,
    }),
  };
}
const syntaxStyles = StateField.define<SourceSyntax>({
  create: state => updateSyntax({ decorations: Decoration.none, headings: RangeSet.empty }, state,
    syntaxParser.parse(state.doc.toString(), props.capabilities?.features)),
  update(previous, tr) {
    const completed = tr.effects.find(effect => effect.is(setSyntax));
    if (completed) return updateSyntax(previous, tr.state, completed.value);
    if (!tr.docChanged && !tr.effects.some(effect => effect.is(refreshSyntax))) return previous;
    const changes: SourceHighlightChange[] = [];
    tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => changes.push({ from, to, insert: inserted.toString() }));
    const update = syntaxParser.parse(tr.state.doc.toString(), props.capabilities?.features, changes);
    // Existing marks follow edits immediately while the newest parse is pending.
    return updateSyntax({ decorations: previous.decorations.map(tr.changes), headings: previous.headings.map(tr.changes) }, tr.state, update);
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations),
});
const refreshSyntax = StateEffect.define<void>();
const headingLineNumbers = gutterLineClass.compute([syntaxStyles], state => state.field(syntaxStyles).headings);

const sourceStyles = StateField.define({
  create(state) {
    return decorations(state);
  },
  update(current, transaction) {
    return transaction.docChanged || transaction.effects.some(effect => effect.is(refreshCommentMarks))
      ? decorations(transaction.state) : current;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function decorations(state: EditorState) {
  if (!props.commentAnchors?.length && !props.suggestionMarks) return Decoration.none;
  const markdown = state.doc.toString();
  const ranges = [];
  for (const { id, anchor } of props.commentAnchors ?? []) {
    if (anchor.basis !== 'source' ||
        anchor.spans.some(span => markdown.slice(span.from, span.to) !== span.text)) continue;
    for (const span of anchor.spans)
      ranges.push(Decoration.mark({ class: 'cm-comment-mark', attributes: { 'data-comment-id': id } })
        .range(span.from, span.to));
  }
  if (props.suggestionMarks?.text === markdown) for (const range of props.suggestionMarks.ranges) {
    if (range.to > range.from) ranges.push(Decoration.mark({ class: range.inserted === undefined ? 'tano-suggestion-insert' : 'tano-suggestion-delete is-source-text', attributes: { 'data-suggestion-id': range.id } }).range(range.from, range.to));
    if (range.removed) ranges.push(Decoration.widget({ widget: new DeletedSuggestion(range.id, range.removed), side: -1 }).range(range.from));
    if (range.inserted) ranges.push(Decoration.widget({ widget: new DeletedSuggestion(range.id, range.inserted, true), side: -1 }).range(range.to));
  }
  return Decoration.set(ranges, true);
}

class DeletedSuggestion extends WidgetType {
  constructor(readonly id: string, readonly text: string, readonly inserted = false) { super(); }
  eq(other: DeletedSuggestion) { return other.id === this.id && other.text === this.text && other.inserted === this.inserted; }
  toDOM() {
    const element = document.createElement(this.inserted ? 'ins' : 'del');
    element.className = this.inserted ? 'tano-suggestion-insert' : 'tano-suggestion-delete';
    element.dataset.suggestionId = this.id;
    element.textContent = this.text;
    return element;
  }
  ignoreEvent() { return false; }
}
watch(() => props.suggestionMarks, () => view?.dispatch({ effects: refreshCommentMarks.of() }));
watch(() => JSON.stringify(props.capabilities?.features), () => view?.dispatch({ effects: refreshSyntax.of() }));

function fileHandler(event: Event, files: FileList | null | undefined, requireImage: boolean) {
  if (!props.localNative || props.readonly) return false;
  const selected = Array.from(files ?? []);
  if (!selected.length) return false;
  event.preventDefault();
  emit('files', selected, requireImage, cursor());
  return true;
}

function wrapSelectedSourceField(event: KeyboardEvent, current: EditorView) {
  const mapped = mappedInputRuleKey(event, activeInputRules(), 'source');
  const { from, to } = current.state.selection.main;
  if (mapped && insertChineseInput(current, from, to, event.key)) {
    event.preventDefault();
    return true;
  }
  if (event.ctrlKey || event.metaKey || event.altKey ||
      event.isComposing || event.keyCode === 229 || event.key === 'Process' || event.key === 'Unidentified') return false;
  if (!wrapSourceSelection(current, mappedChineseInput(event.key))) return false;
  event.preventDefault();
  return true;
}

function wrapSourceSelection(current: EditorView, text: string) {
  if (props.readonly || current.compositionStarted) return false;
  const selection = current.state.selection.main;
  if (selection.empty || current.state.selection.ranges.length !== 1) return false;
  const selected = current.state.sliceDoc(selection.from, selection.to);
  if (!selected || /[\r\n]/.test(selected)) return false;
  // A Markdown block field is line-scoped in source mode. Do not add syntax
  // around a selection that crosses into another field or block.
  const fromLine = current.state.doc.lineAt(selection.from).number;
  const toLine = current.state.doc.lineAt(selection.to - 1).number;
  if (fromLine !== toLine) return false;
  const source = current.state.doc.toString();
  const wrap = selectionWrap(selected, text, workspaceWrapping(props.preferences?.selectionWrapping, props.capabilities?.features),
    source.slice(0, selection.from), source.slice(selection.to));
  if (!wrap) return false;
  if (blockedSource(current, selection.from, selection.to)) return false;
  if (wrap.prefix) current.dispatch({
    changes: { from: selection.from, to: selection.to, insert: wrap.prefix + selected + wrap.suffix },
    selection: { anchor: selection.anchor + wrap.prefix.length, head: selection.head + wrap.prefix.length },
    userEvent: 'input.type',
  });
  return true;
}

const autoCloser = StateEffect.define<number>();
const autoClosers = StateField.define<number[]>({
 create: () => [],
 update(positions, tr) {
  const mapped = positions.filter(p => { let removed = false; tr.changes.iterChangedRanges((from, to) => { if (from <= p && to > p) removed = true; }); return !removed; }).map(p => tr.changes.mapPos(p, 1));
  for (const effect of tr.effects) if (effect.is(autoCloser)) mapped.push(effect.value);
  return mapped;
 }
});
/** Reuse the mapped syntax cache rather than reparsing Markdown on input. */
function blockedSource(current: EditorView, from: number, to = from, styles = ['code', 'math', 'frontmatter', 'html']) {
 let blocked = false;
 current.state.field(syntaxStyles).decorations.between(from, to, (start, end, decoration) => {
  if ((from === to ? start <= from : start < to) && end > from &&
      styles.some(style => decoration.spec.class === `cm-source-${style}`)) blocked = true;
 });
 return blocked;
}
function autocompleteKey(current: EditorView, key: 'Enter' | 'Backspace' | 'Shift-Enter') {
 if (props.readonly || current.compositionStarted || current.composing || current.state.selection.ranges.length !== 1 || !current.state.selection.main.empty) return false;
 const { head } = current.state.selection.main, line = current.state.doc.lineAt(head);
 const settings = normalizeMarkdownAutocomplete(props.preferences?.markdownAutocomplete);
 if (key === 'Backspace' && settings.bracketPairs && current.state.field(autoClosers).includes(head) && closingBracket('x', '', current.state.sliceDoc(head - 1, head)) === current.state.sliceDoc(head, head + 1)) {
  current.dispatch({ changes: { from: head - 1, to: head + 1 }, selection: { anchor: head - 1 }, userEvent: 'delete.backward', annotations: isolateHistory.of('full') }); return true;
 }
 if (key === 'Enter' && settings.fenceClosing && head === line.to &&
     (/^ {0,3}(`{3,}|~{3,})[^`]*$/.test(line.text) || (props.capabilities?.features?.math !== false && /^ {0,3}\$\$\s*$/.test(line.text))) &&
     !blockedSource(current, head, head, ['html', 'frontmatter'])) {
  const fence = closeMarkupFence(current.state.doc.toString(), line.from, props.capabilities?.features?.math !== false);
  if (fence) { current.dispatch({ changes: { from: head, insert: fence.insert }, selection: { anchor: head + fence.cursor }, userEvent: 'input', annotations: isolateHistory.of('full') }); return true; }
 }
 if (!settings.listContinuation) return false;
 if (key === 'Shift-Enter') { if (blockedSource(current, head)) return false; current.dispatch({ changes: { from: head, insert: '\n' }, selection: { anchor: head + 1 }, userEvent: 'input', annotations: isolateHistory.of('full') }); return true; }
 let edit = continueMarkup(line.text, head - line.from, { backspace: key === 'Backspace' });
 if (!edit || blockedSource(current, head)) return false;
 // Only empty nested items need the preceding list indentation.
 if (key === 'Enter' && edit.from === 0 && /^[ \t]+/.test(line.text))
  edit = continueMarkup(line.text, head - line.from, { previousLines: current.state.sliceDoc(0, line.from).split('\n') })!;
 current.dispatch({ changes: { from: line.from + edit.from, to: line.from + edit.to, insert: edit.insert }, selection: { anchor: line.from + edit.cursor }, userEvent: 'input', annotations: isolateHistory.of('full') }); return true;
}
function syntaxSource(current: EditorView, from: number, to: number, text: string, committed = false) {
 if (props.readonly || current.compositionStarted || current.composing || current.state.selection.ranges.length !== 1 || (!committed && from !== to)) return false;
 const line = current.state.doc.lineAt(from);
 const edit = matchInputRuleEdit(current.state.sliceDoc(line.from, from), text, activeInputRules(), 'source');
 if (!edit || blockedSource(current, from)) return false;
 if (!committed) current.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });
 const start = from - edit.deleteBefore;
 if (!completeSourceInput(current, start, from + text.length, edit.insert, { isolate: !committed }))
  current.dispatch({ changes: { from: start, to: from + text.length, insert: edit.insert }, selection: { anchor: start + edit.insert.length }, userEvent: 'input.type', ...(committed ? {} : { annotations: isolateHistory.of('before') }) });
 return true;
}
function activeInputRules(): readonly ActiveEditorInputRule[] {
  if (props.inputRules !== undefined) return props.inputRules;
  return chinesePreferencesToInputRules(props.preferences?.chineseInput, props.preferences?.selectionWrapping);
}
function mappedChineseInput(text: string) {
  return mapTextWithInputRules(text, activeInputRules(), 'source');
}
function insertChineseInput(current: EditorView, from: number, to: number, text: string, committed = false) {
  if (syntaxSource(current, from, to, text, committed)) return true;
  const mapped = mappedChineseInput(text);
  if (!props.readonly && !current.compositionStarted && !current.composing && (from === to || committed) && current.state.selection.ranges.length === 1 && normalizeMarkdownAutocomplete(props.preferences?.markdownAutocomplete).bracketPairs) {
   if (mapped.length === 1 && current.state.field(autoClosers).includes(from) && current.state.sliceDoc(from, from + 1) === mapped) {
    if (!completeSourceInput(current, from, from + 1, mapped, { committed: true })) current.dispatch({ selection: { anchor: from + 1 } });
    return true;
   }
   const close = closingBracket(current.state.sliceDoc(current.state.doc.lineAt(from).from, from), current.state.sliceDoc(from, from + 1), mapped);
   if (close && !blockedSource(current, from)) { current.dispatch({ changes: { from, to, insert: mapped + close }, selection: { anchor: from + 1 }, effects: autoCloser.of(from + 1), userEvent: 'input.type' }); return true; }
  }
  if (mapped !== text) return insertMappedChineseInput(current, from, to, mapped);
  return completeSourceInput(current, from, to, text, { committed });
}
function completeSourceInput(current: EditorView, from: number, to: number, text: string,
  { committed = false, isolate = false } = {}) {
  if (props.preferences?.completeTextSpacing !== true || props.readonly || current.compositionStarted ||
      current.composing || current.state.selection.ranges.length !== 1 || !text || /[\r\n]/.test(text)) return false;
  const state = current.state;
  const line = state.doc.lineAt(from);
  if (to > line.to) return false;
  const editedLine = line.text.slice(0, from - line.from) + text + line.text.slice(to - line.from);
  const caret = from + text.length;
  if (!mayCompleteSourceSpacing(editedLine, from - line.from, caret - line.from)) return false;
  const input = state.changes(committed ? [] : { from, to, insert: text });
  const edited = input.apply(state.doc);
  const positions = sourceSpacingPositions(edited.toString(), from, caret, props.capabilities);
  if (!positions.length) return false;
  const completion = ChangeSet.of(positions.map(at => ({ from: at, insert: ' ' })), edited.length);
  current.dispatch({
    changes: input.compose(completion),
    selection: { anchor: completion.mapPos(caret, -1) },
    userEvent: committed ? 'input.type.compose' : 'input.type',
    annotations: isolate ? isolateHistory.of('before') : undefined,
  });
  return true;
}
function insertMappedChineseInput(current: EditorView, from: number, to: number, mapped: string) {
  if (props.readonly || current.compositionStarted || current.state.selection.ranges.length !== 1) return false;
  if (from !== current.state.selection.main.from || to !== current.state.selection.main.to ||
      !wrapSourceSelection(current, mapped)) {
    if (!completeSourceInput(current, from, to, mapped)) current.dispatch({
      changes: { from, to, insert: mapped }, selection: { anchor: from + mapped.length }, userEvent: 'input.type',
    });
  }
  return true;
}
function finishChineseComposition(current: EditorView, text: string) {
  const revision = ++chineseCompositionRevision;
  if (!text) return;
  // Wait for CodeMirror's composition-end flush without yielding a browser frame.
  queueMicrotask(() => queueMicrotask(() => {
    if (revision !== chineseCompositionRevision || view !== current || props.readonly || current.compositionStarted || current.state.selection.ranges.length !== 1) return;
    const selection = current.state.selection.main;
    const to = selection.from, from = to - text.length;
    if (selection.empty && from >= 0 && current.state.sliceDoc(from, to) === text)
      insertChineseInput(current, from, to, text, true);
  }));
}

onMounted(() => {
  view = new EditorView({
    parent: host.value,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        undoHistory.of(history()),
        autoClosers,
        keymap.of([ ...(['Enter', 'Backspace', 'Shift-Enter'] as const).map(key => ({ key, run: (v: EditorView) => autocompleteKey(v, key) })), { ...indentWithTab, preventDefault: true }, ...defaultKeymap, ...historyKeymap]),
        lineNumbers(),
        highlightActiveLineGutter(),
        syntaxStyles,
        headingLineNumbers,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': t('Markdown 源码'), spellcheck: 'false' }),
        readonlyMode.of([
          EditorState.readOnly.of(props.readonly),
          EditorView.editable.of(!props.readonly),
        ]),
        sourceStyles,
        pageSearch,
        referenceFlash,
        // Chinese punctuation can arrive without a matching keydown.
        EditorView.inputHandler.of((current, from, to, text) => insertChineseInput(current, from, to, text)),
        EditorView.domEventHandlers({
          beforeinput: (event, current) => {
            const mapped = mappedInputRuleBeforeInput(event, activeInputRules(), 'source');
            if (mapped === null && (!event.cancelable || event.isComposing || event.inputType !== 'insertText' || !event.data)) return false;
            const ranges = event.getTargetRanges?.() ?? [];
            if (ranges.length > 1) return false;
            let { from, to } = current.state.selection.main;
            if (ranges.length) {
              const range = ranges[0]!;
              if (!current.contentDOM.contains(range.startContainer) || !current.contentDOM.contains(range.endContainer)) return false;
              from = current.posAtDOM(range.startContainer, range.startOffset);
              to = current.posAtDOM(range.endContainer, range.endOffset);
            }
            if (!event.isComposing && event.inputType === 'insertText' && event.data && insertChineseInput(current, from, to, event.data)) { event.preventDefault(); return true; }
            if (mapped === null) return false;
            if (from < 0 || to < from || to > current.state.doc.length || !insertMappedChineseInput(current, from, to, mapped)) return false;
            event.preventDefault();
            return true;
          },
          compositionstart: () => { chineseCompositionRevision++; return false; },
          compositionend: (event, current) => { finishChineseComposition(current, event.data); return false; },
          keydown: (event, current) => wrapSelectedSourceField(event, current),
          paste: (event) => fileHandler(event, event.clipboardData?.files, true),
          dragover: (event) => {
            if (props.readonly || !event.dataTransfer?.types.includes(entryReferenceDragType)) return false;
            event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; return true;
          },
          drop: (event, current) => {
            if (!event.dataTransfer?.types.includes(entryReferenceDragType)) return fileHandler(event, event.dataTransfer?.files, false);
            event.preventDefault(); event.stopPropagation();
            if (props.readonly) return true;
            const targets = droppedEntryReferences(event.dataTransfer.getData(entryReferenceDragType), props.referenceTargets ?? []);
            const insert = targets.map(target => referenceMarkdown(target, target.name)).join(' ');
            if (insert) {
              const from = current.posAtCoords({ x: event.clientX, y: event.clientY }) ?? current.state.selection.main.head;
              current.dispatch({ changes: { from, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.drop' });
              confirmEntryReferenceDrop(event);
              current.focus();
            }
            return true;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingModel)
            emit('update:modelValue', update.state.doc.toString());
          if (update.selectionSet || update.docChanged) emit('selectionChange', !update.state.selection.main.empty);
        }),
      ],
    }),
  });
  emit('ready');
});

onBeforeUnmount(() => { chineseCompositionRevision++; clearTimeout(referenceFlashTimer); syntaxParser.destroy(); view?.destroy(); view = undefined; });

watch(() => props.contentRevision, () => {
  if (!view) return;
  // Remove and reattach just the history field; do not recreate CodeMirror.
  view.dispatch({ effects: undoHistory.reconfigure([]) });
  view.dispatch({ effects: undoHistory.reconfigure(history()) });
});
watch(
  () => [props.modelValue, props.contentRevision] as const,
  ([value]) => {
    if (!view) return;
    const previous = view.state.doc.toString();
    const next = view.state.toText(value).toString();
    if (next === previous) return;
    // Map the selection and local undo steps through just the changed range.
    applyingModel = true;
    try {
      view.dispatch({
        changes: sourceChanges(previous, next),
        annotations: [Transaction.addToHistory.of(false), isolateHistory.of('full')],
      });
    } finally {
      applyingModel = false;
    }
  },
);

watch(
  () => props.readonly,
  (value) =>
    view?.dispatch({
      effects: readonlyMode.reconfigure([
        EditorState.readOnly.of(value),
        EditorView.editable.of(!value),
      ]),
    }),
);
watch(() => props.commentAnchors, () => view?.dispatch({ effects: refreshCommentMarks.of() }), { deep: true });
function commentSelection() {
  if (!view) return null;
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  const from = range.empty ? line.from : range.from;
  const to = range.empty ? line.to : range.to;
  if (from === to || !view.state.doc.sliceString(from, to).trim()) return null;
  const text = view.state.doc.toString();
  return { text, spans: [{ from, to, text: text.slice(from, to) }] };
}
function focusComment(anchor: CommentAnchor) {
  if (!view || anchor.basis !== 'source' || !anchor.spans.length) return false;
  const span = anchor.spans[0]!;
  if (view.state.doc.sliceString(span.from, span.to) !== span.text) return false;
  view.dispatch({ selection: { anchor: span.from, head: span.to }, scrollIntoView: true });
  view.focus();
  return true;
}
function commentGeometry(anchors = props.commentAnchors ?? []): CommentGeometry | null {
  if (!view) return null;
  const blocks = new Map<number, { key: string; ids: string[]; top: number; bottom: number }>();
  const text = view.state.doc.toString();
  for (const { id, anchor } of anchors) {
    if (anchor.basis !== 'source' || anchor.spans.some(span => text.slice(span.from, span.to) !== span.text)) continue;
    for (const span of anchor.spans) {
      const first = view.state.doc.lineAt(span.from).number;
      const last = view.state.doc.lineAt(span.to - 1).number;
      for (let number = first; number <= last; number++) {
        const line = view.state.doc.line(number);
        const start = view.coordsAtPos(line.from), end = view.coordsAtPos(line.to);
        if (!start || !end) continue;
        const block = blocks.get(line.from) ?? { key: String(line.from), ids: [], top: start.top, bottom: end.bottom };
        if (!block.ids.includes(id)) block.ids.push(id);
        blocks.set(line.from, block);
      }
    }
  }
  const rect = view.contentDOM.getBoundingClientRect();
  return { left: rect.left, right: rect.right, blocks: [...blocks.values()].sort((a, b) => a.top - b.top) };
}
function cursor() {
  return view?.state.selection.main.head ?? 0;
}
function captureTodoSelection() {
  const current = view;
  if (!current || props.readonly || current.state.selection.main.empty) return null;
  const { from, to } = current.state.selection.main;
  const content = current.state.doc.toString();
  const text = content.slice(from, to);
  if (!text.trim()) return null;
  const point = referenceInsertionPoint(content, to);
  return { text, insert: (identity: ReferenceIdentity, label: string) => {
    if (view !== current || props.readonly || current.state.doc.toString() !== content) return false;
    return insertText(`${point.prefix}${referenceMarkdown(identity, label)}${point.suffix}`, point.at);
  } };
}

function focus() {
  view?.focus();
}

function insertText(text: string, position = cursor()) {
  if (!view || props.readonly) return false;
  const at = Math.max(0, Math.min(position, view.state.doc.length));
  const insert = view.state.toText(text);
  view.dispatch({
    changes: { from: at, insert },
    selection: { anchor: at + insert.length },
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
  return true;
}

function canUndo() {
  return !!view && !props.readonly && undoDepth(view.state) > 0;
}

function undoLastChange() {
  if (!view || props.readonly) return false;
  const changed = undo(view);
  if (changed) view.focus();
  return changed;
}

function canRedo() {
  return !!view && !props.readonly && redoDepth(view.state) > 0;
}

function redoLastChange() {
  if (!view || props.readonly) return false;
  const changed = redo(view);
  if (changed) view.focus();
  return changed;
}

function jumpToLine(line: number, topMargin = 0) {
  if (!view) return;
  const position = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines))).from;
  view.dispatch({
    selection: { anchor: position },
    effects: EditorView.scrollIntoView(position, { y: 'start', yMargin: topMargin + 16 }),
  });
  view.focus();
}

function insertBlockAtStart() {
  if (!view || props.readonly) return;
  const { prefix } = splitFrontmatter(view.state.doc.toString());
  // Keep YAML at the start of the file, including a closing delimiter at EOF.
  const separator = prefix && !prefix.endsWith('\n') ? '\n' : '';
  const position = prefix.length;
  view.dispatch({
    changes: { from: position, insert: `${separator}\n\n` },
    annotations: isolateHistory.of('full'),
    selection: { anchor: position + separator.length },
    scrollIntoView: true,
  });
  view.focus();
}

function search(query: string, index = 0, scroll = true) {
  if (!view) return 0;
  const matches = textSearchRanges(view.state.doc.toString(), query);
  view.dispatch({ effects: [setPageSearch.of({ query, index }),
    ...(scroll && matches[index] ? [EditorView.scrollIntoView(matches[index]!.from, { y: 'center' })] : []),
  ] });
  return matches.length;
}
function replaceSearch(query: string, replacement: string, index: number | 'all') {
  if (!view || props.readonly) return { replaced: 0, index: 0 };
  const matches = textSearchRanges(view.state.doc.toString(), query);
  const selected = index === 'all' ? matches : matches[index] ? [matches[index]!] : [];
  if (!selected.length) return { replaced: 0, index: 0 };
  view.dispatch({
    changes: selected.map(({ from, to }) => ({ from, to, insert: replacement })),
    annotations: isolateHistory.of('full'),
  });
  const next = index === 'all' ? 0 : textSearchRanges(view.state.doc.toString(), query)
    .findIndex(match => match.from >= selected[0]!.from + replacement.length);
  return { replaced: selected.length, index: Math.max(0, next) };
}
function captureModeSelection(): ModeSelection | null {
  if (!view) return null;
  const { anchor, head } = view.state.selection.main;
  return { anchor, head };
}
function restoreModeSelection(selection: ModeSelection, focus = true) {
  if (!view) return;
  const clamp = (position: number) => Math.max(0, Math.min(position, view!.state.doc.length));
  const anchor = clamp(selection.anchor), head = clamp(selection.head);
  view.dispatch({
    selection: { anchor, head },
    effects: EditorView.scrollIntoView(head, { y: 'nearest' }),
  });
  if (focus) view.focus();
}
function revealSourceRange(range: { from: number; to: number }) {
  if (!view || range.from < 0 || range.to > view.state.doc.length || range.to <= range.from) return false;
  clearTimeout(referenceFlashTimer);
  view.dispatch({ effects: setReferenceFlash.of(null) });
  view.dispatch({ effects: [setReferenceFlash.of(range), EditorView.scrollIntoView(range.from, { y: 'center' })] });
  referenceFlashTimer = setTimeout(() => view?.dispatch({ effects: setReferenceFlash.of(null) }), 2400);
  return true;
}
defineExpose({
  captureTransferState: () => view ? {
    content: props.modelValue, revision: props.contentRevision,
    history: view.state.field(historyField), selection: view.state.selection,
  } : undefined,
  restoreTransferState: (value: unknown) => {
    const snapshot = value as { content: string; revision: unknown; history: unknown; selection: EditorState['selection'] } | undefined;
    if (!snapshot || !view || snapshot.content !== props.modelValue || snapshot.revision !== props.contentRevision) return;
    view.dispatch({ effects: undoHistory.reconfigure([]) });
    view.dispatch({
      effects: undoHistory.reconfigure([history(), historyField.init(() => snapshot.history)]),
      selection: snapshot.selection, annotations: Transaction.addToHistory.of(false),
    });
  },
  captureModeSelection,
  restoreModeSelection,
  revealSourceRange,
  modeCursorTop: () => view?.coordsAtPos(view.state.selection.main.head)?.top ?? null,
  applyPluginEdit: (before: string, after: string) => {
    if (!view || props.readonly || view.state.doc.toString() !== before) throw new Error(t('编辑器内容已变化，请重新读取文档'));
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: after }, annotations: isolateHistory.of('full') });
  },
  pluginSelection: () => {
    if (!view) return null;
    const { anchor, head } = view.state.selection.main;
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    return {
      from,
      to,
      empty: from === to,
      selectedText: view.state.sliceDoc(from, to),
      blockType: 'source',
    };
  },
  applyPluginSelectionEdit: (text: string, mode: 'insert' | 'replace') => {
    if (!view || props.readonly) throw new Error(t('当前编辑器不可编辑'));
    const { anchor, head } = view.state.selection.main;
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    const start = mode === 'insert' ? to : from;
    const nextPos = start + text.length;
    view.dispatch({
      changes: { from: start, to, insert: text },
      selection: { anchor: nextPos, head: nextPos },
      annotations: isolateHistory.of('full'),
    });
    return true;
  },
  search,
  replaceSearch,
  searchSelection: () => view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : '',
  assistantSelection: () => view?.state.selection.main.empty ? null : commentSelection(),
  captureTodoSelection,
  commentSelection,
  focusComment,
  commentGeometry,
  cursor,
  focus,
  insertText,
  canUndo,
  undoLastChange,
  canRedo,
  redoLastChange,
  jumpToLine,
  insertBlockAtStart,
});

</script>

<template>
  <div ref="host" class="source-editor" :class="{ 'show-all-line-numbers': showAllLineNumbers }" />
</template>
