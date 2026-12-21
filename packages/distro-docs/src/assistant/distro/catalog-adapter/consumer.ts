// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { ModuleContext } from '@tano.page/kernel';

type Context = Pick<ModuleContext, 'signal' | 'optionalCapability' | 'onDispose'>;
const contexts = new WeakMap<Pinia, Context>();

export function bindCatalogAdapter(pinia: Pinia, ctx: Context) {
  contexts.set(pinia, ctx);
  ctx.onDispose(() => { if (contexts.get(pinia) === ctx) contexts.delete(pinia); });
}

async function readAdapter(pinia: Pinia | undefined, operation: 'catalog' | 'quota') {
  const ctx = pinia && contexts.get(pinia);
  if (!ctx) return {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const provider = ctx.optionalCapability<Record<typeof operation, () => Promise<unknown>>>('models.provider');
    if (!provider) return {};
    const result = await Promise.race([
      provider[operation](),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 500); }),
    ]) as { contract: number; root: string; identifiers: string[]; formats: Record<string, string[]> } | null;
    if (!result || result.contract !== 1 ||
        ctx.signal.aborted || !ctx.optionalCapability('models.provider')) return {};
    if (operation === 'quota') {
      const formats = result.formats;
      if (!formats || typeof formats !== 'object' || Array.isArray(formats) || Object.keys(formats).length > 8) return {};
      for (const [mode, values] of Object.entries(formats)) {
        if (!['generic','deepseek','siliconflow','openrouter','newapi','sub2api','codex','claude'].includes(mode) ||
            !Array.isArray(values) || !values.length || values.length > 6 || new Set(values).size !== values.length ||
            values.some(field => typeof field !== 'string' || !/^[a-z][A-Za-z]{1,24}$/.test(field))) return {};
      }
      return { quotaFormats: formats };
    }
    if (result.root !== 'models') return {};
    const fields = result.identifiers;
    if (!Array.isArray(fields) || !fields.length || fields.length > 3 ||
        new Set(fields).size !== fields.length || fields.some(k => !['model', 'id', 'name'].includes(k))) return {};
    return { catalogFormats: fields };
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

export const catalogArgs = (pinia?: Pinia) => readAdapter(pinia, 'catalog');
export const quotaArgs = (pinia?: Pinia) => readAdapter(pinia, 'quota');
