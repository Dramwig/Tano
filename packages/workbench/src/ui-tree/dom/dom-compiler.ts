// SPDX-License-Identifier: MIT
/**
 * Framework-agnostic AUTP Level 0 DOM/ARIA compiler (`@autp/dom` boundary).
 *
 * Compiles standard accessible HTML/ARIA into compact AUTP semantic trees with:
 * - Four zero-JS HTML attributes:
 *   1. `data-autp-id`     — explicit stable business ID (highest precedence, protocol-safe)
 *   2. `data-autp-risk`   — `"confirm"` | `"destructive"` safety gate
 *   3. `data-autp-ignore` — exclude decorative/noisy subtrees
 *   4. `data-autp-redact` — redact sensitive input values (plus `type="password"`)
 * - Automatic reuse of existing `data-testid` / `id` attributes for stable IDs.
 * - Dynamic counter badge stripping (e.g. `"收件箱 (3)"` → `"收件箱"`) to prevent ID drift.
 * - Landmark-first progressive disclosure (count summary when lazy, full scan on drill/query).
 * - Active Portal/Overlay auto-discovery (`dialog[open]`, `[role="dialog|alertdialog|menu|listbox"]`),
 *   including in-place non-teleported menus/dialogs inside containers without eager ARIA scan.
 */
import {
  UiTreeError,
  type UiActionDescriptor,
  type UiActionRisk,
  type UiStatePrimitive,
  type UiTreeNode,
} from '@tano/protocol/ui-tree';

export const AUTP_NODE_ATTR = 'data-autp-node';
export const AUTP_ID_ATTR = 'data-autp-id';
export const AUTP_RISK_ATTR = 'data-autp-risk';
export const AUTP_IGNORE_ATTR = 'data-autp-ignore';
export const AUTP_REDACT_ATTR = 'data-autp-redact';

const MAX_BASE_ID_LEN = 150;

export interface DomActionExecutionResult {
  message?: string;
}

export interface DomCompiledAction {
  name: string;
  description?: string;
  risk?: UiActionRisk;
  paramsSchema?: UiActionDescriptor['paramsSchema'];
  run: (args: Record<string, unknown>) => Promise<DomActionExecutionResult | void> | DomActionExecutionResult | void;
}

export interface DomScanOptions {
  /** Maximum interactive controls synthesized inside this container (default 32). */
  maxControls?: number;
  /** When true, top-level inspect only emits a control count + `*hasMore`; drill or query expands. */
  lazy?: boolean;
  /** Optional shared global ID set for cross-container collision deduplication. */
  usedIds?: Set<string>;
  /** Compile native controls even if a higher-tier declaration exists (tier ablation). */
  ignoreExplicitNodes?: boolean;
  /** Partition a page into disjoint native landmark scopes. */
  includeElement?: (element: HTMLElement) => boolean;
}

const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input:not([type="hidden"])',
  'textarea',
  'select',
  '[role="button"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]',
  '[role="tab"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
].join(', ');

const PORTAL_SELECTOR = [
  'dialog[open]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(', ');

export function isIgnoredByAutp(el: Element | null | undefined): boolean {
  if (!el) return true;
  if (el.closest(`[${AUTP_IGNORE_ATTR}], [data-autp-highlight]`)) return true;
  return false;
}

export function isElementVisible(el: Element | null | undefined): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[inert], [aria-hidden="true"]')) return false;
  if (isIgnoredByAutp(el)) return false;
  const view = el.ownerDocument?.defaultView;
  if (view) {
    const cs = view.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
    if (!isJsdom) return false;
  }
  return true;
}

export function isElementDisabled(el: HTMLElement): boolean {
  if ('disabled' in el && Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)) return true;
  return el.getAttribute('aria-disabled') === 'true';
}

export function readAutpRiskAttribute(el: HTMLElement): UiActionRisk | undefined {
  const raw = el.getAttribute(AUTP_RISK_ATTR)?.trim().toLowerCase();
  if (raw === 'read' || raw === 'reversible' || raw === 'confirm' || raw === 'destructive') {
    return raw;
  }
  return undefined;
}

export function isRedactedElement(el: HTMLElement): boolean {
  if (el.hasAttribute(AUTP_REDACT_ATTR) || el.closest(`[${AUTP_REDACT_ATTR}]`)) return true;
  return el instanceof HTMLInputElement && el.type.toLowerCase() === 'password';
}

function truncateName(raw: string): string {
  return raw.length > 64 ? `${raw.slice(0, 61)}…` : raw;
}

/** Strip trailing live count badges (e.g. "收件箱 (3)" or "通知 12") for stable ID hashing. */
function normalizeNameForStableId(raw: string): string {
  return raw
    .replace(/\s*[（(]\s*\d+\+?\s*[）)]\s*$/g, '')
    .replace(/\s+\d+\+?\s*$/g, '')
    .trim();
}

/** Extract visible label text from a wrapping `<label>` excluding embedded form controls' own option text. */
function readWrappingLabelText(el: HTMLElement): string {
  const wrappingLabel = el.closest('label');
  if (!wrappingLabel) return '';
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node === el) return;
    if (node.nodeType === 3 /* TEXT_NODE */) {
      const text = node.textContent?.trim();
      if (text) parts.push(text);
      return;
    }
    if (node.nodeType === 1 /* ELEMENT_NODE */) {
      const elem = node as Element;
      const tag = elem.tagName.toLowerCase();
      if (
        tag === 'select' ||
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'button' ||
        tag === 'script' ||
        tag === 'style' ||
        elem.getAttribute('aria-hidden') === 'true'
      ) {
        return;
      }
      for (const child of elem.childNodes) walk(child);
    }
  };
  walk(wrappingLabel);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function accessibleNameOf(el: HTMLElement): string {
  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) return truncateName(ariaLabel);

  const labelledBy = el.getAttribute('aria-labelledby')?.trim();
  if (labelledBy && el.ownerDocument) {
    const text = labelledBy
      .split(/\s+/)
      .map(id => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    if (text) return truncateName(text);
  }

  if (el.id && el.ownerDocument) {
    try {
      const labelEl = el.ownerDocument.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      const labelText = labelEl?.textContent?.trim();
      if (labelText) return truncateName(labelText);
    } catch {
      // ignore invalid CSS.escape edge cases
    }
  }

  // Wrapping `<label><input type="checkbox" /> 启用某选项</label>`
  const wrappingLabelText = readWrappingLabelText(el);
  if (wrappingLabelText) return truncateName(wrappingLabelText);

  const tooltip = el.getAttribute('data-tooltip')?.trim() || el.getAttribute('title')?.trim();
  if (tooltip) return truncateName(tooltip);

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const placeholder = el.placeholder?.trim();
    if (placeholder) return truncateName(placeholder);
  }

  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return truncateName(text);
}

function classifyControl(el: HTMLElement): {
  kind: string;
  isToggle: boolean;
  isInput: boolean;
  isClickable: boolean;
} {
  const role = el.getAttribute('role');
  const tag = el.tagName.toLowerCase();

  if (role === 'switch') {
    return { kind: 'switch', isToggle: true, isInput: false, isClickable: true };
  }
  if (role === 'radio' || (tag === 'input' && (el as HTMLInputElement).type === 'radio')) {
    return { kind: 'radio', isToggle: true, isInput: false, isClickable: true };
  }
  if (
    role === 'checkbox' ||
    role === 'menuitemcheckbox' ||
    role === 'menuitemradio' ||
    (tag === 'input' && (el as HTMLInputElement).type === 'checkbox')
  ) {
    return {
      kind: role === 'menuitemradio' ? 'menuitem' : 'checkbox',
      isToggle: true,
      isInput: false,
      isClickable: true,
    };
  }
  if (role === 'combobox') {
    const nativeInput = tag === 'input' || tag === 'textarea' || tag === 'select';
    return { kind: 'combobox', isToggle: false, isInput: nativeInput, isClickable: !nativeInput };
  }
  if (tag === 'select') {
    return { kind: 'select', isToggle: false, isInput: true, isClickable: false };
  }
  if (tag === 'textarea') {
    return { kind: 'input', isToggle: false, isInput: true, isClickable: false };
  }
  if (tag === 'input') {
    const inputType = ((el as HTMLInputElement).type || 'text').toLowerCase();
    if (inputType === 'button' || inputType === 'submit' || inputType === 'reset') {
      return { kind: 'button', isToggle: false, isInput: false, isClickable: true };
    }
    return { kind: 'input', isToggle: false, isInput: true, isClickable: false };
  }
  if (role === 'tab') return { kind: 'tab', isToggle: false, isInput: false, isClickable: true };
  if (role === 'option') return { kind: 'item', isToggle: false, isInput: false, isClickable: true };
  if (role === 'menuitem') return { kind: 'menuitem', isToggle: false, isInput: false, isClickable: true };
  if (tag === 'a') return { kind: 'link', isToggle: false, isInput: false, isClickable: true };
  return {
    kind: 'button',
    isToggle: false,
    isInput: false,
    isClickable: tag === 'button' || role === 'button',
  };
}

function readControlState(el: HTMLElement): Record<string, UiStatePrimitive> {
  const cls = classifyControl(el);
  const state: Record<string, UiStatePrimitive> = {};
  if (isElementDisabled(el)) state.disabled = true;

  const redacted = isRedactedElement(el);
  if (cls.isToggle) {
    const ariaChecked = el.getAttribute('aria-checked');
    if (ariaChecked === 'true' || ariaChecked === 'false') {
      state.checked = ariaChecked === 'true';
    } else if (el instanceof HTMLInputElement) {
      state.checked = el.checked;
    }
  } else if (cls.isInput) {
    if (redacted) {
      if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'password') {
        state.inputType = 'password';
      }
      state.redacted = true;
    } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const val = el.value ?? '';
      state.value = val.length > 80 ? `${val.slice(0, 77)}…` : val;
    }
  }

  const ariaSelected = el.getAttribute('aria-selected');
  if (ariaSelected === 'true') state.selected = true;
  const ariaPressed = el.getAttribute('aria-pressed');
  if (ariaPressed === 'true') state.active = true;
  const ariaExpanded = el.getAttribute('aria-expanded');
  if (ariaExpanded === 'true') state.expanded = true;
  const ariaCurrent = el.getAttribute('aria-current');
  if (ariaCurrent && ariaCurrent !== 'false') state.active = true;

  return state;
}

export function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  nextValue: string,
): void {
  const view = el.ownerDocument?.defaultView;
  const proto =
    el instanceof HTMLTextAreaElement
      ? view?.HTMLTextAreaElement?.prototype
      : el instanceof HTMLSelectElement
        ? view?.HTMLSelectElement?.prototype
        : view?.HTMLInputElement?.prototype;
  const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined;
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  const EventCtor = view?.Event ?? Event;
  el.dispatchEvent(new EventCtor('input', { bubbles: true }));
  el.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

export function inferDefaultElementActions(el: HTMLElement, label?: string): DomCompiledAction[] {
  if (isElementDisabled(el)) return [];
  const cls = classifyControl(el);
  const display = label || accessibleNameOf(el) || cls.kind;
  const explicitRisk = readAutpRiskAttribute(el) ?? 'reversible';

  if (cls.isToggle) {
    return [
      {
        name: 'toggle',
        description: `切换「${display}」开关状态`,
        risk: explicitRisk,
        run: () => {
          el.click();
          return { message: `已切换「${display}」` };
        },
      },
    ];
  }

  if (cls.isInput) {
    return [
      {
        name: 'set_value',
        description: `设置「${display}」的输入值`,
        risk: explicitRisk,
        paramsSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['value'],
          properties: { value: { type: 'string' } },
        },
        run: (args) => {
          if (typeof args.value !== 'string') {
            throw new UiTreeError('invalid_args', '参数 value 必须为字符串');
          }
          if (
            el instanceof HTMLInputElement ||
            el instanceof HTMLTextAreaElement ||
            el instanceof HTMLSelectElement
          ) {
            el.focus();
            setNativeInputValue(el, args.value);
            return { message: isRedactedElement(el) ? `已更新「${display}」` : `已更新「${display}」的值` };
          }
          throw new UiTreeError('action_not_supported', '节点不支持 set_value');
        },
      },
    ];
  }

  if (cls.isClickable) {
    return [
      {
        name: 'activate',
        description: `点击「${display}」`,
        risk: explicitRisk,
        run: () => {
          el.click();
          return { message: `已点击「${display}」` };
        },
      },
    ];
  }

  return [];
}

function stableHashHex(raw: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function safeIdSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._:/-]/g, '_');
}

/**
 * Guarantee any derived or user-provided `data-autp-id` strictly satisfies
 * AUTP's protocol ID invariant: `/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,160}$/`.
 */
export function normalizeAutpId(raw: string, fallbackPrefix = 'id:'): string {
  const trimmed = raw.trim();
  if (!trimmed) return `${fallbackPrefix}empty`;
  let cleaned = safeIdSegment(trimmed);
  const changed = cleaned !== trimmed;
  // Strip leading underscores/punctuation when constructing a clean ASCII stem, or add safe prefix.
  const hasLeadingAlnum = /^[a-zA-Z0-9]/.test(cleaned);
  if (changed) {
    const hash = stableHashHex(trimmed);
    const asciiStem = trimmed.replace(/[^a-zA-Z0-9._:/-]/g, '').replace(/^[^a-zA-Z0-9]+/, '');
    cleaned = asciiStem ? `${asciiStem.slice(0, 80)}-${hash}` : `${fallbackPrefix}${hash}`;
  } else if (!hasLeadingAlnum) {
    cleaned = `${fallbackPrefix}${cleaned}`;
  }
  if (cleaned.length > MAX_BASE_ID_LEN) {
    const hash = stableHashHex(trimmed);
    cleaned = `${cleaned.slice(0, MAX_BASE_ID_LEN - 9)}-${hash}`;
  }
  return cleaned;
}

function allocateUniqueId(base: string, usedIds: Set<string>): string {
  const normalized = normalizeAutpId(base);
  if (!usedIds.has(normalized)) {
    usedIds.add(normalized);
    return normalized;
  }
  let suffix = 2;
  while (true) {
    const suffixStr = `-${suffix}`;
    const candidate =
      normalized.length + suffixStr.length <= 160
        ? `${normalized}${suffixStr}`
        : `${normalized.slice(0, 160 - suffixStr.length)}${suffixStr}`;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
    suffix += 1;
  }
}

/**
 * Derive a deterministic, protocol-valid node ID following the AUTP Level 0 precedence ladder:
 * 1. `data-autp-id` (explicit zero-JS business ID)
 * 2. `data-testid` / `id` (reuse existing test & DOM identities)
 * 3. `aria-controls` / `name` + badge-normalized accessible name hash
 */
function deriveControlNodeId(
  el: HTMLElement,
  containerNodeId: string,
  kind: string,
  label: string,
): string {
  const autpId = el.getAttribute(AUTP_ID_ATTR)?.trim();
  if (autpId) return normalizeAutpId(autpId);

  const testId = el.getAttribute('data-testid')?.trim();
  if (testId) return normalizeAutpId(`aria:${containerNodeId}:${safeIdSegment(testId)}`);

  if (el.id) return normalizeAutpId(`aria:${containerNodeId}:${safeIdSegment(el.id)}`);

  const stableLabel = normalizeNameForStableId(label);
  const controls = el.getAttribute('aria-controls')?.trim() ?? '';
  const name = el.getAttribute('name')?.trim() ?? '';
  return normalizeAutpId(
    `aria:${containerNodeId}:${kind}-${stableHashHex(`${kind}|${stableLabel}|${controls}|${name}`)}`,
  );
}

function collectEligibleControls(containerEl: HTMLElement, options?: DomScanOptions): HTMLElement[] {
  const candidates = [...containerEl.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)];
  const eligible: HTMLElement[] = [];
  for (const el of candidates) {
    if (!isElementVisible(el)) continue;
    // Skip controls already declared by a descendant explicit `v-ui-node`.
    const closestExplicit = el.closest(`[${AUTP_NODE_ATTR}]`);
    if (!options?.ignoreExplicitNodes && closestExplicit && closestExplicit !== containerEl && containerEl.contains(closestExplicit)) {
      continue;
    }
    if (options?.includeElement && !options.includeElement(el)) continue;
    const cls = classifyControl(el);
    const label = accessibleNameOf(el);
    if (!label && !cls.isInput && !cls.isToggle) continue;
    eligible.push(el);
  }
  return eligible;
}

/** Fast count of eligible interactive controls inside a collapsed landmark. */
export function countAriaFallbackControls(containerEl: HTMLElement, options?: DomScanOptions): number {
  return collectEligibleControls(containerEl, options).length;
}

export interface AriaScanResult {
  nodes: UiTreeNode[];
  hasMore: boolean;
  elements: Map<string, HTMLElement>;
  actions: Map<string, DomCompiledAction[]>;
}

/**
 * Discovers visible interactive HTML/ARIA controls inside `containerEl` that
 * are NOT already owned by a nested explicit `[data-autp-node]` declaration.
 */
export function scanAriaFallbackControls(
  containerEl: HTMLElement,
  containerNodeId: string,
  options?: DomScanOptions,
  supportsVisualFallback?: boolean,
): AriaScanResult {
  const maxControls = options?.maxControls ?? 32;
  const usedIds = options?.usedIds ?? new Set<string>();
  const nodes: UiTreeNode[] = [];
  const elements = new Map<string, HTMLElement>();
  const actions = new Map<string, DomCompiledAction[]>();
  let hasMore = false;

  const eligible = collectEligibleControls(containerEl, options);
  for (const el of eligible) {
    if (nodes.length >= maxControls) {
      hasMore = true;
      break;
    }

    const cls = classifyControl(el);
    const label = accessibleNameOf(el);
    const baseId = deriveControlNodeId(el, containerNodeId, cls.kind, label);
    const nodeId = allocateUniqueId(baseId, usedIds);

    const actionDefs = inferDefaultElementActions(el, label);
    const descriptors: UiActionDescriptor[] = actionDefs.map(a => ({
      name: a.name,
      description: a.description ?? a.name,
      risk: a.risk ?? 'reversible',
      ...(a.paramsSchema ? { paramsSchema: a.paramsSchema } : {}),
    }));

    elements.set(nodeId, el);
    actions.set(nodeId, actionDefs);
    nodes.push({
      id: nodeId,
      kind: cls.kind,
      ...(label ? { label } : {}),
      state: {
        source: 'aria',
        ...readControlState(el),
      },
      ...(supportsVisualFallback ? { visualFallback: true } : {}),
      ...(descriptors.length ? { actions: descriptors } : {}),
    });
  }

  return { nodes, hasMore, elements, actions };
}

export interface DiscoveredPortal {
  id: string;
  kind: 'modal' | 'menu' | 'listbox';
  label: string;
  element: HTMLElement;
}

/**
 * Synthesizes a zero-config `dismiss` action for any Tier 0 discovered portal
 * (`dialog[open]`, `[role="dialog|alertdialog|menu|listbox"]`).
 */
export function createPortalDismissAction(portalEl: HTMLElement, label: string): DomCompiledAction {
  return {
    name: 'dismiss',
    description: `关闭浮层「${label}」`,
    risk: 'reversible',
    run: () => {
      if (portalEl instanceof HTMLDialogElement && typeof portalEl.close === 'function' && portalEl.open) {
        portalEl.close();
        return { message: `已关闭浮层「${label}」` };
      }
      const closeBtn = portalEl.querySelector<HTMLElement>(
        'button[aria-label*="关闭"], button[aria-label*="Close" i], [role="button"][aria-label*="关闭"]',
      );
      if (closeBtn && isElementVisible(closeBtn) && !isElementDisabled(closeBtn)) {
        closeBtn.click();
        return { message: `已关闭浮层「${label}」` };
      }
      const doc = portalEl.ownerDocument;
      const view = doc?.defaultView;
      const KeyEvent = view?.KeyboardEvent ?? KeyboardEvent;
      const target =
        doc?.activeElement instanceof HTMLElement && portalEl.contains(doc.activeElement)
          ? doc.activeElement
          : portalEl;
      target.dispatchEvent(new KeyEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      return { message: `已关闭浮层「${label}」` };
    },
  };
}

/**
 * Discovers open semantic portals/overlays (dialogs, menus, listboxes) in `doc`
 * that are NOT already managed by an explicit `v-ui-node` or eagerly scanned by
 * an enclosing `ariaFallback` container.
 */
export function scanActivePortals(
  doc: Document,
  registeredElements: ReadonlySet<HTMLElement>,
  eagerAriaContainers: ReadonlySet<HTMLElement> = new Set(),
  usedIds: Set<string> = new Set(),
): DiscoveredPortal[] {
  const raw = [...doc.querySelectorAll<HTMLElement>(PORTAL_SELECTOR)];
  const portals: DiscoveredPortal[] = [];

  for (const el of raw) {
    if (!isElementVisible(el)) continue;
    // Skip elements that are themselves registered `v-ui-node` nodes.
    if (el.hasAttribute(AUTP_NODE_ATTR) || registeredElements.has(el)) continue;
    // Skip sidebar compact drawer which is already represented by `sidebar`.
    if (el.matches('aside.sidebar')) continue;
    // Skip only if enclosed inside a container whose eager ARIA scan already covers this subtree.
    let insideEagerAria = false;
    for (const container of eagerAriaContainers) {
      if (container !== el && container.contains(el)) {
        insideEagerAria = true;
        break;
      }
    }
    if (insideEagerAria) continue;
    // Skip nested dialogs/menus inside another discovered portal.
    if (portals.some(p => p.element.contains(el))) continue;

    const role = el.getAttribute('role');
    const kind: DiscoveredPortal['kind'] =
      role === 'menu' ? 'menu' : role === 'listbox' ? 'listbox' : 'modal';

    const label =
      accessibleNameOf(el) ||
      (kind === 'menu' ? '菜单' : kind === 'listbox' ? '选项列表' : '弹窗');

    const autpId = el.getAttribute(AUTP_ID_ATTR)?.trim();
    const testId = el.getAttribute('data-testid')?.trim();
    const baseId = autpId
      ? normalizeAutpId(autpId)
      : testId
        ? normalizeAutpId(`portal:${kind}:${safeIdSegment(testId)}`)
        : el.id
          ? normalizeAutpId(`portal:${kind}:${safeIdSegment(el.id)}`)
          : normalizeAutpId(`portal:${kind}:${stableHashHex(`${kind}|${normalizeNameForStableId(label)}`)}`);

    const id = allocateUniqueId(baseId, usedIds);
    portals.push({ id, kind, label, element: el });
  }

  return portals;
}

export async function runCompiledActions(
  nodeId: string,
  action: string,
  args: Record<string, unknown>,
  defs: readonly DomCompiledAction[],
): Promise<DomActionExecutionResult | void> {
  const match = defs.find(item => item.name === action);
  if (!match) {
    throw new UiTreeError('action_not_supported', `节点 ${nodeId} 不支持动作 ${action}`);
  }
  return match.run(args);
}
