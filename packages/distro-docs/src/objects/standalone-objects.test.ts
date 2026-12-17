// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createMemoryObjectBacking,
  createStandaloneObjectsClient,
  createStandaloneObjectStorage,
} from './standalone-objects';

describe('ADR 0003 Q3 standalone object & relation storage', () => {
  it('supports object and relation CRUD without a file workspace', async () => {
    const storage = createStandaloneObjectStorage({
      namespace: 'board-app',
      name: 'Board Objects',
      backing: createMemoryObjectBacking(),
    });
    const client = createStandaloneObjectsClient(storage);

    const initial = await client.load();
    expect(initial.objects).toEqual([]);
    expect(initial.relations.relations).toEqual([]);
    expect(initial.workspace.id).toBe('standalone:board-app');

    const person = await client.createObject({
      type: 'person',
      name: '林晓',
      description: '产品负责人',
      archived: false,
      properties: {},
    });
    const eventObj = await client.createObject({
      type: 'event',
      name: '看板发行版',
      description: '无工作区应用',
      archived: false,
      properties: {},
    });

    const relResult = await client.addRelation(initial.relationsSnapshot, {
      id: 'a1b2c3',
      type: 'assigned',
      source: { type: 'person', id: person.object.id },
      target: { type: 'event', id: eventObj.object.id },
      createdAt: '2026-12-17T00:00:00.000Z',
    });
    expect(relResult.file.relations).toHaveLength(1);

    const loaded = await client.load();
    expect(loaded.errors).toEqual([]);
    expect(loaded.objects.map((record) => record.object.name).sort()).toEqual(['林晓', '看板发行版']);
    expect(loaded.relations.relations).toHaveLength(1);
    expect(loaded.relations.relations[0]?.id).toBe('a1b2c3');

    // Independent concurrent edits merge via base-hash compare-and-swap.
    const externalUpdate = await client.updateObject(person, {
      ...person.object,
      description: '外部更新的简介',
    });
    const merged = await client.updateObject(person, {
      ...person.object,
      name: '林晓（已改名）',
    });
    expect(merged.object.name).toBe('林晓（已改名）');
    expect(merged.object.description).toBe('外部更新的简介');
    expect(merged.snapshot.hash).not.toBe(externalUpdate.snapshot.hash);

    // Removing the relation preserves row-level compare-and-swap.
    const afterRemove = await client.removeRelation(loaded.relationsSnapshot, loaded.relations.relations[0]!);
    expect(afterRemove.file.relations).toHaveLength(0);
  });

  it('isolates namespaces and rejects invalid paths or corrupted payloads without overwriting data', async () => {
    const backing = createMemoryObjectBacking();
    const alphaStorage = createStandaloneObjectStorage({ namespace: 'alpha', backing });
    const alpha = createStandaloneObjectsClient(alphaStorage);
    const beta = createStandaloneObjectsClient(
      createStandaloneObjectStorage({ namespace: 'beta', backing }),
    );

    await alpha.createObject({
      type: 'person',
      name: '仅在 Alpha',
      description: '',
      archived: false,
      properties: {},
    });
    expect((await alpha.load()).objects).toHaveLength(1);
    expect((await beta.load()).objects).toHaveLength(0);

    await expect(alpha.storage.create('note.md', '# not allowed')).rejects.toThrow('独立对象存储仅允许');
    await expect(alpha.storage.read('../escape.json')).rejects.toThrow('独立对象存储仅允许');

    backing.setItem(alphaStorage.storageKey, '{corrupted');
    await expect(alpha.load()).rejects.toThrow('独立对象存储损坏');
    // Corrupted raw payload is preserved intact.
    expect(backing.getItem(alphaStorage.storageKey)).toBe('{corrupted');
  });
});
