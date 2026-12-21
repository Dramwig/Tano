// SPDX-License-Identifier: Apache-2.0
import { reactive } from 'vue';
import type { MailComposeSeed } from '../types';

function createSession(seed: MailComposeSeed, fallback: string) {
  return reactive({
    draftId: seed.draftId ?? '',
    accountId: seed.accountId || fallback,
    toText: (seed.to ?? []).join(', '),
    ccText: (seed.cc ?? []).join(', '),
    bccText: (seed.bcc ?? []).join(', '),
    showCcBcc: Boolean(seed.cc?.length || seed.bcc?.length),
    subject: seed.subject ?? '',
    markdownBody: seed.markdownBody ?? '',
    attachments: [...(seed.attachments ?? [])],
    sending: false,
    savingDraft: false,
    error: '',
    reading: 0,
  });
}

// openComposer creates a distinct seed object for each editor. Keep edits and
// pending operations across view changes without adding them to Pinia state.
const sessions = new WeakMap<MailComposeSeed, ReturnType<typeof createSession>>();

export function composerSession(seed: MailComposeSeed, fallback: string) {
  let session = sessions.get(seed);
  if (!session) {
    session = createSession(seed, fallback);
    sessions.set(seed, session);
  }
  return session;
}
