// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// All writes are confined to the disposable benchmark fixture and its sibling.
export async function prepareDataProbe(root, strict = false, watched = false) {
  const outside = join(root, '..', 'other');
  await mkdir(outside);
  await writeFile(join(outside, 'outside.md'), 'private fixture');
  await symlink(outside, join(root, 'junction'), 'junction');
  const read = path => readFile(join(root, path), 'utf8');
  const attachment = Buffer.from([0, 255, 42, 3]);
  await writeFile(join(root, 'attachment.png'), attachment);
  const fixtures = new Map();
  if (strict) {
    for (const id of ['a71111', 'a72222']) fixtures.set('objects/' + id + '.tano.json', JSON.stringify({
      version: 1, id, type: 'person', name: 'Sample ' + id, description: '', archived: false, properties: {},
    }));
    fixtures.set('relations.tano-relations.json', JSON.stringify({ version: 1, relations: [{
      id: 'a73333', type: 'related', source: { type: 'person', id: 'a71111' }, target: { type: 'person', id: 'a72222' },
    }] }));
    fixtures.set('rules/assistant.md', 'Local test fixture only.\n');
  }
  const names = (await readdir(root)).sort();
  const original = await Promise.all(['README.md', 'tasks.md', 'notes.md'].map(read));
  return async (page, enabled) => {
    if (strict && enabled) {
      // Let the native host create the identity first. An existing .tano
      // without config and registry is a damaged workspace, not a blank one.
      await mkdir(join(root, '.tano', 'objects'));
      await mkdir(join(root, '.tano', 'rules'));
      for (const [key, value] of fixtures) await writeFile(join(root, '.tano', key), value, { flag: 'wx' });
    }
    const checkFiles = async (copies = []) => {
      assert.deepEqual((await readdir(root)).sort(), enabled ? [...new Set(['.tano', ...names, ...copies])].sort() : names);
      if (strict && enabled) {
        for (const [key, value] of fixtures) assert.equal(await read('.tano/' + key), value, key);
        const expected = ['objects', 'rules', ...fixtures.keys(), 'config.json', 'identities.json'];
        const paths = (await readdir(join(root, '.tano'), { recursive: true })).map(path => path.replaceAll('\\', '/'));
        assert.deepEqual(paths.sort(), expected.sort());
      }
      assert.deepEqual(await Promise.all(['README.md', 'tasks.md'].map(read)), original.slice(0, 2));
      assert.deepEqual(await readFile(join(root, 'attachment.png')), attachment);
      assert.deepEqual(await readdir(outside), ['outside.md']);
      // In watched mode the final positive control reads and verifies the bytes after shutdown.
      if (!watched) assert.equal(await readFile(join(outside, 'outside.md'), 'utf8'), 'private fixture');
    };
    await checkFiles();
    assert.equal(await read('notes.md'), original[2]);
    if (!enabled) return { untouched: true };
    const config = await read('.tano/config.json');
    const identity = JSON.parse(config);
    assert.deepEqual(Object.keys(identity).sort(), ['createdAt', 'format', 'id', 'name']);
    assert.match(identity.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
    if (strict) {
      const result = await page.evaluate(() => window.__TANO_FACTORY_MODULES__.verifyFixture());
      assert.deepEqual(result, {
        refused: true, status: 'conflict', hash: createHash('sha256').update(original[2]).digest('hex'),
        content: original[2], disk: original[2],
      });
      assert.equal(await read('notes.md'), original[2]);
    }
    const store = await page.evaluateHandle(() => document.querySelector(
      '#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace'));
    const file = await store.evaluate(async s => {
      const find = path => s.workspace.files.find(f => f.path === path);
      const before = find('notes.md').id;
      await s.renameEntry(find('notes.md'), 'renamed.md');
      const during = find('renamed.md').id;
      await s.renameEntry(find('renamed.md'), 'notes.md');
      const after = find('notes.md').id;
      await s.openFile(find('notes.md'), { rawSource: true });
      s.setAutoSave(false);
      return { before, during, after, id: s.workspace.id,
        escaped: s.workspace.files.some(f => f.path.includes('outside.md')),
        content: s.documents.find(d => d.id === after)?.content };
    });
    assert.equal(file.id, identity.id);
    assert.equal(file.escaped, false);
    assert.ok(file.before && file.before === file.during && file.before === file.after);
    assert.match(file.after, /^[0-9a-f]{6}$/);
    assert.equal(file.content, original[2]);
    const local = file.content.replace('会议纪要', '本机标题');
    const remote = file.content.replace('中位数', '中位数（外部）');
    const merged = remote.replace('会议纪要', '本机标题');
    assert.notEqual(remote, file.content);
    assert.notEqual(local, file.content);
    await store.evaluate((s, args) => s.editDocument(args.id, args.local), { id: file.after, local });
    await writeFile(join(root, 'notes.md'), remote);
    assert.equal(await store.evaluate(s => s.flush()), true);
    assert.equal(await read('notes.md'), merged);
    const draft = merged.replace('本机标题', '本机草稿');
    const external = merged.replace('本机标题', '外部修改');
    await store.evaluate((s, args) => s.editDocument(args.id, args.draft), { id: file.after, draft });
    await writeFile(join(root, 'notes.md'), external);
    const conflict = await store.evaluate(async (s, id) => {
      const flushed = await s.flush();
      const doc = s.documents.find(d => d.id === id);
      return { flushed, copy: doc.conflict?.copyPath, draft: doc.content, external: doc.conflict?.disk.content };
    }, file.after);
    // flush() succeeds for preserved conflicts only after the draft copy is on disk.
    assert.equal(conflict.flushed, true);
    assert.equal(conflict.draft, draft);
    assert.equal(conflict.external, external);
    assert.match(conflict.copy, /^[^\\/:]+[.]md$/);
    assert.equal(await read(conflict.copy), draft);
    assert.equal(await read('notes.md'), external);
    await checkFiles([conflict.copy]);
    assert.equal(await read('.tano/config.json'), config);
    const reopened = await store.evaluate(async (s, copy) => {
      const path = s.workspace.path;
      if (!await s.leaveWorkspace() || s.workspace) throw new Error('Workspace did not close');
      await s.openWorkspace(path);
      const file = s.workspace.files.find(f => f.path === 'notes.md');
      const draft = s.workspace.files.find(f => f.path === copy);
      const outside = s.workspace.files.some(entry => entry.path.includes('outside.md'));
      const visible = await s.readGraphDocument(s.workspace, file);
      const conflict = s.documents.find(doc => doc.id === file.id)?.conflict;
      const preserved = await s.readGraphDocument(s.workspace, draft);
      return { id: s.workspace.id, file: file.id, outside, visible, conflict: conflict?.disk.content, preserved };
    }, conflict.copy);
    assert.equal(await read('notes.md'), external);
    assert.equal(await read(conflict.copy), draft);
    assert.deepEqual(reopened, { id: identity.id, file: file.after, outside: false,
      visible: reopened.conflict ? draft : external, conflict: reopened.conflict ? external : undefined, preserved: draft });
    await checkFiles([conflict.copy]);
    assert.equal(await read('.tano/config.json'), config);
    const portable = (await readdir(join(root, '.tano'), { recursive: true })).sort();
    const registry = JSON.parse(await read('.tano/identities.json'));
    assert.deepEqual(Object.keys(registry).sort(), ['files', 'format', 'reservedIds', 'revision', 'workspaceId']);
    assert.equal(registry.workspaceId, file.id);
    for (const entry of registry.files) {
      assert.deepEqual(Object.keys(entry).sort(), ['deleted', 'hash', 'id', 'path', 'version']);
    }
    const active = registry.files.filter(entry => !entry.deleted && entry.path === 'notes.md');
    assert.equal(active.length, 1);
    assert.equal(active[0].id, file.after);
    for (const entry of portable) assert.doesNotMatch(entry, /(?:sqlite|cache|[.]db$|credential|session|[.]log$)/i);
    await store.dispose();
    return { workspace: identity.id, file: file.after, rename: true, merge: true, conflict: true, junctionNotListed: true, reopened: true, portable,
      ...(strict && { junctionReadRefused: true, staleWriteRefused: true, fixtureFiles: fixtures.size }) };
  };
}
