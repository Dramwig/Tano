import { describe, expect, it } from 'vitest';
import { assistantCopy, assistantTaskPrompts } from '@tano/protocol/assistant-language';
import { composerContextKind, mergeWelcomeStarters, welcomeHeading, welcomeStarters } from './welcome-starters';

const base = { hasSelection: false, fileCount: 0, attachmentCount: 0, hasActiveDocument: false };

describe('composerContextKind', () => {
  it('prefers a quoted selection over every other reference', () => {
    expect(composerContextKind({ ...base, hasSelection: true, fileCount: 3, attachmentCount: 1 })).toBe('selection');
  });
  it('distinguishes one note, several notes, attachments and an empty workspace', () => {
    expect(composerContextKind({ ...base, fileCount: 1 })).toBe('document');
    expect(composerContextKind({ ...base, hasActiveDocument: true })).toBe('document');
    expect(composerContextKind({ ...base, fileCount: 2 })).toBe('documents');
    expect(composerContextKind({ ...base, attachmentCount: 2 })).toBe('attachments');
    expect(composerContextKind({ ...base, attachmentCount: 1, fileCount: 1 })).toBe('document');
    expect(composerContextKind(base)).toBe('workspace');
  });
});

describe('welcomeStarters', () => {
  const copy = assistantCopy('zh-CN').starters;
  const t = (message: string) => message;

  it('keeps the shared note prompts for a single document', () => {
    const starters = welcomeStarters('document', copy, assistantTaskPrompts.starters, t);
    expect(starters.map(item => item.prompt)).toEqual([
      assistantTaskPrompts.starters.summary,
      assistantTaskPrompts.starters.polish,
      assistantTaskPrompts.starters.translate,
      assistantTaskPrompts.starters.tasks,
    ]);
    expect(starters.every(item => item.attachActiveDocument)).toBe(true);
  });

  it('offers distinct, non-empty actions for every state', () => {
    for (const kind of ['selection', 'document', 'documents', 'attachments', 'workspace'] as const) {
      const starters = welcomeStarters(kind, copy, assistantTaskPrompts.starters, t);
      expect(starters).toHaveLength(4);
      expect(new Set(starters.map(item => item.id)).size).toBe(starters.length);
      expect(starters.every(item => item.label && item.prompt.trim())).toBe(true);
      expect(welcomeHeading(kind, t)).toBeTruthy();
    }
    expect(welcomeStarters('selection', copy, assistantTaskPrompts.starters, t).some(item => item.attachActiveDocument)).toBe(false);
  });
});

describe('mergeWelcomeStarters', () => {
  it('never shows more than four starters', () => {
    expect(mergeWelcomeStarters('document', [1, 2, 3, 4], ['a', 'b'])).toEqual([1, 2, 3, 4]);
    expect(mergeWelcomeStarters('workspace', [1, 2, 3, 4], ['a', 'b'])).toEqual(['a', 'b', 1, 2]);
  });
});
