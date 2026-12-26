// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from '@milkdown/kit/ctx';
import { defaultCapabilities, type WorkspaceCapabilities } from '@tano.page/protocol/editor-runtime';

export * from '@tano.page/protocol/editor-runtime';

// Policy belongs to the codec instance, never to a process-wide current workspace.
const runtimes = new WeakMap<Ctx, { policy: () => WorkspaceCapabilities; completeSpacing?: () => boolean }>();
export function configureMarkdownRuntime(ctx: Ctx, policy: () => WorkspaceCapabilities, completeSpacing?: () => boolean) {
  runtimes.set(ctx, { policy, completeSpacing });
}
export function markdownPolicy(ctx: Ctx) {
  return runtimes.get(ctx)?.policy() ?? defaultCapabilities;
}
export function completesMarkdownSpacing(ctx: Ctx) {
  return runtimes.get(ctx)?.completeSpacing?.() === true;
}
