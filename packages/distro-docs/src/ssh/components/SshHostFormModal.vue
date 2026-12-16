<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { nextTick, ref, watch } from 'vue';
import { LoaderCircle, Wifi, X } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import ModalBackdrop from '@tano.page/workbench/shell/components/ModalBackdrop.vue';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import { useSshStore } from '../store';
import type { SshAuthMethod, SshHostInput, SshHostProfile } from '../types';

const props = defineProps<{
  open: boolean;
  host?: SshHostProfile | null;
  submitLabel?: string;
}>();
const emit = defineEmits<{
  close: [];
  saved: [profile: SshHostProfile];
}>();

const ssh = useSshStore();
const { overlays, window: hostWindow } = useWindowContext();
const dialogEl = ref<HTMLElement | null>(null);
const firstInput = ref<HTMLInputElement | null>(null);
const saving = ref(false);
const testing = ref(false);
const error = ref('');
const notice = ref('');

function emptyForm(): SshHostInput {
  return {
    id: null,
    name: '',
    host: '',
    port: 22,
    username: '',
    authMethod: 'auto',
    identityFile: '',
    proxyJump: '',
    proxyCommand: '',
    forwardAgent: false,
    password: '',
    passphrase: '',
    clearPassword: false,
    clearPassphrase: false,
  };
}

function formFromProfile(profile: SshHostProfile): SshHostInput {
  return {
    id: profile.id,
    name: profile.name,
    host: profile.host,
    port: profile.port,
    username: profile.username,
    authMethod: profile.authMethod,
    identityFile: profile.identityFile ?? '',
    proxyJump: profile.proxyJump ?? '',
    proxyCommand: profile.proxyCommand ?? '',
    forwardAgent: profile.forwardAgent,
    password: '',
    passphrase: '',
    clearPassword: false,
    clearPassphrase: false,
  };
}

const hostForm = ref<SshHostInput>(emptyForm());

function requestClose() {
  if (saving.value || testing.value) return;
  emit('close');
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  requestClose();
}

watch(
  () => [props.open, props.host] as const,
  ([open, host], _prev, onCleanup) => {
    if (!open) return;
    hostForm.value = host ? formFromProfile(host) : emptyForm();
    error.value = '';
    notice.value = '';
    saving.value = false;
    testing.value = false;
    hostWindow.addEventListener('keydown', onWindowKeydown, true);
    onCleanup(() => hostWindow.removeEventListener('keydown', onWindowKeydown, true));
    void nextTick(() => (firstInput.value ?? dialogEl.value)?.focus({ preventScroll: true }));
  },
  { immediate: true },
);

function buildPayload(): SshHostInput {
  return {
    ...hostForm.value,
    name: hostForm.value.name.trim() || hostForm.value.host.trim(),
    host: hostForm.value.host.trim(),
    username: hostForm.value.username.trim(),
    port: Number(hostForm.value.port) || 22,
    identityFile: hostForm.value.identityFile?.trim() || null,
    proxyJump: hostForm.value.proxyJump?.trim() || null,
    proxyCommand: hostForm.value.proxyCommand?.trim() || null,
    password: hostForm.value.password ? hostForm.value.password : null,
    passphrase: hostForm.value.passphrase ? hostForm.value.passphrase : null,
  };
}

async function testConnection() {
  if (saving.value || testing.value) return;
  saving.value = true;
  testing.value = true;
  error.value = '';
  notice.value = '';
  try {
    const saved = await ssh.saveHost(buildPayload());
    hostForm.value.id = saved.id;
    const res = await ssh.testHost(saved.id);
    const caps = [
      res.capabilities.fastScan ? 'Python3' : 'SFTP',
      res.capabilities.git ? 'Git' : '',
      res.capabilities.node ? `Node ${res.capabilities.nodeVersion ?? ''}`.trim() : '',
    ]
      .filter(Boolean)
      .join(' · ');
    notice.value = t('连接测试成功：{0}（{1}ms，{2}）', [res.hostLabel, String(res.latencyMs), caps]);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    saving.value = false;
    testing.value = false;
  }
}

async function submit() {
  if (saving.value || testing.value) return;
  saving.value = true;
  error.value = '';
  try {
    const saved = await ssh.saveHost(buildPayload());
    emit('saved', saved);
    emit('close');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Teleport v-if="open" :to="overlays">
    <ModalBackdrop class="ssh-host-form-backdrop" @close="requestClose">
      <section
        ref="dialogEl"
        class="modal ssh-host-form-modal tano-form"
        data-surface-role="dialog"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        :aria-label="hostForm.id ? t('编辑 SSH 服务器') : t('新建 SSH 服务器')"
      >
        <header class="ssh-host-form-header">
          <h2>{{ hostForm.id ? t('编辑 SSH 服务器') : t('新建 SSH 服务器') }}</h2>
          <button
            type="button"
            class="icon-button"
            :disabled="saving || testing"
            :aria-label="t('关闭')"
            @click="requestClose"
          >
            <X :size="16" />
          </button>
        </header>

        <form class="ssh-host-form" @submit.prevent="submit">
          <div class="ssh-host-form-body">
            <p v-if="error" class="form-error" role="alert">{{ error }}</p>
            <p v-if="notice" class="ssh-notice" role="status">{{ notice }}</p>

            <div class="ssh-form-grid">
              <label>
                <span>{{ t('显示名称') }}</span>
                <input
                  ref="firstInput"
                  v-model="hostForm.name"
                  type="text"
                  :placeholder="t('例如：GPU 研发机')"
                />
              </label>
              <label>
                <span>{{ t('主机地址 / IP') }}</span>
                <input v-model="hostForm.host" type="text" required placeholder="10.0.0.5" />
              </label>
              <label>
                <span>{{ t('端口') }}</span>
                <input v-model.number="hostForm.port" type="number" min="1" max="65535" />
              </label>
              <label>
                <span>{{ t('用户名') }}</span>
                <input v-model="hostForm.username" type="text" required placeholder="ubuntu" />
              </label>
              <label>
                <span>{{ t('认证方式') }}</span>
                <select v-model="hostForm.authMethod as SshAuthMethod">
                  <option value="auto">{{ t('自动（Agent → 密钥 → 密码）') }}</option>
                  <option value="agent">{{ t('仅 SSH Agent') }}</option>
                  <option value="key">{{ t('私钥文件') }}</option>
                  <option value="password">{{ t('密码 / 交互验证') }}</option>
                </select>
              </label>
              <label>
                <span>{{ t('私钥路径（可选）') }}</span>
                <input v-model="hostForm.identityFile" type="text" placeholder="~/.ssh/id_ed25519" />
              </label>
              <label>
                <span>{{ t('跳板机 ProxyJump（可选）') }}</span>
                <input v-model="hostForm.proxyJump" type="text" placeholder="bastion.example.com" />
              </label>
              <label>
                <span>{{ t('ProxyCommand（可选）') }}</span>
                <input v-model="hostForm.proxyCommand" type="text" placeholder="ssh -W %h:%p jump" />
              </label>
            </div>

            <label v-if="hostForm.authMethod === 'password' || hostForm.authMethod === 'auto'" class="ssh-secret-row">
              <span>{{ t('密码（可选，将安全保存到系统凭据库）') }}</span>
              <input v-model="hostForm.password" type="password" autocomplete="new-password" />
            </label>
          </div>

          <footer class="ssh-form-actions">
            <button
              type="button"
              class="secondary-button ssh-form-btn"
              :disabled="saving || testing || !hostForm.host.trim() || !hostForm.username.trim()"
              @click="testConnection"
            >
              <LoaderCircle v-if="testing" :size="14" class="spinning" />
              <Wifi v-else :size="14" />
              <span>{{ testing ? t('测试中…') : t('测试连接') }}</span>
            </button>
            <div class="ssh-form-actions-end">
              <button
                type="button"
                class="secondary-button ssh-form-btn"
                :disabled="saving || testing"
                @click="requestClose"
              >
                {{ t('取消') }}
              </button>
              <button type="submit" class="primary-button ssh-form-btn" :disabled="saving || testing">
                {{ saving && !testing ? t('正在保存…') : submitLabel ?? t('保存') }}
              </button>
            </div>
          </footer>
        </form>
      </section>
    </ModalBackdrop>
  </Teleport>
</template>

<style scoped>
.ssh-host-form-backdrop {
  z-index: 240;
}
.ssh-host-form-modal {
  width: min(520px, 94vw);
  max-height: min(680px, calc(100vh - 56px));
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  border-radius: 14px;
}
.ssh-host-form-modal:focus {
  outline: none;
}
.ssh-host-form-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.ssh-host-form-header h2 {
  margin: 0;
  font-size: 17px;
}
.ssh-host-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  flex: 1;
}
.ssh-host-form-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  margin: -6px;
  padding: 6px;
}
.ssh-notice {
  margin: 0;
  font-size: 12.5px;
  color: var(--muted);
}
.ssh-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
}
@media (max-width: 560px) {
  .ssh-form-grid {
    grid-template-columns: 1fr;
  }
}
.ssh-form-grid label,
.ssh-secret-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
}
.ssh-form-grid input,
.ssh-form-grid select,
.ssh-secret-row input {
  width: 100%;
}
.ssh-form-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.ssh-form-actions-end {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ssh-form-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  font-size: 13px;
}
</style>
