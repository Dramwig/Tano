// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ids = ['typeset', 'kanban', 'zotero-citations', 'periodic-notes', 'daily-report'];
const manifests = await Promise.all(ids.map(async id => JSON.parse(await readFile(
  join('packages/distro-docs/src/plugins', id, 'manifest.json'), 'utf8'))));

function expectedFields(seed) {
  const fields = manifests.flatMap(({id, settingsSchema}) => settingsSchema.map(field => {
    const token = 'test-' + seed + '-' + field.key;
    const value = {
      boolean: !field.default, string: token, 'string-list': [token],
      select: field.options?.find(option => option.value !== field.default)?.value,
    }[field.type];
    assert.notEqual(value, undefined, field.key);
    return {key:'plugin.' + id + '.' + field.key, scope:field.scope, value};
  }));
  assert.equal(fields.length, 45);
  return fields;
}

// Cross-check persistent shared rules independently of the live getters.
// Per-user and device values must not travel with the workspace.
export async function inspectStoredSettings(root, seed) {
  const raw = await readFile(join(root,'.tano','plugins.tano.json'));
  const rules = JSON.parse(raw).plugins;
  assert.equal(rules.length, ids.length);
  const fields = expectedFields(seed);
  for (const id of ids) {
    const rule = rules.find(item => item.manifest.id === id);
    const prefix = 'plugin.' + id + '.';
    const expected = fields.filter(field => field.scope === 'workspace' && field.key.startsWith(prefix));
    assert.deepEqual(rule.settings, Object.fromEntries(expected.map(field => [field.key.slice(prefix.length), field.value])));
  }
  return {
    policy: createHash('sha256').update(raw).digest('hex'),
    byScope: Object.fromEntries(['device','user','workspace'].map(scope =>
      [scope, fields.filter(field => field.scope === scope).length])),
  };
}

export async function inspectSettings(page, restart, seed) {
  const fields = expectedFields(seed);
  await page.locator('.ProseMirror:visible').first().waitFor({timeout:60000});
  const click = name => page.getByRole('button', { name, exact:true }).first().click({timeout:10000});
  const wait = (items, enabled) => page.waitForFunction(({items,enabled}) => items.every(({key}) =>
    window.__settingFields().some(f => f.key === key) === enabled), {items,enabled}, {timeout:10000});
  const read = () => page.evaluate(items => items.map(({key}) => {
    const field = window.__settingFields().find(f => f.key === key);
    return {key, scope:field.scope, value:field.backing.get()};
  }), fields);
  async function toggle(modules, choice) {
    await click('组合');
    await click('单个模块');
    for (const { name } of modules) {
      const field = page.locator('label.module').filter({ hasText: name + ' ·' }).locator('select');
      await field.selectOption(choice, { timeout:7000 });
    }
    await click('预览并应用');
    await click('确认应用');
    await page.locator('.composition-backdrop').waitFor({ state:'detached', timeout:12000 });
    await wait(fields.filter(f => modules.some(m => f.key.startsWith('plugin.' + m.id + '.'))), choice === 'on');
  }
  if (restart) {
    await wait(fields,true);
    assert.deepEqual(await read(), fields);
    console.log(JSON.stringify({restart:fields.length}));
    return;
  }
  await toggle(manifests, 'on');
  const original = await read();
  for (const item of fields) {
    assert.notDeepEqual(original.find(f => f.key === item.key).value, item.value);
    await page.evaluate(({key,value}) => window.__settingFields().find(f => f.key === key).backing.set(value), item);
  }
  assert.deepEqual(await read(), fields);
  console.log(JSON.stringify({written:fields.length}));
  for (const module of manifests) {
    const previous = original.filter(f => f.key.startsWith('plugin.' + module.id + '.'));
    await page.evaluate(items => {
      window.__previous = items.map(({key,value}) => ({
        backing:window.__settingFields().find(f => f.key === key).backing,value,
      }));
    }, previous);
    const useOld = async () => {
      const result = await page.evaluate(async () => {
        const outcomes = [];
        for (const {backing,value} of window.__previous) {
          for (const run of [() => backing.get(), () => backing.set(value)]) {
            try { await run(); outcomes.push('accepted'); }
            catch (error) { outcomes.push(error.code ?? error.message); }
          }
        }
        return outcomes;
      });
      assert.deepEqual(result, Array(previous.length * 2).fill('settings_forbidden'));
      return result.length;
    };
    await toggle([module], 'off');
    const off = await useOld();
    await toggle([module], 'on');
    const restored = await useOld();
    assert.deepEqual(await read(), fields);
    console.log(JSON.stringify({id:module.id, off, restored, preserved:fields.length}));
  }
}

export async function inspectMirror(page, restart) {
  const mirror = await page.evaluate(() => {
    const fields = window.__settingFields().filter(f => f.key.startsWith('plugin.'));
    const expected = fields.map(f => ({key:f.key,value:f.backing.get()}));
    return {expected, observed:window.__readAfterRefresh()};
  });
  assert.equal(mirror.expected.length,45);
  assert.deepEqual(mirror.observed,mirror.expected);
  console.log(JSON.stringify({mirror:mirror.expected.length,reopened:restart}));
}
