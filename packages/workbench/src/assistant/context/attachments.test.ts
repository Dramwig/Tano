// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  describeAssistantAttachment,
  isWorkspaceAttachableFile,
  readAssistantAttachments,
} from './attachments';

describe('isWorkspaceAttachableFile', () => {
  it('accepts multimodal images, PDF, and Office documents only', () => {
    expect(isWorkspaceAttachableFile('assets/shot.png')).toBe(true);
    expect(isWorkspaceAttachableFile('photo.JPG')).toBe(true);
    expect(isWorkspaceAttachableFile('docs/report.pdf')).toBe(true);
    expect(isWorkspaceAttachableFile('docs/plan.docx')).toBe(true);
    expect(isWorkspaceAttachableFile('sheets/data.xlsx')).toBe(true);
    expect(isWorkspaceAttachableFile('slides/deck.pptx')).toBe(true);

    expect(isWorkspaceAttachableFile('notes.md')).toBe(false);
    expect(isWorkspaceAttachableFile('data.table.json')).toBe(false);
    expect(isWorkspaceAttachableFile('src/app.ts')).toBe(false);
    expect(isWorkspaceAttachableFile('config.json')).toBe(false);
    expect(isWorkspaceAttachableFile('media/demo.mp4')).toBe(false);
    expect(isWorkspaceAttachableFile('archive.zip')).toBe(false);
  });
});

describe('readAssistantAttachments', () => {
  it('records workspacePath as attachment info name and falls back to text extraction when tools are unavailable', async () => {
    const docxBytes = Uint8Array.from([0x50, 0x4b, 3, 4, 0]);
    const file = new File([docxBytes], 'plan.docx');
    const attachment = describeAssistantAttachment(file, 'workspace:ws:docs/plan.docx', 'docs/plan.docx')!;
    const fallbackText = vi.fn(async () => '提取的文档正文');

    // 工具开启时，不支持二进制的 API 连接将工作区 Office 交给 workspaceFiles 按需读取。
    const withTools = await readAssistantAttachments([attachment], () => false, new AbortController().signal, {
      allowWorkspacePathFallback: true,
      fallbackText,
    });
    expect(withTools.workspaceFiles).toEqual([
      {
        name: 'plan.docx',
        path: 'docs/plan.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 5,
      },
    ]);
    expect(withTools.info).toEqual([{ name: 'docs/plan.docx', kind: 'file' }]);
    expect(fallbackText).not.toHaveBeenCalled();

    // 无工具模式时，跳过 workspaceFiles，回退到文本提取。
    const withoutTools = await readAssistantAttachments([attachment], () => false, new AbortController().signal, {
      allowWorkspacePathFallback: false,
      fallbackText,
    });
    expect(withoutTools.workspaceFiles).toBeUndefined();
    expect(withoutTools.texts).toEqual([{ name: 'docs/plan.docx', content: '提取的文档正文' }]);
    expect(withoutTools.info).toEqual([{ name: 'docs/plan.docx', kind: 'text' }]);
    expect(fallbackText).toHaveBeenCalledTimes(1);
  });
});
