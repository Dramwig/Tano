// SPDX-License-Identifier: Apache-2.0
// Runs only in the isolated Wry fixture. No network connections or sent mail.
window.addEventListener('DOMContentLoaded', async () => {
  const { phase, folder, marker, expected } = retentionInput;
  const { invoke } = window.__TAURI_INTERNALS__;
  const check = (ok, label) => { if (!ok) throw Error(label); };
  const call = (lease, command, args = {}) =>
    invoke(command, args, { headers: { 'x-tano-activation': lease.token } });
  const hash = async value => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const result = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(result), x => x.toString(16).padStart(2, '0')).join('');
  };
  let step = 1;
  try {
    const previous = await invoke('reload_fixture', { value: null });
    const create = phase === 'create' && !previous;
    const owners = {};
    for (const id of ['workspace', 'plans', 'mail', 'models', 'agent-harness']) {
      owners[id] = await invoke('host_claim_activation', { moduleId: 'tano.' + id });
      if (previous) check(previous.owners[id].generation < owners[id].generation, 'generation not advanced');
    }
    const { workspace, plans, mail, 'agent-harness': harness } = owners;
    step = 2;
    const ws = await call(workspace, 'open_workspace', { path: folder });
    const file = ws.files.find(f => f.path === 'sample.md');
    const doc = await call(workspace, 'read_document', { path: file.path });
    check(doc.content === '# 保留数据\n', 'Markdown changed');
    const scope = { workspaceId: ws.id };
    const id = create ? await call(plans, 'personal_plans_reserve', { occupied: [] })
      : (previous?.saved ?? expected).eventId;
    check(/^[a-f0-9]{6}$/.test(id), 'plan identity');
    const path = '.tano/objects/' + id + '.tano.json';
    const event = { version: 1, id, type: 'event', name: '个人计划 ' + marker,
      description: '离线测试', archived: false, properties: { checkable: true } };
    const [account] = await call(plans, 'plan_accounts_list');
    check(account.provider === 'ics' && account.label === '离线日历', 'missing local account metadata');
    const sync = JSON.stringify({ version: 1, connections: [{
      id:'calendar-' + marker, accountId:account.id, kind:'calendar', scope:'personal', direction:'pull',
      collection:{ id:'offline', name:account.label, writable:false }, enabled:false, uploadNew:false,
      bindings:[], conflicts:[],
    }] });
    const message = '记录 ' + marker;
    const now = 1700000000000;
    const session = { ...scope, version: 1, id: '8317be9a-722e-458f-bcc5-fa0c6afedfed', revision: 0,
      title: message, createdAt: now, updatedAt: now,
      messages: [{ id: 'message-one', role: 'user', content: message, createdAt: now }] };
    const binding = { personId: '1f21ab', connectionId: 'local-test', model: 'fixture', enabled: false };
    const task = { id: 'local-task', sessionId: session.id, binding, status: 'cancelled',
      attempts: 1, createdAt: now, updatedAt: now,
      event: { ...scope, id: 'local-event', personId: binding.personId, actorId: 'bca124',
        source: { fileId: file.id, kind: 'document' }, body: message, revision: doc.hash, createdAt: now } };
    const inbox = { ...scope, version: 1, revision: 1, bindings: [binding], tasks: [task] };
    const draft = { id: 'draft-' + marker, accountId: 'offline', to: ['test@example.invalid'],
      cc: [], bcc: [], subject: '离线草稿', markdownBody: message, inReplyTo: null, references: [], updatedAt: 0 };
    step = 3;
    if (create) {
      await call(plans, 'personal_plans_create', { path, content: JSON.stringify(event) });
      const initial = await call(plans, 'plan_sync_state_write',
        { content: '{"version":1,"connections":[]}', expectedHash: '' });
      const result = await call(plans, 'plan_sync_state_write', { content: sync, expectedHash: initial.hash });
      check(result.content === sync && result.hash !== initial.hash,'sync update');
      const stale = await call(plans, 'plan_sync_state_write',
        { content: initial.content, expectedHash: initial.hash }).then(()=>false,e=>String(e).includes('已变化'));
      check(stale, 'old sync revision accepted');
      await call(mail, 'mail_draft_save', { draft });
      check(await call(harness, 'assistant_session_save', { session }) === 1, 'session write');
      check(await call(harness, 'assistant_inbox_save', { inbox, expectedRevision: 0 }), 'inbox write');
    }
    step = 4;
    const read = async () => {
      const plan = await call(plans, 'personal_plans_read', { path });
      const state = await call(plans, 'plan_sync_state_read');
      const accounts = await call(plans, 'plan_accounts_list');
      check(accounts.length===1 && accounts[0].id===account.id, 'plan accounts changed');
      const drafts = await call(mail, 'mail_drafts_list', { accountId: draft.accountId });
      const sessions = await call(harness, 'assistant_sessions_load', scope);
      const tasks = await call(harness, 'assistant_inbox_load', scope);
      check(plan.content === JSON.stringify(event) && state.content === sync, 'plan or sync changed');
      check(drafts.length === 1 && drafts[0].markdownBody === message && drafts[0].updatedAt > 0, 'draft changed');
      check(sessions.length === 1 && sessions[0].messages[0].content === message && sessions[0].revision === 1,
        'session changed');
      check(tasks.revision === 1 && tasks.tasks.length === 1 && tasks.tasks[0].event.body === message, 'inbox changed');
      const saved = { eventId: id, workspaceId: ws.id, fileId: file.id,
        document: await hash(doc), plan: await hash(plan), sync: await hash(state), accounts: await hash(accounts),
        mail: await hash(drafts),
        session: await hash(sessions), inbox: await hash(tasks) };
      return { saved, plan, state };
    };
    const { saved, plan, state } = await read();
    if (expected) check(JSON.stringify(saved) === JSON.stringify({ ...saved, ...expected }), 'restart mismatch');
    if (!previous) {
      await invoke('reload_fixture', { value: { owners, saved } });
      location.reload();
      return;
    }
    for (const key of Object.keys(saved)) check(previous.saved[key] === saved[key], 'reload mismatch: ' + key);
    let denied = 0;
    const retiredWrites = async stale => {
      const changed = { ...event, name: '过期写入' };
      for (const [lease, cmd, args] of [
        [stale.workspace, 'write_document', { path: file.path, expectedHash: doc.hash, content: '过期写入' }],
        [stale.plans, 'personal_plans_write', { path, expectedHash: plan.hash, content: JSON.stringify(changed) }],
        [stale.plans, 'plan_sync_state_write', { content: '{ "version":1,"connections":[] }', expectedHash: state.hash }],
        [stale.mail, 'mail_draft_save', { draft: { ...draft, markdownBody: '过期写入' } }],
        [stale['agent-harness'], 'assistant_session_save', { session: { ...session, revision: 1, title: '过期写入' } }],
        [stale['agent-harness'], 'assistant_inbox_save', { inbox: { ...inbox, revision: 2, tasks: [] }, expectedRevision: 1 }],
      ]) {
        try { await call(lease, cmd, args); }
        catch (err) {
          check(String(err).includes('[tano-host:capability-absent]'), 'not a release rejection: ' + cmd);
          denied++;
          continue;
        }
        throw Error('old writer still active: ' + cmd);
      }
    };
    step = 5;
    await retiredWrites(previous.owners);
    check(JSON.stringify((await read()).saved) === JSON.stringify(saved), 'old write changed data');
    if (phase === 'restart') {
      step = 6;
      for (const lease of Object.values(owners).reverse()) await invoke('host_release_activation', { token: lease.token });
      await retiredWrites(owners);
    }
    await invoke('record_result', { step: 0, error: JSON.stringify({ phase, saved, denied }) });
  } catch (err) { await invoke('record_result', { step, error: String(err) }); }
});
