// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, nextTick, ref } from 'vue';
import { createPinia } from 'pinia';
import { registerWorkbenchUiTreeHost } from '../../runtime';
import { WorkbenchUiTreeHost } from '../registry';
import { provideUiNodeRegistry, vUiNode } from '../vue';
import { scanAriaFallbackControls } from './index';

function createSkeletonHost(initialModals: Array<{ id: string; label: string }> = []) {
  return new WorkbenchUiTreeHost({
    hostName: 'Test Workbench',
    supportsVisualFallback: true,
    buildRoot() {
      return {
        focusedNodeId: 'workbench',
        root: {
          id: 'workbench',
          kind: 'app',
          label: 'Test',
          children: [
            {
              id: 'sidebar',
              kind: 'sidebar',
              children: [
                { id: 'sidebar:header', kind: 'section', label: '顶部快捷栏', children: [] },
                { id: 'sidebar:footer', kind: 'section', label: '侧栏底部栏', children: [] },
              ],
            },
            {
              id: 'modals',
              kind: 'modal_layer',
              state: { count: initialModals.length },
              children: initialModals.map(m => ({
                id: `modal:${m.id}`,
                kind: 'modal',
                label: m.label,
              })),
            },
          ],
        },
      };
    },
    executeAction() {
      throw new Error('should be handled by live registry');
    },
  });
}

describe('AUTP Level 0 DOM compiler & Level 1 Action-First standard', () => {
  it('keeps the compact sidebar drawer out of the modal layer while discovering other dialogs', async () => {
    const host = createSkeletonHost();
    const container = document.createElement('div');
    container.innerHTML = `
      <aside class="sidebar" role="dialog" aria-label="侧栏" data-autp-id="drawer:sidebar"></aside>
      <section role="dialog" aria-label="普通弹窗" data-autp-id="dialog:other"></section>
    `;
    document.body.appendChild(container);
    try {
      const snap = await host.inspect({ format: 'json', depth: 5 });
      const modals = snap.root?.children?.find(node => node.id === 'modals');
      expect(modals?.children?.map(node => node.id)).toEqual(['dialog:other']);
      expect(modals?.state?.count).toBe(1);
      expect(snap.root?.children?.filter(node => node.id === 'sidebar')).toHaveLength(1);
      expect(host.resolveNodeElement('drawer:sidebar')).toBeNull();
    } finally {
      container.remove();
    }
  });

  it('supports all 4 zero-JS data-autp-* attributes, data-testid reuse, and badge-stable IDs', () => {
    const container = document.createElement('div');
    container.innerHTML = `
      <button data-autp-id="action:purge" data-autp-risk="destructive">清空数据</button>
      <button data-testid="save-draft-btn">保存草稿</button>
      <input type="text" aria-label="访问令牌" data-autp-redact value="tok_live_secret" />
      <div data-autp-ignore>
        <button>装饰噪音按钮</button>
      </div>
      <button id="badge-btn">收件箱 (3)</button>
    `;
    document.body.appendChild(container);

    const first = scanAriaFallbackControls(container, 'panel', {}, true);
    const ids = first.nodes.map(n => n.id);
    expect(ids).toContain('action:purge');
    expect(ids).toContain('aria:panel:save-draft-btn');
    expect(first.nodes.some(n => n.label === '装饰噪音按钮')).toBe(false);

    const purge = first.nodes.find(n => n.id === 'action:purge');
    expect(purge?.actions?.[0]?.risk).toBe('destructive');

    const tokenInput = first.nodes.find(n => n.label === '访问令牌');
    expect(tokenInput?.state?.redacted).toBe(true);
    expect(tokenInput?.state?.value).toBeUndefined();

    // Dynamic count badge change should NOT change the derived stable ID
    const badgeNoId = document.createElement('div');
    badgeNoId.innerHTML = '<button>收件箱 (3)</button>';
    document.body.appendChild(badgeNoId);
    const idCount3 = scanAriaFallbackControls(badgeNoId, 'nav').nodes[0]?.id;
    badgeNoId.innerHTML = '<button>收件箱 (12)</button>';
    const idCount12 = scanAriaFallbackControls(badgeNoId, 'nav').nodes[0]?.id;
    expect(idCount3).toBeTruthy();
    expect(idCount3).toBe(idCount12);

    container.remove();
    badgeNoId.remove();
  });

  it('enforces lazy landmark disclosure on inspect, expands on drill/query/act, and gates data-autp-risk', async () => {
    const pinia = createPinia();
    const host = createSkeletonHost();
    const unregister = registerWorkbenchUiTreeHost(pinia, host);

    const helpClicked = vi.fn();
    const purgeClicked = vi.fn();

    const Root = defineComponent({
      setup() {
        provideUiNodeRegistry(host.getLiveRegistry());
        return { helpClicked, purgeClicked };
      },
      directives: { uiNode: vUiNode },
      template: `
        <div v-ui-node="{ id: 'sidebar:footer', parent: 'sidebar', kind: 'section', label: '侧栏底部栏', ariaFallback: { lazy: true }, defaultAction: false }">
          <button type="button" data-autp-id="footer:help" @click="helpClicked">帮助中心</button>
          <button type="button" data-autp-id="footer:purge" data-autp-risk="destructive" @click="purgeClicked">重置缓存</button>
        </div>
      `,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp(Root);
    app.use(pinia);
    app.mount(container);
    await nextTick();

    // Top-level inspect stays compact (controls=2 + *hasMore, children NOT flooded)
    const overview = await host.inspect({ format: 'compact', depth: 5 });
    expect(overview.compact).toContain('section#sidebar:footer "侧栏底部栏" (controls=2) *hasMore');
    expect(overview.compact).not.toContain('footer:help');

    // Drilling expands the landmark controls
    const drilled = await host.inspect({ nodeId: 'sidebar:footer', format: 'compact', depth: 2 });
    expect(drilled.compact).toContain('button#footer:help "帮助中心" (source=aria) [activate]');
    expect(drilled.compact).toContain('button#footer:purge "重置缓存" (source=aria) [activate!destructive]');

    // `ui.query` searches across collapsed lazy landmarks automatically
    const queried = await host.query({ labelContains: '帮助中心' });
    expect(queried.matches.map(m => m.id)).toContain('footer:help');

    // Direct `ui.act` on `data-autp-id` inside a lazy landmark works immediately
    const helpRes = await host.act({ nodeId: 'footer:help', action: 'activate' }, { access: 'review' });
    expect(helpRes.ok).toBe(true);
    expect(helpClicked).toHaveBeenCalledTimes(1);

    // Zero-JS `data-autp-risk="destructive"` is gated by AUTP confirmation policy
    const gated = await host.act({ nodeId: 'footer:purge', action: 'activate' }, { access: 'review' });
    expect(gated.ok).toBe(false);
    expect(gated.status).toBe('confirmation_required');
    expect(purgeClicked).not.toHaveBeenCalled();

    const approved = await host.act(
      { nodeId: 'footer:purge', action: 'activate' },
      { access: 'review', allowConfirmed: true },
    );
    expect(approved.ok).toBe(true);
    expect(purgeClicked).toHaveBeenCalledTimes(1);

    app.unmount();
    container.remove();
    unregister();
  });

  it('auto-discovers unannotated portals (menus & dialogs) and enriches skeleton modals without duplication', async () => {
    const host = createSkeletonHost([{ id: 'import', label: '导入文档' }]);

    const menuClicked = vi.fn();
    const importClicked = vi.fn();

    // Unannotated role="menu" portal (like AppMenu / Radix / AntD dropdown)
    const menuPortal = document.createElement('div');
    menuPortal.setAttribute('role', 'menu');
    menuPortal.setAttribute('aria-label', '主菜单');
    const menuItem = document.createElement('button');
    menuItem.setAttribute('role', 'menuitem');
    menuItem.textContent = '新建工作区';
    menuItem.addEventListener('click', menuClicked);
    menuPortal.appendChild(menuItem);
    document.body.appendChild(menuPortal);

    // Unannotated role="dialog" matching existing skeleton `modal:import`
    const importDialog = document.createElement('section');
    importDialog.setAttribute('role', 'dialog');
    importDialog.setAttribute('aria-label', '导入文档');
    const importBtn = document.createElement('button');
    importBtn.textContent = '选择文件';
    importBtn.addEventListener('click', importClicked);
    importDialog.appendChild(importBtn);
    document.body.appendChild(importDialog);

    const snap = await host.inspect({ format: 'json', depth: 6 });
    const modalsNode = snap.root?.children?.find(c => c.id === 'modals');
    expect(modalsNode?.children).toHaveLength(2); // modal:import (enriched) + portal:menu:* (discovered)

    const importNode = modalsNode?.children?.find(c => c.id === 'modal:import');
    expect(importNode?.children?.some(c => c.label === '选择文件')).toBe(true);
    expect(host.resolveNodeElement('modal:import')).toBe(importDialog);

    const menuNode = modalsNode?.children?.find(c => c.kind === 'menu');
    expect(menuNode?.label).toBe('主菜单');
    expect(host.resolveNodeElement(menuNode!.id)).toBe(menuPortal);

    const menuItemNode = menuNode?.children?.find(c => c.label === '新建工作区');
    expect(menuItemNode).toBeTruthy();

    const actMenu = await host.act({ nodeId: menuItemNode!.id, action: 'activate' }, { access: 'review' });
    expect(actMenu.ok).toBe(true);
    expect(menuClicked).toHaveBeenCalledTimes(1);

    const chooseBtnNode = importNode?.children?.find(c => c.label === '选择文件');
    const actImport = await host.act({ nodeId: chooseBtnNode!.id, action: 'activate' }, { access: 'review' });
    expect(actImport.ok).toBe(true);
    expect(importClicked).toHaveBeenCalledTimes(1);

    menuPortal.remove();
    importDialog.remove();
  });

  it('supports Action-First commandId binding reusing label, availability, and execution', async () => {
    const pinia = createPinia();
    const host = createSkeletonHost();
    const unregister = registerWorkbenchUiTreeHost(pinia, host);

    const cmdRun = vi.fn();
    const available = ref(true);
    host.getLiveRegistry().setCommandResolver((id) =>
      id === 'workbench.demo'
        ? { id, label: '演示命令', available: available.value, run: cmdRun }
        : undefined,
    );

    const Root = defineComponent({
      setup() {
        provideUiNodeRegistry(host.getLiveRegistry());
        return {};
      },
      directives: { uiNode: vUiNode },
      template: `
        <button
          v-ui-node="{ id: 'sidebar:btn:demo', parent: 'sidebar:header', kind: 'item', commandId: 'workbench.demo' }"
          type="button"
        >演示</button>
      `,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp(Root);
    app.use(pinia);
    app.mount(container);
    await nextTick();

    const snap = await host.inspect({ format: 'compact', depth: 5 });
    expect(snap.compact).toContain('item#sidebar:btn:demo "演示命令" (commandId=workbench.demo) [activate]');

    const res = await host.act({ nodeId: 'sidebar:btn:demo', action: 'activate' }, { access: 'review' });
    expect(res.ok).toBe(true);
    expect(cmdRun).toHaveBeenCalledTimes(1);

    // When command becomes unavailable, activate action is automatically omitted
    available.value = false;
    const disabledSnap = await host.inspect({ format: 'compact', depth: 5 });
    expect(disabledSnap.compact).toContain('item#sidebar:btn:demo "演示命令" (commandId=workbench.demo) *visual');
    expect(disabledSnap.compact).not.toContain('item#sidebar:btn:demo "演示命令" (commandId=workbench.demo) [activate]');

    app.unmount();
    container.remove();
    unregister();
  });

  it('normalizes non-ASCII/leading-symbol/overlong data-autp-id and deduplicates across containers without throwing', async () => {
    const pinia = createPinia();
    const host = createSkeletonHost();
    const unregister = registerWorkbenchUiTreeHost(pinia, host);

    const overlong = `very-long-id-${'a'.repeat(200)}`;
    const Root = defineComponent({
      setup() {
        provideUiNodeRegistry(host.getLiveRegistry());
        return { overlong };
      },
      directives: { uiNode: vUiNode },
      template: `
        <div>
          <section v-ui-node="{ id: 'sidebar:header', parent: 'sidebar', kind: 'section', ariaFallback: true, defaultAction: false }">
            <button type="button" data-autp-id="删除工作区">删除工作区</button>
            <button type="button" data-autp-id="_leading-underscore">前导下划线</button>
            <button type="button" :data-autp-id="overlong">超长 ID</button>
            <button type="button" data-autp-id="shared:submit">提交 A</button>
          </section>
          <section v-ui-node="{ id: 'sidebar:footer', parent: 'sidebar', kind: 'section', ariaFallback: true, defaultAction: false }">
            <button type="button" data-autp-id="shared:submit">提交 B</button>
          </section>
        </div>
      `,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp(Root);
    app.use(pinia);
    app.mount(container);
    await nextTick();

    // Must not throw `provider_error` on `indexAndPruneUiTree` validation!
    const snap = await host.inspect({ format: 'json', depth: 6 });
    const allIds: string[] = [];
    const walk = (n: NonNullable<typeof snap.root>) => {
      allIds.push(n.id);
      for (const c of n.children ?? []) walk(c);
    };
    walk(snap.root!);

    // All IDs strictly satisfy AUTP protocol VALID_ID_RE and are globally unique
    const validRe = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,160}$/;
    for (const id of allIds) {
      expect(id).toMatch(validRe);
    }
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(allIds).toContain('shared:submit');
    expect(allIds).toContain('shared:submit-2');

    app.unmount();
    container.remove();
    unregister();
  });

  it('preserves disabled controls as read-only, discovers in-place non-teleported menus, and handles wrapping labels + radio/combobox', async () => {
    const pinia = createPinia();
    const host = createSkeletonHost();
    const unregister = registerWorkbenchUiTreeHost(pinia, host);

    const inlineMenuClicked = vi.fn();

    const Root = defineComponent({
      setup() {
        provideUiNodeRegistry(host.getLiveRegistry());
        return { inlineMenuClicked };
      },
      directives: { uiNode: vUiNode },
      template: `
        <div>
          <!-- Parent v-ui-node WITHOUT ariaFallback containing an in-place (non-teleported) role="menu" -->
          <div v-ui-node="{ id: 'sidebar:header', parent: 'sidebar', kind: 'section', defaultAction: false }">
            <div role="menu" aria-label="就地菜单">
              <button type="button" role="menuitem" @click="inlineMenuClicked">就地菜单项</button>
            </div>
          </div>
          <!-- Container with disabled controls, wrapping label, role="radio", and role="combobox" -->
          <div v-ui-node="{ id: 'sidebar:footer', parent: 'sidebar', kind: 'section', ariaFallback: true, defaultAction: false }">
            <button type="button" disabled>暂不可用</button>
            <button type="button" aria-disabled="true">权限不足</button>
            <label><input type="checkbox" checked /> 启用暗黑模式</label>
            <label>字号选择 <select><option value="sm">小</option><option value="lg">大</option></select></label>
            <button type="button" role="radio" aria-checked="true">紧凑视图</button>
            <button type="button" role="combobox" aria-expanded="false">选择语言</button>
          </div>
        </div>
      `,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp(Root);
    app.use(pinia);
    app.mount(container);
    await nextTick();

    const snap = await host.inspect({ format: 'json', depth: 6 });

    // 1. In-place non-teleported menu inside a non-ariaFallback v-ui-node is discovered under modals!
    const modals = snap.root?.children?.find(c => c.id === 'modals');
    const inlineMenu = modals?.children?.find(c => c.kind === 'menu' && c.label === '就地菜单');
    expect(inlineMenu).toBeTruthy();
    const inlineItem = inlineMenu?.children?.find(c => c.label === '就地菜单项');
    expect(inlineItem).toBeTruthy();
    const clickRes = await host.act({ nodeId: inlineItem!.id, action: 'activate' }, { access: 'review' });
    expect(clickRes.ok).toBe(true);
    expect(inlineMenuClicked).toHaveBeenCalledTimes(1);

    // 2. Disabled controls appear with state.disabled=true and NO actions
    const sidebar = snap.root?.children?.find(c => c.id === 'sidebar');
    const footer = sidebar?.children?.find(c => c.id === 'sidebar:footer');
    const footerChildren = footer?.children ?? [];

    const disabledNative = footerChildren.find(c => c.label === '暂不可用');
    expect(disabledNative?.state?.disabled).toBe(true);
    expect(disabledNative?.actions ?? []).toHaveLength(0);

    const disabledAria = footerChildren.find(c => c.label === '权限不足');
    expect(disabledAria?.state?.disabled).toBe(true);
    expect(disabledAria?.actions ?? []).toHaveLength(0);

    // 3. Wrapping <label> text resolved cleanly (and <select> options excluded from label name)
    const checkbox = footerChildren.find(c => c.kind === 'checkbox');
    expect(checkbox?.label).toBe('启用暗黑模式');
    expect(checkbox?.state?.checked).toBe(true);

    const select = footerChildren.find(c => c.kind === 'select');
    expect(select?.label).toBe('字号选择');

    // 4. role="radio" and role="combobox" discovered properly
    const radio = footerChildren.find(c => c.kind === 'radio');
    expect(radio?.label).toBe('紧凑视图');
    expect(radio?.state?.checked).toBe(true);
    expect(radio?.actions?.map(a => a.name)).toContain('toggle');

    const combobox = footerChildren.find(c => c.kind === 'combobox');
    expect(combobox?.label).toBe('选择语言');
    expect(combobox?.actions?.map(a => a.name)).toContain('activate');

    app.unmount();
    container.remove();
    unregister();
  });

  it('advances revision on out-of-band human/DOM mutations (MVCC) and provides zero-config portal dismiss', async () => {
    const host = createSkeletonHost();
    const snap1 = await host.inspect({ format: 'json', depth: 5 });
    expect(snap1.revision).toBe(1);

    // Idempotent inspect without UI mutation keeps revision=1
    const snapSame = await host.inspect({ format: 'json', depth: 5 });
    expect(snapSame.revision).toBe(1);

    // Out-of-band DOM mutation: human opens an unannotated dropdown menu!
    const dropdown = document.createElement('div');
    dropdown.setAttribute('role', 'menu');
    dropdown.setAttribute('aria-label', '排序菜单');
    let dismissedByEsc = false;
    dropdown.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        dismissedByEsc = true;
        dropdown.remove();
      }
    });
    const item = document.createElement('button');
    item.setAttribute('role', 'menuitem');
    item.textContent = '按修改时间';
    dropdown.appendChild(item);
    document.body.appendChild(dropdown);

    // Stale positional ref from rev=1 MUST be rejected safely because out-of-band UI changed!
    const staleAct = await host.act(
      { nodeId: 'n2', action: 'dismiss', expectedRevision: 1 },
      { access: 'review' },
    );
    expect(staleAct.ok).toBe(false);
    expect(staleAct.code).toBe('stale_revision');
    expect(staleAct.revision).toBe(2);

    // Fresh inspect sees rev=2 and the discovered portal's zero-config `dismiss` action
    const snap2 = await host.inspect({ format: 'json', depth: 5 });
    expect(snap2.revision).toBe(2);
    const modals = snap2.root?.children?.find(c => c.id === 'modals');
    const menuPortal = modals?.children?.find(c => c.kind === 'menu' && c.label === '排序菜单');
    expect(menuPortal?.actions?.map(a => a.name)).toContain('dismiss');

    const dismissRes = await host.act(
      { nodeId: menuPortal!.id, action: 'dismiss', expectedRevision: snap2.revision },
      { access: 'review' },
    );
    expect(dismissRes.ok).toBe(true);
    expect(dismissedByEsc).toBe(true);
    dropdown.remove();
  });
});
