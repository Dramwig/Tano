// SPDX-License-Identifier: Apache-2.0
const node = id => document.getElementById(id);
const log = node('log');
const scroll = node('scroll');
const draft = node('draft');
const status = node('status');
const rows = new Map();
const pending = new Map();
const chunks = new Map();
let request = 0;
let snapshot;
const windowIds = new Set();
let mentions = [];
let search = 0;
let dirty = 0;
let saveTimer;
const folded = new Set();

function invoke(method, ...args) {
  const id = ++request;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish({ error: '对话请求超时' }), 125000);
    function finish(result) {
      clearTimeout(timer);
      pending.delete(id);
      if (result.error || result.value?.ok === false) reject(new Error(result.error || result.value.reason));
      else resolve(result.value);
    }
    pending.set(id, finish);
    kernelView.postMessage({ request: id, method, args }).catch(e => finish({ error: String(e) }));
  });
}
function notice(e) { status.textContent = String(e.message || e); }
function el(tag, text) { const e = document.createElement(tag); if (text) e.textContent = text; return e; }
function button(label, action) {
  const b = el('button', label);
  b.type = 'button';
  b.onclick = () => Promise.resolve().then(action).catch(notice);
  return b;
}
function saveView() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => invoke('setViewState', { top: scroll.scrollTop, folded: [...folded].slice(-32) }).catch(() => {}), 90);
}
function renderPart(part, message, index) {
  if (part.kind === 'text') {
    const block = el('div');
    block.innerHTML = part.html;
    if (part.truncated) {
      const more = button('读取完整文本', async () => {
        let offset = 0;
        let text = '';
        do { const chunk = await invoke('readPart', message.id, index, offset); text += chunk.text; offset = chunk.next; } while (offset !== null);
        block.replaceChildren(el('pre', text));
      });
      block.append(more);
    }
    return block;
  }
  if (part.kind === 'tool') {
    const detail = el('details');
    detail.open = !folded.has(part.id);
    detail.append(el('summary', part.label + ' · ' + part.status), el('p', part.summary));
    detail.ontoggle = () => { if (detail.open) folded.delete(part.id); else folded.add(part.id); saveView(); };
    return detail;
  }
  if (part.kind === 'proposal') {
    const card = el('section'); card.className = 'proposal';
    card.append(el('strong', part.title), el('p', part.summary), el('small', part.status));
    for (const change of part.changes) card.append(el('pre', '− ' + change.before + '\n+ ' + change.after + (change.truncated ? ' …' : '')));
    const act = (label, method) => button(label, () => invoke(method, part.id));
    if (part.canApply) card.append(act('采纳', 'applyProposal'), act('拒绝', 'rejectProposal'));
    if (part.canUndo) card.append(act('撤销', 'undoProposal'));
    card.append(act('打开详情', 'openProposal'));
    return card;
  }
  if (part.kind === 'question') {
    const group = el('section');
    const fields = part.questions.map(q => {
      const field = el('fieldset'); field.disabled = part.status !== 'pending'; field.append(el('legend', q.title));
      for (const opt of q.options) {
        const input = el('input'); input.type = q.multiple ? 'checkbox' : 'radio'; input.name = part.id + '-' + q.id; input.value = opt;
        const label = el('label'); label.append(input, document.createTextNode(opt)); field.append(label);
      }
      if (!q.options.length) { const input = el('textarea'); input.setAttribute('aria-label', q.title); field.append(input); }
      group.append(field);
      return () => {
        const values = [...field.querySelectorAll('input:checked')].map(i => i.value);
        return { questionId: q.id, answer: field.querySelector('textarea')?.value || (q.multiple ? values : values[0]) || null };
      };
    });
    if (part.status === 'pending') group.append(button('提交回答', () => invoke('answerQuestion', part.id, fields.map(f => f()))));
    return group;
  }
  if (part.kind === 'image') { const img = el('img'); img.src = part.url; img.alt = part.alt; return img; }
  return el('p', part.text);
}
function row(message) {
  const article = el('article');
  article.dataset.role = message.role;
  article.dataset.messageId = message.id;
  article.setAttribute('aria-label', message.role === 'assistant' ? '助手消息' : '用户消息');
  article.append(...message.parts.map((part, i) => renderPart(part, message, i)));
  return article;
}
function updateMessage(message, prepend = false) {
  const value = JSON.stringify(message);
  const old = rows.get(message.id);
  if (old?.value === value) return;
  const article = row(message);
  if (old) old.article.replaceWith(article);
  else if (prepend) log.prepend(article);
  else log.append(article);
  rows.set(message.id, { article, value });
}
let shownDraft;
async function showDraft(value) {
  if (dirty || shownDraft === value) return;
  shownDraft = value;
  mentions = value.mentions;
  let text = value.text;
  if (value.continuation) {
    draft.readOnly = true;
    try {
      let offset = text.length;
      while (offset !== null) {
        const part = await invoke('readDraft', value.continuation, offset);
        if (shownDraft !== value || dirty) return;
        text += part.text;
        offset = part.next;
      }
    } finally { if (shownDraft === value) draft.readOnly = false; }
  } else draft.readOnly = false;
  draft.value = text;
}
function controls() {
  node('earlier').hidden = !snapshot.hasEarlier;
  node('stop').hidden = !snapshot.run.canStop;
  node('send').textContent = snapshot.run.state === 'idle' ? '发送' : '排队发送';
  status.textContent = snapshot.run.queued ? '已排队 ' + snapshot.run.queued : '';
  showDraft(snapshot.draft).catch(notice);
  node('references').replaceChildren(...mentions.map(m => button(m.title, () => invoke('openReference', m.id))));
  node('starters').replaceChildren(...(rows.size ? [] : snapshot.starters.map(s => button(s.title, () => { draft.value = s.prompt; draft.focus(); return syncDraft(); }))));
}
function apply(type, value) {
  const bottom = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 45;
  let restoreTop;
  if (type === 'snapshot') {
    const changed = !snapshot || snapshot.session.id !== value.session.id;
    if (changed) {
      log.replaceChildren(); rows.clear(); folded.clear(); dirty = 0;
      for (const id of Array.isArray(value.viewState?.folded) ? value.viewState.folded : []) folded.add(id);
      restoreTop = value.viewState?.top;
    }
    if (!changed && value.revision < snapshot.revision) return;
    const next = new Set(value.messages.map(message => message.id));
    for (const id of windowIds) {
      if (!next.has(id)) { rows.get(id)?.article.remove(); rows.delete(id); }
    }
    windowIds.clear();
    snapshot = value;
    for (const message of value.messages) { windowIds.add(message.id); updateMessage(message); }
  } else {
    if (!snapshot || value.sessionId !== snapshot.session.id || value.revision <= snapshot.revision) return;
    if (value.revision !== snapshot.revision + 1) { invoke('snapshot').then(s => apply('snapshot', s)).catch(notice); return; }
    snapshot.revision = value.revision;
    for (const op of value.operations) {
      if (op.op === 'upsert') { windowIds.add(op.message.id); updateMessage(op.message); }
      if (op.op === 'remove') { windowIds.delete(op.id); rows.get(op.id)?.article.remove(); rows.delete(op.id); }
      if (op.op === 'draft' || op.op === 'run') snapshot[op.op] = op[op.op];
    }
  }
  controls();
  if (Number.isFinite(restoreTop)) scroll.scrollTop = restoreTop;
  else if (bottom) scroll.scrollTop = scroll.scrollHeight;
}
function receive(packet) {
  if (!packet) return;
  if (packet.type === 'chunk') {
    const text = (chunks.get(packet.id) || '') + packet.chunk;
    if (packet.last) { chunks.delete(packet.id); receive(JSON.parse(text)); }
    else chunks.set(packet.id, text);
  } else if (packet.type === 'result') pending.get(packet.payload.request)?.(packet.payload);
  else if (packet.type === 'snapshot' || packet.type === 'patch') apply(packet.type, packet.payload);
}
let draftWrites = Promise.resolve();
let editSequence = 0;
function writeDraft(method) {
  const text = draft.value;
  const ids = mentions.map(m => m.id);
  const sequence = ++editSequence;
  dirty = sequence;
  const sessionId = snapshot.session.id;
  async function write() {
    if (sessionId !== snapshot.session.id || (method === 'setDraft' && sequence !== editSequence)) return;
    if (text.length <= 2048) return invoke(method, text, ids);
    const key = String(sequence);
    for (let offset = 0; offset < text.length; offset += 2048) {
      await invoke('writeDraftChunk', key, offset, text.slice(offset, offset + 2048));
    }
    return invoke('finishDraft', key, method, ids);
  }
  const result = draftWrites.then(write).finally(() => { if (dirty === sequence) dirty = 0; });
  draftWrites = result.catch(() => {});
  return result;
}
function syncDraft() { return writeDraft('setDraft'); }
draft.oninput = async () => {
  const version = ++search;
  syncDraft().catch(notice);
  const match = draft.value.slice(0, draft.selectionStart).match(/(?:^|\s)@([^\s@]*)$/u);
  node('mentions').replaceChildren();
  if (!match) return;
  try {
    const results = await invoke('searchMentions', match[1]);
    if (search !== version) return;
    for (const m of results) node('mentions').append(button(m.title, () => {
      const end = draft.selectionStart;
      draft.setRangeText('@' + m.path + ' ', end - match[1].length - 1, end, 'end');
      mentions = [...mentions.filter(item => item.id !== m.id), m];
      node('mentions').replaceChildren(); draft.focus(); return syncDraft();
    }));
  } catch (e) { notice(e); }
};
function sendMessage() {
  if (!draft.readOnly && draft.value.trim()) writeDraft('send').catch(notice);
}
draft.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendMessage();
  }
};
node('send').onclick = sendMessage;
node('stop').onclick = () => invoke('stop').catch(notice);
node('earlier').onclick = async () => {
  try {
    const height = scroll.scrollHeight;
    const page = await invoke('loadEarlier', log.firstElementChild.dataset.messageId);
    for (const message of page.reverse()) updateMessage(message, true);
    scroll.scrollTop += scroll.scrollHeight - height;
    if (!page.length) { snapshot.hasEarlier = false; controls(); }
  } catch (err) { notice(err); }
};
scroll.onscroll = saveView;
document.documentElement.style.colorScheme = kernelView.theme().mode;
kernelView.onState(receive);
invoke('snapshot').then(value => apply('snapshot', value)).catch(notice);
