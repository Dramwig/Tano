// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { convertSiyuanJsonToMarkdown, resolveSiyuanOutputPath } from './model';

describe('import-source-siyuan model', () => {
  it('converts SiYuan .sy JSON AST blocks, inline marks, tasks, code, math, tables, and images to Markdown', () => {
    const syDoc = {
      ID: '20261211000001-doc0001',
      Spec: '2',
      Type: 'NodeDocument',
      Properties: {
        id: '20261211000001-doc0001',
        title: '研究周报',
      },
      Children: [
        {
          Type: 'NodeHeading',
          HeadingLevel: 2,
          Children: [{ Type: 'NodeText', Data: '本周进展' }],
        },
        {
          Type: 'NodeParagraph',
          Children: [
            { Type: 'NodeText', Data: '完成了 ' },
            { Type: 'NodeTextMark', TextMarkType: 'strong', TextMarkTextContent: '导入管线' },
            { Type: 'NodeText', Data: ' 与 ' },
            { Type: 'NodeTextMark', TextMarkType: 'code', TextMarkTextContent: 'import.source' },
            { Type: 'NodeText', Data: '，详见 ' },
            {
              Type: 'NodeTextMark',
              TextMarkType: 'a',
              TextMarkAHref: 'https://tano.page',
              TextMarkTextContent: 'Tano 官网',
            },
            { Type: 'NodeText', Data: ' 和 ' },
            { Type: 'NodeTextMark', TextMarkType: 'inline-math', TextMarkInlineMathContent: 'E=mc^2' },
          ],
        },
        {
          Type: 'NodeList',
          ListData: { Typ: 3 },
          Children: [
            {
              Type: 'NodeListItem',
              Children: [
                { Type: 'NodeTaskListItemMarker', TaskListItemChecked: true },
                { Type: 'NodeParagraph', Children: [{ Type: 'NodeText', Data: '拆分来源模块' }] },
              ],
            },
            {
              Type: 'NodeListItem',
              Children: [
                { Type: 'NodeTaskListItemMarker', TaskListItemChecked: false },
                { Type: 'NodeParagraph', Children: [{ Type: 'NodeText', Data: '补充文档' }] },
              ],
            },
          ],
        },
        {
          Type: 'NodeCodeBlock',
          Children: [
            { Type: 'NodeCodeBlockFenceInfoMarker', Data: 'ts' },
            { Type: 'NodeCodeBlockCode', Data: 'const ok = true;\n' },
          ],
        },
        {
          Type: 'NodeMathBlock',
          Children: [{ Type: 'NodeMathBlockContent', Data: 'a^2 + b^2 = c^2' }],
        },
        {
          Type: 'NodeBlockquote',
          Children: [
            { Type: 'NodeParagraph', Children: [{ Type: 'NodeText', Data: '引用一段话' }] },
          ],
        },
        {
          Type: 'NodeTable',
          Children: [
            {
              Type: 'NodeTableHead',
              Children: [
                {
                  Type: 'NodeTableRow',
                  Children: [
                    { Type: 'NodeTableCell', Children: [{ Type: 'NodeText', Data: '模块' }] },
                    { Type: 'NodeTableCell', Children: [{ Type: 'NodeText', Data: '状态' }] },
                  ],
                },
              ],
            },
            {
              Type: 'NodeTableRow',
              Children: [
                { Type: 'NodeTableCell', Children: [{ Type: 'NodeText', Data: '思源导入' }] },
                { Type: 'NodeTableCell', Children: [{ Type: 'NodeText', Data: '已完成' }] },
              ],
            },
          ],
        },
        {
          Type: 'NodeParagraph',
          Children: [
            {
              Type: 'NodeImage',
              Children: [
                { Type: 'NodeLinkText', Data: '架构图' },
                { Type: 'NodeLinkDest', Data: 'assets/diagram.png' },
              ],
            },
          ],
        },
      ],
    };

    const { title, markdown } = convertSiyuanJsonToMarkdown(JSON.stringify(syDoc));
    expect(title).toBe('研究周报');
    expect(markdown).toContain('# 研究周报');
    expect(markdown).toContain('## 本周进展');
    expect(markdown).toContain('**导入管线**');
    expect(markdown).toContain('`import.source`');
    expect(markdown).toContain('[Tano 官网](https://tano.page)');
    expect(markdown).toContain('$E=mc^2$');
    expect(markdown).toContain('- [x] 拆分来源模块');
    expect(markdown).toContain('- [ ] 补充文档');
    expect(markdown).toContain('```ts\nconst ok = true;\n```');
    expect(markdown).toContain('$$\na^2 + b^2 = c^2\n$$');
    expect(markdown).toContain('> 引用一段话');
    expect(markdown).toContain('| 模块 | 状态 |');
    expect(markdown).toContain('![架构图](assets/diagram.png)');
  });

  it('maps nested SiYuan block-ID directories to readable document titles', () => {
    const map = new Map([['20261211-parent', '项目总览']]);
    expect(resolveSiyuanOutputPath('20261211-parent/20261211-child.sy', '阶段计划', map)).toBe(
      '项目总览/阶段计划.md',
    );
  });

  it('rejects non-NodeDocument JSON payloads', () => {
    expect(() => convertSiyuanJsonToMarkdown('{"Type":"Other"}')).toThrow('NodeDocument');
  });
});
