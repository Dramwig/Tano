import { watch } from 'vue';
import {
  pluginRecord,
  type PluginJson,
  type Workspace,
} from '@tano.page/protocol';
import type { ExternalSlashCommand } from '@tano.page/editor/slash-commands';
import type {
  ExternalCodeBlockRenderer,
  ExternalEditorDecoration,
} from '@tano.page/editor/external-decorations';
import { createKernelViewFrame } from '@tano.page/workbench/kernel-host/kernel/view-host';
import type { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';

export function createEditorPluginAdapters(
  getStore: () => ReturnType<typeof useWorkspaceStore>,
  getWorkspace: () => Workspace | null,
) {
  const codeBlockRendererCache = new Map<
    string,
    { source: readonly unknown[]; list: ExternalCodeBlockRenderer[] }
  >();

  function editorPluginSlashCommands(fileId: string): ExternalSlashCommand[] {
    const ws = getWorkspace();
    const store = getStore();
    if (!ws) return [];
    return store.pluginSlashCommands.map((cmd) => ({
      id: cmd.key,
      label: cmd.label,
      marker: cmd.pluginName,
      keywords: [...(cmd.keywords ?? []), cmd.pluginName, cmd.id].join(' '),
      description: cmd.description,
      execute: () => {
        void store
          .interactWithPlugin({
            workspaceId: ws.id,
            pluginId: cmd.pluginId,
            instanceId: cmd.instanceId,
            kind: 'command',
            name: cmd.command,
            payload: { workspaceId: ws.id, fileId, source: 'slash' },
          })
          .catch((error) => store.report(String(error)));
      },
    }));
  }

  function editorPluginDecorations(fileId: string): ExternalEditorDecoration[] {
    const ws = getWorkspace();
    const store = getStore();
    if (!ws) return [];
    return store.pluginDecorationsFor(fileId).map((item) => ({
      key: item.key,
      from: item.from,
      to: item.to,
      tone: item.tone,
      badge: item.badge,
      tooltip: item.tooltip,
      ...(item.command
        ? {
            onClick: () => {
              void store
                .interactWithPlugin({
                  workspaceId: ws.id,
                  pluginId: item.pluginId,
                  instanceId: item.instanceId,
                  kind: 'command',
                  name: item.command!,
                  payload: {
                    workspaceId: ws.id,
                    fileId,
                    source: 'decoration',
                    decorationId: item.id,
                    from: item.from,
                    to: item.to,
                  },
                })
                .catch((error) => store.report(String(error)));
            },
          }
        : {}),
    }));
  }

  function editorPluginCodeBlockRenderers(fileId: string): ExternalCodeBlockRenderer[] {
    const ws = getWorkspace();
    const store = getStore();
    const source = store.pluginCodeBlockRenderers;
    if (!ws || !source.length) return [];
    const cacheKey = `${ws.id}:${fileId}`;
    const cached = codeBlockRendererCache.get(cacheKey);
    if (cached && cached.source === source) return cached.list;
    const list: ExternalCodeBlockRenderer[] = source.map((renderer) => ({
      id: `${renderer.key}:${renderer.instanceId}:${renderer.bundle ? 'ready' : 'pending'}`,
      languages: renderer.languages,
      label: renderer.label ?? renderer.pluginName,
      height: renderer.height,
      mount(container, context) {
        const bundle = renderer.bundle;
        if (!bundle) {
          const doc = container.ownerDocument;
          const placeholder = doc.createElement('div');
          placeholder.className = 'tano-plugin-code-loading';
          placeholder.setAttribute('role', 'status');
          placeholder.setAttribute('aria-live', 'polite');
          const spinner = doc.createElement('span');
          spinner.className = 'tano-plugin-code-spinner';
          spinner.setAttribute('aria-hidden', 'true');
          const text = doc.createElement('span');
          text.textContent = `正在加载 ${renderer.label ?? renderer.pluginName}…`;
          placeholder.append(spinner, text);
          container.replaceChildren(placeholder);
          void store.ensurePluginActivated(renderer.pluginId).catch(() => {});
          return {
            update() {},
            dispose() {
              placeholder.remove();
            },
          };
        }
        const workspaceId = ws.id;
        const diagnostic = (level: string, message: string) => {
          void store
            .interactWithPlugin({
              workspaceId,
              pluginId: renderer.pluginId,
              instanceId: renderer.instanceId,
              name: renderer.view,
              kind: 'diagnostic',
              payload: { level, message },
            })
            .catch(() => {});
        };
        const updateSource = context.updateSource;
        let latestContext = {
          language: context.language,
          source: context.source,
          readonly: context.readonly,
        };
        const readWorkerState = (): PluginJson | undefined => {
          const runtime = store.pluginRuntime.find(
            (item) => item.id === renderer.pluginId && item.instanceId === renderer.instanceId,
          );
          return runtime?.views.find((view) => view.id === renderer.view)?.custom?.state;
        };
        const buildState = (
          ctx: { language: string; source: string; readonly: boolean },
          workerState: PluginJson | undefined = readWorkerState(),
        ): PluginJson => ({
          kind: 'codeBlock',
          fileId,
          language: ctx.language,
          source: ctx.source,
          readonly: ctx.readonly,
          ...(workerState !== undefined ? { data: workerState } : {}),
        });
        const sandbox = createKernelViewFrame(
          container,
          bundle,
          buildState(latestContext),
          async (payload) => {
            if (
              pluginRecord(payload) &&
              payload.type === 'codeBlock.updateSource' &&
              typeof payload.source === 'string' &&
              payload.source.length <= 200 * 1024 &&
              !latestContext.readonly
            ) {
              updateSource(payload.source);
              return;
            }
            await store.interactWithPlugin({
              workspaceId,
              pluginId: renderer.pluginId,
              instanceId: renderer.instanceId,
              name: renderer.view,
              kind: 'message',
              payload: { fileId, language: latestContext.language, payload },
            });
          },
          (cause) => {
            diagnostic('error', cause);
          },
          diagnostic,
        );
        const stopWorkerWatch = watch(readWorkerState, (nextWorkerState) => {
          sandbox.update(buildState(latestContext, nextWorkerState));
        });
        return {
          update(nextContext) {
            latestContext = {
              language: nextContext.language,
              source: nextContext.source,
              readonly: nextContext.readonly,
            };
            sandbox.update(buildState(latestContext));
          },
          dispose() {
            stopWorkerWatch();
            sandbox.dispose();
          },
        };
      },
    }));
    codeBlockRendererCache.set(cacheKey, { source, list });
    if (codeBlockRendererCache.size > 32) {
      codeBlockRendererCache.delete(codeBlockRendererCache.keys().next().value!);
    }
    return list;
  }

  return {
    editorPluginSlashCommands,
    editorPluginDecorations,
    editorPluginCodeBlockRenderers,
  };
}
