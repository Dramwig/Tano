import { afterEach, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, toNamespacedPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AgentWorkspace, hash } from './workspace';
import { OfflineWorkbenchStore } from './offline-workbench';

let directory: string, root: string, data: string, registration: string;
const id = randomUUID();
const object = {
  version: 1,
  type: 'event',
  id: 'aaaaaa',
  name: 'One',
  description: '',
  archived: false,
  properties: {},
};

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'tano-mcp-unified-')));
  root = join(directory, 'Project');
  data = join(directory, 'data');
  mkdirSync(root);
  writeFileSync(join(root, 'note.md'), 'test');
  writeFileSync(join(root, 'AGENTS.md'), 'agent');
  const meta = join(data, 'unified-space', '.tano');
  for (const name of ['objects', 'rules']) mkdirSync(join(meta, name), { recursive: true });
  writeFileSync(join(meta, 'rules/assistant.md'), 'assistant');
  writeFileSync(join(meta, 'objects/aaaaaa.tano.json'), JSON.stringify(object));
  writeFileSync(
    join(meta, 'relations.tano-relations.json'),
    JSON.stringify({
      version: 1,
      relations: [
        {
          id: 'abcd00',
          type: 'related',
          source: { id: '111111', type: 'document' },
          target: { id: 'aaaaaa', type: 'event' },
        },
      ],
    }),
  );
  writeFileSync(
    join(meta, 'plugins.tano.json'),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          mode: 'recommended',
          integrity: 'a'.repeat(64),
          settings: {},
          manifest: {
            manifestVersion: 2,
            apiVersion: 1,
            id: 'offline-demo',
            name: 'Example',
            version: '1.0.0',
            description: 'Test',
            objectTypes: [],
            relationTypes: [],
            permissions: [],
            networkOrigins: [],
            nativeCommands: [],
            commands: [],
            views: [],
          },
        },
      ],
    }),
  );
  mkdirSync(join(data, 'workspace-registrations'));
  const canonical = toNamespacedPath(root);
  registration = join(
    data,
    'workspace-registrations',
    hash(process.platform === 'win32' ? canonical.toLowerCase() : canonical) + '.json',
  );
  writeFileSync(registration, JSON.stringify({ root: canonical, workspace_id: id }));
  const db = new DatabaseSync(join(data, 'index.sqlite'));
  db.exec(
    'CREATE TABLE files(workspace_id,path,id,hash,version,deleted); CREATE TABLE recent_workspaces(id,path)',
  );
  const insert = db.prepare("INSERT INTO files VALUES(?,?,?,'',1,?)");
  insert.run(id, 'note.md', '111111', 0);
  insert.run(id, 'old.md', '222222', 1);
  insert.run('other', 'private.md', '333333', 0);
  insert.run('tano-personal-space', '.tano/objects/aaaaaa.tano.json', 'bbbbbb', 0);
  db.close();
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it('reads mounted files and shared metadata, queues proposals and only writes the user document', () => {
  const store = new AgentWorkspace(root, data, {
    access: 'write',
    directories: [''],
    objectTypes: ['event'],
  });
  try {
    expect(store.storageMode).toBe('mount');
    expect(store.readIdentity('note.md')).toMatchObject({ fileId: '111111', workspaceId: id });
    expect(store.queryFiles()).toMatchObject({ total: 1, identitySource: 'index.sqlite' });
    const entry = store.queryObjects().items[0];
    expect(entry).toMatchObject({ fileId: 'bbbbbb', object });
    expect(store.queryRelations().relations).toHaveLength(1);
    expect(store.rules().rules.map((rule) => rule.content)).toEqual(['agent', 'assistant']);
    expect(new OfflineWorkbenchStore(root, data, id, 'read').inspectPlugins().plugins[0].id).toBe(
      'offline-demo',
    );
    expect(
      store.propose(randomUUID(), 'note.md', 'suggested', hash('test'), 'edit', 'client').written,
    ).toBe(false);
    expect(
      store.proposeChanges(
        {
          operationId: randomUUID(),
          edits: [
            {
              fileId: entry.fileId,
              path: entry.path,
              expectedHash: entry.sha256,
              content: JSON.stringify({ ...object, name: 'Two' }),
              reason: 'edit',
            },
          ],
        },
        'test',
      ).written,
    ).toBe(false);
    store.change('note.md', 'changed', hash('test'), 'test');
    expect(store.readFile('111111').content).toBe('changed');
    expect(() => store.change('.tano/rules/assistant.md', 'bad', null, 'test')).toThrow();
    expect(existsSync(join(root, '.tano'))).toBe(false);
  } finally {
    store.close();
  }
});

it('falls back to recent roots and fails closed on replaced registrations', () => {
  rmSync(registration);
  const db = new DatabaseSync(join(data, 'index.sqlite'));
  db.prepare('INSERT INTO recent_workspaces VALUES(?,?)').run(id, root);
  db.close();
  const store = new AgentWorkspace(root, data);
  try {
    expect(store.readIdentity('note.md').fileId).toBe('111111');
    writeFileSync(registration, JSON.stringify({ root: directory, workspace_id: id }));
    expect(() => store.read('note.md')).toThrow('登记无效');
  } finally {
    store.close();
  }
});
