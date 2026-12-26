<script setup lang="ts">
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window, document } = useWindowContext();

import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t, uiLocale } from '@tano.page/workbench/i18n';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { workspaceInvoke as invoke } from '@tano.page/workspace/adapter';
import { Bot, X, Terminal, RefreshCw, FileText, Copy, UploadCloud } from 'lucide-vue-next';
import { workspaceAgentGuide, assistantRulesPath } from '@tano.page/protocol';
import type { AgentChange, AgentChangeDetail, AgentSetup } from '@tano.page/protocol';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { PERSONAL_SPACE_ID, getActiveUnifiedSpace } from '@tano.page/workspace/workspace/mounts';
import { getActivePinia } from 'pinia';
import { remoteMcp } from '../distro/ports/remote-mcp';
import { native } from '@tano.page/workspace/workspace/adapter';
import { mobile } from '@tano.page/workbench/platform';
import ChangeDiff from '@tano.page/workspace/documents/components/ChangeDiff.vue';
const props = defineProps<{ workspaceId: string }>();
const emit = defineEmits<{ close: [] }>();
const workspace = useWorkspaceStore();
const pinia = getActivePinia();
const isUnifiedSpace = computed(() => workspace.workspace?.id === PERSONAL_SPACE_ID);
const mountedFolders = computed(() => {
  void workspace.workspace?.files;
  return isUnifiedSpace.value ? (getActiveUnifiedSpace()?.listMounts() ?? []) : [];
});
const selectedMountId = ref(mountedFolders.value[0]?.id ?? '');
const selectedMount = computed(
  () =>
    mountedFolders.value.find((m) => m.id === selectedMountId.value) ??
    mountedFolders.value[0],
);
const targetWorkspaceId = computed(() =>
  isUnifiedSpace.value ? (selectedMount.value?.id ?? props.workspaceId) : props.workspaceId,
);
const targetDisplayName = computed(() =>
  isUnifiedSpace.value
    ? (selectedMount.value?.name ?? workspace.workspace?.name ?? '')
    : (workspace.workspace?.name ?? ''),
);
const localMcp = native && !mobile && !workspace.isWeb;
const tab = ref<'guide' | 'changes' | 'mcp'>('guide');
const mcpMode = ref<'direct' | 'bridge'>('direct');
const syncingMcp = ref(false);
const purpose = ref('');
const language = ref<'zh' | 'en'>('zh');
const draft = computed(() =>
  workspaceAgentGuide(targetDisplayName.value, purpose.value, language.value),
);
const targetRulesPath = computed(() =>
  isUnifiedSpace.value && selectedMount.value
    ? `${selectedMount.value.prefix}/${assistantRulesPath}`
    : assistantRulesPath,
);
const existing = computed(() => {
  if (isUnifiedSpace.value && selectedMount.value) {
    const prefix = `${selectedMount.value.prefix}/`;
    return (
      workspace.workspace?.files.find((file) => file.path === targetRulesPath.value) ??
      workspace.workspace?.files.find(
        (file) => file.path.startsWith(prefix) && /^agents\.md$/i.test(file.path.slice(prefix.length)),
      )
    );
  }
  return (
    workspace.workspace?.files.find((file) => file.path === assistantRulesPath) ??
    workspace.workspace?.files.find((file) => /^agents\.md$/i.test(file.path))
  );
});
const error = ref(''),
  notice = ref('');
const busy = ref(false),
  loading = ref(false);
const setup = ref<AgentSetup>();
const changes = ref<AgentChange[]>([]);
const selected = ref<AgentChangeDetail>();
const closeButton = ref<HTMLButtonElement>();
const originalFocus = document.activeElement as HTMLElement | null;
let disposed = false,
  request = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const config = computed(() => {
  if (!setup.value) return '';
  if (setup.value.remote) {
    const chosen =
      mcpMode.value === 'bridge'
        ? (setup.value.bridgeConfig ?? setup.value.config)
        : (setup.value.directConfig ?? setup.value.config);
    return JSON.stringify(chosen, null, 2);
  }
  return JSON.stringify(setup.value.config, null, 2);
});
async function syncRemoteMcp() {
  if (!setup.value?.hostId || syncingMcp.value) return;
  syncingMcp.value = true;
  error.value = '';
  notice.value = '';
  try {
    const res = await remoteMcp(pinia).syncMcp(setup.value.hostId);
    const refreshed = await invoke<AgentSetup>('agent_setup', { workspaceId: targetWorkspaceId.value });
    if (!disposed) {
      setup.value = refreshed;
      notice.value = res.uploaded
        ? t('已将 tano-mcp 同步到远端：{0}（Node {1}）', [res.remoteScriptPath, res.nodeVersion])
        : t('远端 tano-mcp 已是最新版本（Node {0}）', [res.nodeVersion]);
    }
  } catch (reason) {
    if (!disposed) error.value = String(reason);
  } finally {
    if (!disposed) syncingMcp.value = false;
  }
}
const status = { get prepared() { return t('结果待核对'); }, get applied() { return t('已写入'); }, get failed() { return t('未写入'); } };
async function run(task: () => Promise<void>) {
  if (busy.value || workspace.workspace?.id !== props.workspaceId) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    await task();
  } catch (reason) {
    error.value = String(reason);
  } finally {
    busy.value = false;
  }
}
async function createGuide() {
  await run(async () => {
    await workspace.refresh();
    if (workspace.workspace?.id !== props.workspaceId) throw new Error(t('工作区已切换'));
    if (existing.value) await workspace.openFile(existing.value);
    else await workspace.create(targetRulesPath.value, false, draft.value, props.workspaceId);
    emit('close');
  });
}
async function terminal() {
  if (!localMcp) return;
  await run(async () => {
    if (!(await workspace.flush())) throw new Error(t('请先完成文档保存'));
    await invoke('open_workspace_terminal', { workspaceId: targetWorkspaceId.value });
    notice.value = t('已在所选文件夹打开系统终端。');
  });
}
async function load() {
  if (!localMcp || loading.value) return;
  if (isUnifiedSpace.value && mountedFolders.value.length === 0) return;
  loading.value = true;
  try {
    const result = await invoke<AgentChange[]>('agent_changes', {
      workspaceId: targetWorkspaceId.value,
      selected: null,
    });
    if (!disposed) changes.value = result;
  } catch (reason) {
    if (!disposed) error.value = String(reason);
  } finally {
    loading.value = false;
  }
}
async function preview(item: AgentChange) {
  if (!localMcp) return;
  const current = ++request;
  selected.value = undefined;
  error.value = '';
  try {
    const result = await invoke<AgentChangeDetail[]>('agent_changes', {
      workspaceId: targetWorkspaceId.value,
      selected: item.id,
    });
    if (!disposed && current === request) selected.value = result[0];
  } catch (reason) {
    if (!disposed && current === request) error.value = String(reason);
  }
}
async function copyConfig() {
  await run(async () => {
    await navigator.clipboard.writeText(config.value);
    notice.value = t('MCP 配置已复制。');
  });
}
function trap(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation();
    if (!busy.value) emit('close');
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = [
    ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
      'button:not(:disabled), input, textarea, select, [tabindex="0"]',
    ),
  ];
  const first = controls[0],
    last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
async function refreshSetup() {
  if (!localMcp) return;
  if (isUnifiedSpace.value && mountedFolders.value.length === 0) {
    setup.value = undefined;
    changes.value = [];
    selected.value = undefined;
    return;
  }
  error.value = '';
  selected.value = undefined;
  try {
    const result = await invoke<AgentSetup>('agent_setup', { workspaceId: targetWorkspaceId.value });
    if (!disposed) setup.value = result;
  } catch (reason) {
    if (!disposed) error.value = String(reason);
  }
  await load();
}
watch(selectedMountId, () => {
  if (!disposed && localMcp) void refreshSetup();
});
onMounted(async () => {
  closeButton.value?.focus();
  if (localMcp) {
    await refreshSetup();
    if (!disposed)
      timer = setInterval(() => {
        void load();
      }, 3000);
  }
});
onBeforeUnmount(() => {
  disposed = true;
  request++;
  clearInterval(timer);
  originalFocus?.focus();
});

</script>
<template>
  <div v-surface-motion="'AgentPanel:0'" class="modal-backdrop" data-surface-role="backdrop" @mousedown.self="!busy && emit('close')">
    <section
      class="modal agent-modal" data-surface-role="dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="t('与 Agent 一起工作')"
      @keydown="trap"
    >
      <div class="modal-heading">
        <h2><Bot :size="21" />{{ t('与 Agent 一起工作') }}</h2>
        <button
          ref="closeButton"
          class="icon-button"
          :aria-label="t('关闭 Agent 工作台')"
          :disabled="busy"
          @click="emit('close')"
        >
          <X :size="19" />
        </button>
      </div>
      <p class="panel-hint">{{ targetDisplayName }} {{ t('· 普通 Markdown，是共同的工作界面。') }}</p>
      <div v-if="isUnifiedSpace && mountedFolders.length > 1" class="agent-mount-selector">
        <label>
          <span>{{ t('目标目录') }}</span>
          <select v-model="selectedMountId" :aria-label="t('选择目标目录')" :disabled="busy">
            <option v-for="mount in mountedFolders" :key="mount.id" :value="mount.id">
              {{ mount.name }}（{{ mount.path }}）
            </option>
          </select>
        </label>
      </div>
      <p v-if="isUnifiedSpace && mountedFolders.length === 0" class="panel-hint">
        {{ t('请先在侧栏或「通用 → 目录与存储」添加一个本地文件夹，即可配置外部 Agent 与 MCP。') }}
      </p>
      <div class="agent-tabs">
        <button :class="{ active: tab === 'guide' }" @click="tab = 'guide'">{{ t('工作区指引') }}</button
        ><button
          v-if="!mobile"
          :disabled="!localMcp"
          :class="{ active: tab === 'changes' }"
          @click="tab = 'changes'"
        >
          {{ t('Agent 活动') }} <small>{{ changes.length }}</small></button
        ><button
          v-if="!mobile"
          :disabled="!localMcp"
          :class="{ active: tab === 'mcp' }"
          @click="tab = 'mcp'"
        >
          {{ t('连接 MCP') }}</button
        ><button
          v-if="!mobile"
          class="agent-terminal"
          :disabled="!localMcp || busy"
          @click="terminal"
        >
          <Terminal :size="15" />{{ t('在此打开终端') }}
        </button>
      </div>
      <p v-if="mobile" class="panel-hint">
        {{ t('手机与电脑连接同一同步空间后，电脑上的 Agent 修改会同步到这里。本机 MCP 与终端在电脑端使用。') }}
      </p>
      <p v-else-if="!localMcp" class="panel-hint">
        {{
          workspace.isDemo ? t('浏览器演示可查看和编辑工作区指引。') : t('这里可查看和编辑工作区指引。')
        }}{{ t('本机 MCP 与终端请在桌面版的本地工作区使用。') }}
      </p>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <p v-if="notice" class="panel-hint" role="status">{{ notice }}</p>
      <div v-if="tab === 'guide'" class="agent-guide">
        <template v-if="existing"
          ><div class="agent-existing">
            <FileText :size="28" />
            <h3>{{ t('这个空间已有') }} {{ existing.path }}</h3>
            <p>{{ t('直接查看和编辑现有约定。') }}</p>
            <button class="primary-button" :disabled="busy" @click="createGuide">
              {{ t('打开已有指引') }}
            </button>
          </div></template
        >
        <template v-else
          ><p class="panel-hint">
            {{ t('工作区助手约定') }}
          </p>
          <label
            >{{ t('工作背景') }}<textarea
              v-model="purpose"
              maxlength="4000"
              rows="2"
              :placeholder="t('例如：这里保存论文研究笔记，请保留引用与实验数据。')"
            /></label
          ><label
            >{{ t('默认语言') }}<select v-model="language">
              <option value="zh">{{ t('简体中文') }}</option>
              <option value="en">English</option>
            </select></label
          ><label
            >{{ t('生成预览') }}<textarea
              class="agent-preview"
              readonly
              :value="draft"
              :aria-label="t('助手约定生成预览')"
            /></label
          ><button
            class="primary-button"
            :disabled="busy || workspace.workspace?.readOnly"
            @click="createGuide"
          >
            {{ t('创建助手约定') }}
          </button></template
        >
      </div>
      <div v-else-if="tab === 'changes'" class="agent-activity">
        <p class="panel-hint">
          {{ t('显示最近 200 条 MCP 直接写入记录。完整记录保存在本机；审阅提案及结果可在助手会话查看。客户端名称由对方声明。') }}
        </p>
        <button class="secondary-button" :disabled="loading || !localMcp" @click="load">
          <RefreshCw :size="14" />{{ t('刷新记录') }}
        </button>
        <p v-if="!changes.length" class="panel-hint">
          {{ t('还没有 MCP 写入记录。连接后，通过 Tano 工具修改文档就会出现在这里。') }}
        </p>
        <div v-else class="agent-history">
          <div class="agent-change-list">
            <button
              v-for="item in changes"
              :key="item.id"
              :class="{ active: selected?.id === item.id }"
              @click="preview(item)"
            >
              <strong>{{ item.path }}</strong
              ><span
                >{{ status[item.status] }} · {{ item.client }} ·
                {{ item.instanceId ? item.instanceId.slice(0, 8) : t('旧记录') }}</span
              ><time>{{ new Date(item.createdAt).toLocaleString(uiLocale) }}</time>
            </button>
          </div>
          <div class="agent-change-preview">
            <template v-if="selected"
              ><h3>{{ selected.path }}</h3>
              <p class="panel-hint">
                {{ status[selected.status] }} · MCP / {{ selected.client }} {{ t('· 实例') }}
                {{ selected.instanceId ? selected.instanceId.slice(0, 8) : t('旧记录') }}
              </p>
              <p v-if="selected.status === 'prepared'" class="form-error">
                {{ t('工具在完成确认前中断。下面是拟写入的变化，请打开当前文档核对实际结果。') }}
              </p>
              <p v-if="selected.error" class="form-error">{{ selected.error }}</p>
              <ChangeDiff
                v-if="
                  selected.afterContent != null &&
                  (selected.beforeContent != null || selected.operation === 'create')
                "
                :before="selected.beforeContent ?? ''"
                :after="selected.afterContent"
              />
              <p v-else class="panel-hint">
                {{ t('此历史记录仅保留内容校验值，未保存差异正文。') }}
              </p>
              <details>
                <summary>{{ t('内容校验值') }}</summary>
                <code>{{ selected.beforeHash ?? t('新建文档') }}<br />→ {{ selected.afterHash }}</code>
              </details></template
            >
            <p v-else class="panel-hint">{{ t('选择一条记录，查看修改前后。') }}</p>
          </div>
        </div>
      </div>
      <div v-else class="agent-mcp">
        <p>
          {{ t('把配置加入支持 MCP 的 Agent 客户端，即可查询文件、对象和数据表，并提交跨文件修改提案。') }}
        </p>
        <template v-if="setup?.remote">
          <p class="panel-hint">
            {{ t('当前为 SSH 远端工作区：{0}（{1}）。', [setup.hostLabel ?? setup.hostId ?? '', setup.remotePath ?? '']) }}
            {{ setup.remoteDeployed ? t('远端已部署 tano-mcp.cjs。') : t('远端尚未同步 tano-mcp.cjs，请先点击下方同步按钮。') }}
          </p>
          <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px">
            <button
              type="button"
              class="primary-button"
              :disabled="!setup.bundled || syncingMcp || busy"
              @click="syncRemoteMcp"
            >
              <UploadCloud :size="15" />
              <span>{{ syncingMcp ? t('正在同步到远端…') : t('同步 tano-mcp 到远端') }}</span>
            </button>
            <button
              type="button"
              class="secondary-button"
              :class="{ active: mcpMode === 'direct' }"
              @click="mcpMode = 'direct'"
            >
              {{ t('远端直连配置') }}
            </button>
            <button
              type="button"
              class="secondary-button"
              :class="{ active: mcpMode === 'bridge' }"
              @click="mcpMode = 'bridge'"
            >
              {{ t('本机 SSH 桥接配置') }}
            </button>
          </div>
        </template>
        <p class="panel-hint">
          {{ t('需要 Node.js 22.13 或更新版本（内置 node:sqlite）。默认允许读取和提交提案，修改需在 Tano 中审阅采纳。') }}
        </p>
        <textarea
          readonly
          :value="config || t('请在桌面版工作区中获取配置。')"
          class="agent-preview"
          :aria-label="t('MCP 客户端配置')"
        /><button class="secondary-button" :disabled="!setup?.bundled || busy" @click="copyConfig">
          <Copy :size="15" />{{ t('复制配置') }}
        </button>
        <p v-if="setup && !setup.bundled" class="form-error">
          {{ t('缺少 MCP 程序，请重新构建或安装 Tano。') }}
        </p>
        <p class="panel-hint">
          {{ t('修改使用稳定文件 ID 和 SHA-256。可通过配置限制目录和对象类型；直接写入需显式启用 --access write。') }}
        </p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.agent-mount-selector {
  margin: 8px 0 12px;
}
.agent-mount-selector label {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--muted);
}
.agent-mount-selector select {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--control-border, var(--line));
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
}
</style>
