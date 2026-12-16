// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginViewApi } from '@tano.page/protocol/plugin-sdk';
import type { NavLinkItem, PeriodicNavState } from '../model';

function isNavState(value: PluginJson): value is PeriodicNavState & PluginJson {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).visible === true
  );
}

function createNavButton(
  item: NavLinkItem,
  options: {
    autpId: string;
    label: string;
    className: string;
    onClick: (item: NavLinkItem) => void;
  },
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = options.className;
  button.textContent = options.label;
  button.title = item.title;
  button.setAttribute('aria-label', item.title);
  button.setAttribute('data-autp-id', options.autpId);
  if (item.exists === false) {
    button.classList.add('is-missing');
  }
  button.addEventListener('click', () => options.onClick(item));
  return button;
}

export default async function mount(tanoView: TanoPluginViewApi) {
  const root = document.getElementById('app') ?? document.body;
  let lastSerialized = '';

  const navigate = (item: NavLinkItem) => {
    void tanoView.postMessage({
      type: 'navigate',
      period: item.period,
      date: item.date,
    });
  };

  function render(rawState: PluginJson) {
    const serialized = JSON.stringify(rawState);
    if (serialized === lastSerialized) return;
    lastSerialized = serialized;
    root.textContent = '';
    if (!isNavState(rawState)) return;

    const nav = document.createElement('nav');
    nav.className = 'periodic-nav';
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', `${rawState.periodLabel}导航`);
    nav.setAttribute('data-autp-id', 'periodic-nav');

    const titleGroup = document.createElement('div');
    titleGroup.className = 'periodic-nav-meta';

    const badge = document.createElement('span');
    badge.className = 'periodic-nav-badge';
    badge.textContent = rawState.periodLabel;
    titleGroup.append(badge);

    const heading = document.createElement('span');
    heading.className = 'periodic-nav-heading';
    heading.textContent = rawState.heading;
    titleGroup.append(heading);
    nav.append(titleGroup);

    const stepGroup = document.createElement('div');
    stepGroup.className = 'periodic-nav-group';
    stepGroup.setAttribute('role', 'group');
    stepGroup.setAttribute('aria-label', '前后周期跳转');

    stepGroup.append(
      createNavButton(rawState.prev, {
        autpId: 'periodic-nav-prev',
        label: `← ${rawState.prev.label}`,
        className: 'periodic-nav-btn',
        onClick: navigate,
      }),
    );

    const sep1 = document.createElement('span');
    sep1.className = 'periodic-nav-sep';
    sep1.setAttribute('aria-hidden', 'true');
    sep1.textContent = '·';
    stepGroup.append(sep1);

    stepGroup.append(
      createNavButton(rawState.current, {
        autpId: 'periodic-nav-today',
        label: rawState.current.label,
        className: 'periodic-nav-btn is-current',
        onClick: navigate,
      }),
    );

    const sep2 = document.createElement('span');
    sep2.className = 'periodic-nav-sep';
    sep2.setAttribute('aria-hidden', 'true');
    sep2.textContent = '·';
    stepGroup.append(sep2);

    stepGroup.append(
      createNavButton(rawState.next, {
        autpId: 'periodic-nav-next',
        label: `${rawState.next.label} →`,
        className: 'periodic-nav-btn',
        onClick: navigate,
      }),
    );
    nav.append(stepGroup);

    if (rawState.parents.length > 0) {
      const parentGroup = document.createElement('div');
      parentGroup.className = 'periodic-nav-parents';
      parentGroup.setAttribute('role', 'group');
      parentGroup.setAttribute('aria-label', '上级周期跳转');

      for (const parent of rawState.parents) {
        parentGroup.append(
          createNavButton(parent, {
            autpId: `periodic-nav-${parent.id}`,
            label: parent.label,
            className: 'periodic-nav-btn is-parent',
            onClick: navigate,
          }),
        );
      }
      nav.append(parentGroup);
    }

    root.append(nav);
  }

  const unsub = tanoView.onState(render);
  window.addEventListener('pagehide', () => unsub(), { once: true });
}
