// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive, type App } from 'vue';
import MailComposerDialog from './MailComposerDialog.vue';

vi.mock('../store', () => ({ useMailStore: () => mail }));
const seed = (subject: string) => ({ accountId: 'a', to: ['a@example.org'], subject });
const mail = reactive({
  composerOpen: true, available: true, accounts: [], composeSeed: seed('first'),
  closeComposer: vi.fn(), saveDraft: vi.fn(), sendMail: vi.fn(),
});

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let app: App;
function mount() {
  mail.composerOpen = mail.available = true;
  mail.composeSeed = seed('first');
  return render(true);
}

function render(edit = false) {
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp(MailComposerDialog);
  app.mount(host);
  const body = host.querySelector('textarea')!;
  if (edit) {
    body.value = 'actual edit';
    body.dispatchEvent(new Event('input'));
  }
  return {
    host, body,
    save: host.querySelector<HTMLButtonElement>('.mail-btn-ghost')!,
    send: host.querySelector<HTMLButtonElement>('.mail-btn-primary')!,
  };
}

afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  vi.resetAllMocks();
});

it('keeps edits and prevents closing, concurrent sending and editing during save', async () => {
  const { body, save, send } = mount();
  const result = pending<undefined>();
  mail.saveDraft.mockReturnValue(result.promise);
  save.click();
  await nextTick();
  expect(mail.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ markdownBody: 'actual edit' }));
  expect(body.readOnly && save.disabled && send.disabled).toBe(true);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
  expect(mail.sendMail).not.toHaveBeenCalled();
  result.resolve(undefined);
  await result.promise;
  await nextTick();
  expect(mail.closeComposer).not.toHaveBeenCalled();
  expect(body.value).toBe('actual edit');
  expect(body.readOnly).toBe(false);
});

it.each(['save', 'send'] as const)('ignores late %s while a new draft is being saved', async action => {
  const form = mount();
  const first = pending<object>();
  const second = pending<object>();
  (action === 'save' ? mail.saveDraft : mail.sendMail).mockReturnValueOnce(first.promise);
  mail.saveDraft.mockReturnValueOnce(second.promise);
  form[action].click();
  mail.composeSeed = seed('second');
  await nextTick();
  form.save.click();
  first.resolve({ id: 'first' });
  await first.promise;
  await nextTick();
  expect(mail.closeComposer).not.toHaveBeenCalled();
  expect(form.save.disabled).toBe(true);
  second.resolve({ id: 'second' });
  await second.promise;
  expect(mail.closeComposer).toHaveBeenCalledOnce();
});

it('never appends a delayed file to the next compose session', async () => {
  const { host, send } = mount();
  const result = pending<ArrayBuffer>();
  const input = host.querySelector('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [{ name: 'secret', arrayBuffer: () => result.promise }] });
  input.dispatchEvent(new Event('change'));
  await nextTick();
  expect(send.disabled).toBe(true);
  mail.composerOpen = false;
  mail.composeSeed = seed('second');
  mail.composerOpen = true;
  result.resolve(new ArrayBuffer(1));
  await result.promise;
  await nextTick();
  expect(send.disabled).toBe(false);
  expect(host.querySelector('.mail-att-chip')).toBeNull();
});

it('retains the copyable body and blocks submission after capability loss', async () => {
  const { host, body, save, send } = mount();
  mail.available = false;
  await nextTick();
  expect(body.value).toBe('actual edit');
  expect(body.disabled).toBe(false);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('复制');
  expect(save.disabled && send.disabled).toBe(true);
});

it('keeps attachments in the dialog when only draft text has been saved', async () => {
  const { host, save } = mount();
  mail.composeSeed = { ...seed('file'), ...{attachments: [{ filename: 'attached', bytesBase64: 'AA==' }]} };
  await nextTick();
  mail.saveDraft.mockResolvedValue({ id: 'saved' });
  save.click();
  await nextTick();
  await nextTick();
  expect(mail.closeComposer).not.toHaveBeenCalled();
  expect(host.querySelector('.mail-att-name')?.textContent).toBe('attached');
  save.click();
  expect(mail.saveDraft).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'saved' }));
});

it('retains unsent text and added attachments across a view remount after revocation', async () => {
  const { host } = mount();
  const input = host.querySelector('input[type=file]')!;
  const file = { name: 'local.txt', arrayBuffer: async () => new ArrayBuffer(2) };
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new Event('change'));
  await nextTick();
  mail.available = false;
  await nextTick();
  expect(host.querySelector('.mail-att-name')?.textContent).toBe('local.txt');
  app.unmount();
  const back = render();
  expect(back.body.value).toBe('actual edit');
  expect(back.host.querySelector('.mail-att-name')?.textContent).toBe('local.txt');
  expect(mail.sendMail).not.toHaveBeenCalled();
  expect(back.save.disabled && back.send.disabled).toBe(true);
  expect(JSON.stringify(mail.composeSeed)).not.toContain('actual edit');
  mail.composeSeed = seed('another');
  await nextTick();
  expect(back.body.value).toBe('');
  expect(back.host.querySelector('.mail-att-name')).toBeNull();
});

it.each(['save', 'send'] as const)('shares the in-flight %s lock across remounts', async action => {
  const form = mount();
  const result = pending<object>();
  (action === 'save' ? mail.saveDraft : mail.sendMail).mockReturnValueOnce(result.promise);
  form[action].click();
  app.unmount();
  const back = render();
  expect(back.save.disabled && back.send.disabled).toBe(true);
  expect(back.body.value).toBe('actual edit');
  result.resolve({ id: 'saved' });
  await result.promise;
  await nextTick();
  expect(mail.closeComposer).toHaveBeenCalledOnce();
  expect(back.save.disabled || back.send.disabled).toBe(false);
});

it('finishes a pending attachment read in the same remounted editor with unchanged bytes', async () => {
  const { host } = mount();
  const input = host.querySelector('input[type=file]')!;
  const read = pending<ArrayBuffer>();
  const file = { name: 'local.bin', type: 'application/octet-stream', arrayBuffer: () => read.promise };
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new Event('change'));
  app.unmount();
  const back = render();
  expect(back.send.disabled).toBe(true);
  read.resolve(new Uint8Array([0, 255, 42]).buffer);
  await read.promise;
  await nextTick();
  expect(back.send.disabled).toBe(false);
  back.send.click();
  expect(mail.sendMail).toHaveBeenCalledWith(expect.objectContaining({
    attachments: [{ filename: 'local.bin', contentType: 'application/octet-stream', bytesBase64: 'AP8q' }],
  }), expect.anything());
  await nextTick();
});
