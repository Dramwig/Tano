import { describe, expect, it } from 'vitest';
import { assistantCopy } from '@tano.page/protocol/assistant-language';
import { composerContextKind, mergeWelcomeStarters, welcomeHeading, welcomeStarters } from './welcome-starters';

const base = { hasSelection: false, fileCount: 0, attachmentCount: 0, hasActiveDocument: false };

describe('composerContextKind', () => {
  it('prefers a quoted selection over every other reference', () => {
    expect(composerContextKind({ ...base, hasSelection: true, fileCount: 3, attachmentCount: 1 })).toBe('selection');
  });
  it('distinguishes one note, several notes, attachments and an empty workspace', () => {
    expect(composerContextKind({ ...base, fileCount: 1 })).toBe('document');
    expect(composerContextKind({ ...base, hasActiveDocument: true })).toBe('document');
    expect(composerContextKind({ ...base, fileCount: 1, activeFileKind: 'code' })).toBe('code');
    expect(composerContextKind({ ...base, fileCount: 1, activeFileKind: 'table' })).toBe('table');
    expect(composerContextKind({ ...base, activeFileKind: 'image' })).toBe('image');
    expect(composerContextKind({ ...base, activeFileKind: 'pdf' })).toBe('pdf');
    expect(composerContextKind({ ...base, activeFileKind: 'file' })).toBe('attachments');
    expect(composerContextKind({ ...base, fileCount: 2 })).toBe('documents');
    expect(composerContextKind({ ...base, attachmentCount: 2 })).toBe('attachments');
    expect(composerContextKind({ ...base, attachmentCount: 1, attachmentKinds: ['image'] })).toBe('image');
    expect(composerContextKind({ ...base, attachmentCount: 1, attachmentKinds: ['pdf'] })).toBe('pdf');
    expect(composerContextKind({ ...base, attachmentCount: 2, attachmentKinds: ['image', 'pdf'] })).toBe('attachments');
    expect(composerContextKind({ ...base, attachmentCount: 1, fileCount: 1 })).toBe('document');
    expect(composerContextKind(base)).toBe('workspace');
  });
});

describe('welcomeStarters', () => {
  const copy = assistantCopy('zh-CN').starters;
  const t = (message: string) => message;

  it('localizes note prompts through the UI translator for a single document', () => {
    const starters = welcomeStarters('document', copy, t);
    expect(starters.map(item => item.prompt)).toEqual([
      '请总结这篇笔记，提炼核心观点与重点。',
      '请直接润色这篇笔记，保留原意与原文语言，让表达更清晰自然。',
      '请结合这篇笔记的内容与对话上下文，将其翻译为合适的目标语言，并保留原有的 Markdown 格式。',
      '请从这篇笔记中提取待办事项，列出行动、负责人和截止时间；未明确的信息请标为待确认。',
    ]);
    expect(starters.every(item => item.attachActiveDocument)).toBe(true);
  });

  it('offers distinct, non-empty actions for every state', () => {
    for (const kind of ['selection', 'document', 'code', 'table', 'image', 'pdf', 'documents', 'attachments', 'workspace'] as const) {
      const starters = welcomeStarters(kind, copy, t);
      expect(starters).toHaveLength(4);
      expect(new Set(starters.map(item => item.id)).size).toBe(starters.length);
      expect(starters.every(item => item.label && item.prompt.trim())).toBe(true);
      expect(welcomeHeading(kind, t)).toBeTruthy();
    }
    expect(welcomeStarters('selection', copy, t).some(item => item.attachActiveDocument)).toBe(false);
  });
});

describe('mergeWelcomeStarters', () => {
  it('never shows more than four starters', () => {
    expect(mergeWelcomeStarters('document', [1, 2, 3, 4], ['a', 'b'])).toEqual([1, 2, 3, 4]);
    expect(mergeWelcomeStarters('workspace', [1, 2, 3, 4], ['a', 'b'])).toEqual(['a', 'b', 1, 2]);
  });
});
