// @vitest-environment jsdom
import { createApp, h, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { animate } from 'motion/mini';
import CalendarTopbarControls from './CalendarTopbarControls.vue';
import type { CalendarViewMode, PlanViewKind } from '../../calendar';

vi.mock('motion/mini', () => ({
  animate: vi.fn(() => ({ stop: vi.fn(), cancel: vi.fn(), finished: Promise.resolve() })),
}));

function makeRect(left: number, width: number, top = 0, height = 24): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('CalendarTopbarControls plan view switcher motion', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    vi.mocked(animate).mockClear();
  });

  afterEach(() => {
    root.remove();
    delete document.documentElement.dataset.motion;
    Reflect.deleteProperty(window, 'matchMedia');
    Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  });

  it('animates mode suffix width and active indicator when switching between tasks and calendar', async () => {
    const planView = ref<PlanViewKind>('tasks');
    const calendarMode = ref<CalendarViewMode>('week');
    const calendarModeLabel = ref('周');
    const app = createApp(() =>
      h(CalendarTopbarControls, {
        section: 'trailing',
        isVisible: () => true,
        planView: planView.value,
        calendarPeriod: '2026年11月',
        calendarMode: calendarMode.value,
        calendarModeLabel: calendarModeLabel.value,
        calendarModeOptions: [
          { mode: 'week', label: '周' },
          { mode: 'agenda', label: '日程' },
        ],
        calendarModeOpen: false,
      }),
    );
    app.mount(root);
    await nextTick();

    const switcher = root.querySelector<HTMLElement>('.plan-view-switcher')!;
    const indicator = root.querySelector<HTMLElement>('.plan-view-indicator')!;
    const calendarBtn = root.querySelector<HTMLElement>('.plan-view-calendar-trigger')!;
    const tasksBtn = root.querySelector<HTMLElement>('.plan-view-tasks-trigger')!;
    const suffix = root.querySelector<HTMLElement>('.plan-view-mode-suffix')!;

    Object.defineProperty(switcher, 'clientLeft', { configurable: true, value: 1 });
    switcher.getBoundingClientRect = () => makeRect(100, 92);
    const isAgendaDom = () => Boolean(suffix.textContent?.includes('日程'));
    calendarBtn.getBoundingClientRect = () =>
      makeRect(103, suffix.classList.contains('is-collapsed') ? 42 : isAgendaDom() ? 96 : 86);
    tasksBtn.getBoundingClientRect = () =>
      makeRect(suffix.classList.contains('is-collapsed') ? 147 : 191, 42);
    suffix.getBoundingClientRect = () =>
      makeRect(136, suffix.classList.contains('is-collapsed') ? 0 : isAgendaDom() ? 54 : 44);
    indicator.getBoundingClientRect = () => {
      const m = /translateX\(([-\d.]+)px\)/.exec(indicator.style.transform);
      const x = m ? parseFloat(m[1]) : 46;
      const w = parseFloat(indicator.style.width) || 42;
      return makeRect(101 + x, w);
    };

    // Switch tasks -> calendar: suffix expands and indicator slides to calendar button.
    planView.value = 'calendar';
    await nextTick();

    const callsToCalendar = vi.mocked(animate).mock.calls;
    expect(callsToCalendar.length).toBe(2);
    expect(callsToCalendar[0]![0]).toBe(suffix);
    expect(callsToCalendar[0]![1]).toEqual({ width: ['0px', '44px'], opacity: [0, 1] });
    expect(callsToCalendar[1]![0]).toBe(indicator);
    expect(callsToCalendar[1]![1]).toEqual({
      transform: ['translateX(46px)', 'translateX(2px)'],
      width: ['42px', '86px'],
    });
    expect(indicator.style.transform).toBe('translateX(2px)');
    expect(indicator.style.width).toBe('86px');

    // Change calendar mode label while in calendar view: width animates smoothly.
    vi.mocked(animate).mockClear();
    calendarMode.value = 'agenda';
    calendarModeLabel.value = '日程';
    await nextTick();

    const callsModeChange = vi.mocked(animate).mock.calls;
    expect(callsModeChange.length).toBe(2);
    expect(callsModeChange[0]![1]).toEqual({ width: ['44px', '54px'], opacity: [1, 1] });
    expect(callsModeChange[1]![1]).toEqual({
      transform: ['translateX(2px)', 'translateX(2px)'],
      width: ['86px', '96px'],
    });

    // Switch calendar -> tasks: suffix collapses and indicator slides back to tasks.
    vi.mocked(animate).mockClear();
    planView.value = 'tasks';
    await nextTick();

    const callsToTasks = vi.mocked(animate).mock.calls;
    expect(callsToTasks.length).toBe(2);
    expect(callsToTasks[0]![1]).toEqual({ width: ['54px', '0px'], opacity: [1, 0] });
    expect(callsToTasks[1]![1]).toEqual({
      transform: ['translateX(2px)', 'translateX(46px)'],
      width: ['96px', '42px'],
    });

    app.unmount();
  });

  it('skips motion when reduced motion is enabled', async () => {
    document.documentElement.dataset.motion = 'reduced';
    const planView = ref<PlanViewKind>('tasks');
    const app = createApp(() =>
      h(CalendarTopbarControls, {
        section: 'trailing',
        isVisible: () => true,
        planView: planView.value,
        calendarPeriod: '2026年11月',
        calendarMode: 'week',
        calendarModeLabel: '周',
        calendarModeOptions: [{ mode: 'week', label: '周' }],
        calendarModeOpen: false,
      }),
    );
    app.mount(root);
    await nextTick();

    const switcher = root.querySelector<HTMLElement>('.plan-view-switcher')!;
    const indicator = root.querySelector<HTMLElement>('.plan-view-indicator')!;
    const calendarBtn = root.querySelector<HTMLElement>('.plan-view-calendar-trigger')!;
    const tasksBtn = root.querySelector<HTMLElement>('.plan-view-tasks-trigger')!;
    const suffix = root.querySelector<HTMLElement>('.plan-view-mode-suffix')!;

    Object.defineProperty(switcher, 'clientLeft', { configurable: true, value: 1 });
    switcher.getBoundingClientRect = () => makeRect(100, 92);
    calendarBtn.getBoundingClientRect = () => makeRect(103, 86);
    tasksBtn.getBoundingClientRect = () => makeRect(147, 42);
    suffix.getBoundingClientRect = () => makeRect(136, 44);

    planView.value = 'calendar';
    await nextTick();

    expect(vi.mocked(animate)).not.toHaveBeenCalled();
    expect(indicator.style.transform).toBe('translateX(2px)');
    expect(indicator.style.width).toBe('86px');

    app.unmount();
  });

  it('keeps the calendar mode menu open on pointerdown when a leading section shares calendarModeOpen', async () => {
    const calendarModeOpen = ref(false);
    const selected: CalendarViewMode[] = [];
    const options: { mode: CalendarViewMode; label: string }[] = [
      { mode: 'day', label: '日' },
      { mode: 'week', label: '周' },
      { mode: 'month', label: '月' },
    ];
    const sharedProps = () => ({
      isVisible: () => true,
      planView: 'calendar' as const,
      calendarPeriod: '2026年12月',
      calendarMode: 'week' as const,
      calendarModeLabel: '周',
      calendarModeOptions: options,
      calendarModeOpen: calendarModeOpen.value,
      'onUpdate:calendarModeOpen': (open: boolean) => {
        calendarModeOpen.value = open;
      },
      onSelectMode: (mode: CalendarViewMode) => {
        selected.push(mode);
        calendarModeOpen.value = false;
      },
    });
    const app = createApp(() =>
      h('div', [
        h(CalendarTopbarControls, { ...sharedProps(), section: 'leading' }),
        h(CalendarTopbarControls, { ...sharedProps(), section: 'trailing' }),
      ]),
    );
    app.mount(root);
    await nextTick();

    calendarModeOpen.value = true;
    await nextTick();

    const monthItem = [...root.querySelectorAll<HTMLButtonElement>('.calendar-view-menu [role="menuitemradio"]')]
      .find(button => button.textContent?.includes('月'))!;
    expect(monthItem).toBeTruthy();

    monthItem.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(calendarModeOpen.value).toBe(true);

    monthItem.click();
    await nextTick();
    expect(selected).toEqual(['month']);
    expect(calendarModeOpen.value).toBe(false);

    app.unmount();
  });
});
