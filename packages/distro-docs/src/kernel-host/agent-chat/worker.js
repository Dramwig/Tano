// SPDX-License-Identifier: Apache-2.0
const session = kernel.capability('assistant.session');
const methods = new Set(['snapshot', 'readDraft', 'writeDraftChunk', 'finishDraft', 'send', 'stop', 'setDraft', 'searchMentions', 'openReference',
  'applyProposal', 'rejectProposal', 'undoProposal', 'openProposal', 'answerQuestion',
  'loadEarlier', 'readPart', 'setViewState', 'newSession']);
let sequence = 0;

// The Worker event channel and the UI channel have independent byte limits.
function deliver(type, payload) {
  const packet = { type, payload };
  if (new TextEncoder().encode(JSON.stringify(packet)).length < 14500) {
    kernel.ui.post(packet);
    return;
  }
  const text = JSON.stringify(packet);
  const id = ++sequence;
  for (let offset = 0; offset < text.length; offset += 2100) {
    const chunk = text.slice(offset, offset + 2100);
    kernel.ui.post({ type: 'chunk', id, chunk, last: offset + chunk.length === text.length });
  }
}

kernel.events.on('conversation.snapshot', data => deliver('snapshot', data));
kernel.events.on('conversation.patch', data => deliver('patch', data));

// The host verifies these four actual staged RPCs, in order.
kernel.events.on('conversation.probe', async () => {
  await session.setDraft('样例草稿', []);
  await session.send('样例消息', []);
  await session.applyProposal('sample-proposal');
  await session.answerQuestion('sample-input', [{ questionId: 'format', answer: '列表' }]);
});

kernel.ui.onMessage(async ({ request, method, args }) => {
  if (!methods.has(method) || !Array.isArray(args)) return;
  try {
    const value = await session[method](...args);
    deliver('result', { request, value });
  } catch (error) {
    deliver('result', { request, error: String(error) });
  }
});
deliver('snapshot', await session.snapshot());
