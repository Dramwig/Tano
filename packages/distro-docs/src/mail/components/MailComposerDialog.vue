<script setup lang="ts">
import '@tano.page/workbench/styles/overlays/mail.css';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { AlertTriangle, Paperclip, Send, X } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { useMailStore } from '../store';
import { markdownToEmailHtml } from '../mail-markdown';
import { composerSession } from './composer-session';

const mail = useMailStore();

const form = computed(() => composerSession(mail.composeSeed ?? {}, mail.accounts[0]?.id ?? ''));
const dragOver = ref(false);
const busy = computed(() => form.value.sending || form.value.savingDraft);
const blocked = computed(() => busy.value || form.value.reading > 0 || !mail.available);
const fileInput = ref<HTMLInputElement>();

function parseAddressInput(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function onPickFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  await addFiles(files);
}

async function onDrop(event: DragEvent) {
  dragOver.value = false;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length) await addFiles(files);
}

async function addFiles(files: File[]) {
  if (busy.value || !mail.composerOpen) return;
  const draft = form.value;
  const current = mail.composeSeed;
  draft.reading++;
  try {
    for (const file of files) {
      if (file.size > 25 * 1024 * 1024) {
        draft.error = t('单个附件不能超过 25 MiB：{0}', [file.name]);
        continue;
      }
      const buffer = await file.arrayBuffer();
      if (current !== mail.composeSeed) return;
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
      draft.attachments.push({
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        bytesBase64: btoa(binary),
      });
    }
  } catch (err) {
    if (current === mail.composeSeed) draft.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (current === mail.composeSeed) draft.reading--;
  }
}

function close() {
  if (busy.value) return;
  mail.closeComposer();
}

function onKeydown(event: KeyboardEvent) {
  if (!mail.composerOpen) return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    close();
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !form.value.sending) {
    event.preventDefault();
    void send();
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown, true));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
});

// Land the caret where the user would type first: recipients, else the body.
const toInput = ref<HTMLInputElement>();
const bodyInput = ref<HTMLTextAreaElement>();
watch(
  () => mail.composerOpen,
  async (open) => {
    if (!open) return;
    await nextTick();
    if (!form.value.toText) toInput.value?.focus();
    else {
      bodyInput.value?.focus();
      bodyInput.value?.setSelectionRange(0, 0);
    }
  },
  { immediate: true },
);

function formatAttachmentSize(base64: string): string {
  const bytes = Math.floor((base64.length * 3) / 4);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function removeAttachment(index: number) {
  form.value.attachments.splice(index, 1);
}

async function saveLocalDraft() {
  if (blocked.value || !form.value.accountId || !mail.composerOpen) return;
  const draft = form.value;
  const current = mail.composeSeed;
  draft.savingDraft = true;
  draft.error = '';
  try {
    const saved = await mail.saveDraft({
      id: draft.draftId,
      accountId: draft.accountId,
      to: parseAddressInput(draft.toText),
      cc: parseAddressInput(draft.ccText),
      bcc: parseAddressInput(draft.bccText),
      subject: draft.subject,
      markdownBody: draft.markdownBody,
      inReplyTo: mail.composeSeed?.inReplyTo ?? null,
      references: mail.composeSeed?.references ?? [],
      updatedAt: 0,
    });
    if (current !== mail.composeSeed || !mail.available) return;
    if (!saved) {
      draft.error = t('未能确认草稿已保存，请保留当前内容。');
      return;
    }
    if (draft.attachments.length) {
      draft.draftId = saved.id;
      draft.error = t('已保存草稿文本，附件仅保留在当前窗口中。');
      return;
    }
    mail.closeComposer();
  } catch (err) {
    if (current === mail.composeSeed) draft.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (current === mail.composeSeed) draft.savingDraft = false;
  }
}

async function send() {
  if (blocked.value || !mail.composerOpen) return;
  const draft = form.value;
  const current = mail.composeSeed;
  if (!draft.accountId) {
    draft.error = t('请先选择发件邮箱');
    return;
  }
  const to = parseAddressInput(draft.toText);
  const cc = parseAddressInput(draft.ccText);
  const bcc = parseAddressInput(draft.bccText);
  if (!to.length && !cc.length && !bcc.length) {
    draft.error = t('请至少填写一位收件人');
    return;
  }
  draft.sending = true;
  draft.error = '';
  try {
    await mail.sendMail(
      {
        accountId: draft.accountId,
        to,
        cc,
        bcc,
        subject: draft.subject.trim() || t('（无主题）'),
        textBody: draft.markdownBody,
        htmlBody: markdownToEmailHtml(draft.markdownBody),
        inReplyTo: mail.composeSeed?.inReplyTo ?? undefined,
        references: mail.composeSeed?.references,
        attachments: draft.attachments,
      },
      { draftId: draft.draftId || undefined },
    );
    if (current === mail.composeSeed && mail.available) mail.closeComposer();
  } catch (err) {
    if (current === mail.composeSeed) draft.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (current === mail.composeSeed) draft.sending = false;
  }
}
</script>

<template>
  <Transition name="mail-modal">
    <div
      v-if="mail.composerOpen"
      class="mail-modal-backdrop"
      @mousedown.self="close"
    >
      <section
        class="mail-modal mail-composer-modal"
        :class="{ 'drag-over': dragOver }"
        role="dialog"
        aria-modal="true"
        :aria-label="t('撰写邮件')"
        @dragover.prevent="dragOver = true"
        @dragleave.self="dragOver = false"
        @drop.prevent="onDrop"
      >
        <header class="mail-modal-header compact">
          <h2>{{ form.subject.trim() || t('撰写邮件') }}</h2>
          <button
            type="button"
            class="icon-button"
            :disabled="busy"
            :aria-label="t('关闭')"
            :data-tooltip="t('关闭')"
            @click="close"
          >
            <X :size="16" />
          </button>
        </header>

        <div class="mail-composer-fields">
          <label v-if="mail.accounts.length > 1" class="mail-composer-row">
            <span>{{ t('发件人') }}</span>
            <select :disabled="busy" v-model="form.accountId">
              <option v-for="acc in mail.accounts" :key="acc.id" :value="acc.id">
                {{ acc.label }} &lt;{{ acc.email }}&gt;
              </option>
            </select>
          </label>

          <label class="mail-composer-row">
            <span>{{ t('收件人') }}</span>
            <input
              ref="toInput"
              :readonly="busy"
              v-model="form.toText"
              type="text"
              :placeholder="t('多个地址用逗号分隔，例如 alice@example.com')"
            />
            <button
              v-if="!form.showCcBcc"
              type="button"
              class="mail-link-btn"
              @click="form.showCcBcc = true"
            >
              {{ t('抄送/密送') }}
            </button>
          </label>

          <template v-if="form.showCcBcc">
            <label class="mail-composer-row">
              <span>{{ t('抄送') }}</span>
              <input :readonly="busy" v-model="form.ccText" type="text" placeholder="cc@example.com" />
            </label>
            <label class="mail-composer-row">
              <span>{{ t('密送') }}</span>
              <input :readonly="busy" v-model="form.bccText" type="text" placeholder="bcc@example.com" />
            </label>
          </template>

          <label class="mail-composer-row">
            <span>{{ t('主题') }}</span>
            <input :readonly="busy" v-model="form.subject" type="text" class="mail-composer-subject" :placeholder="t('输入邮件主题')" />
          </label>
        </div>

        <textarea
          ref="bodyInput"
          :readonly="busy"
          v-model="form.markdownBody"
          class="mail-composer-editor"
          :placeholder="t('支持 Markdown 语法，发送时将自动生成纯文本与干净的 HTML 双版本正文…')"
        />

        <TransitionGroup
          v-if="form.attachments.length"
          tag="div"
          name="mail-chip"
          class="mail-composer-attachments"
        >
          <span v-for="(att, idx) in form.attachments" :key="`${att.filename}-${idx}`" class="mail-att-chip">
            <Paperclip :size="13" />
            <span class="mail-att-name">{{ att.filename }}</span>
            <small>{{ formatAttachmentSize(att.bytesBase64) }}</small>
            <button type="button" :aria-label="t('移除')" :disabled="busy" @click="removeAttachment(idx)">
              <X :size="12" />
            </button>
          </span>
        </TransitionGroup>

        <Transition name="mail-notice">
          <p v-if="!mail.available" class="mail-alert error mail-composer-error" role="alert">
            {{ t('邮箱连接已失效，无法保存或发送。请先复制内容再关闭窗口。若刚才正在发送，请先核对已发送邮件。') }}
          </p>
          <p v-else-if="form.error" class="mail-alert error mail-composer-error" role="alert">
            <AlertTriangle :size="14" /> <span>{{ form.error }}</span>
          </p>
        </Transition>

        <footer class="mail-composer-footer">
          <input ref="fileInput" type="file" multiple hidden @change="onPickFiles" />
          <button
            type="button"
            class="icon-button"
            :disabled="busy"
            :aria-label="t('添加附件')"
            :data-tooltip="t('添加附件')"
            @click="fileInput?.click()"
          >
            <Paperclip :size="16" />
          </button>
          <span class="mail-composer-hint">Ctrl + Enter</span>
          <button
            type="button"
            class="mail-btn-ghost"
            :disabled="blocked"
            @click="saveLocalDraft"
          >
            {{ t('存为本机草稿') }}
          </button>
          <button
            type="button"
            class="mail-btn-primary"
            :disabled="blocked"
            @click="send"
          >
            <span v-if="form.sending" class="mail-btn-spinner" aria-hidden="true" />
            <Send v-else :size="14" />
            {{ form.sending ? t('正在发送…') : t('发送邮件') }}
          </button>
        </footer>
      </section>
    </div>
  </Transition>
</template>
