// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { enmlToMarkdown, md5Bytes, parseEnexXml } from './model';

describe('import-source-evernote model', () => {
  it('computes RFC 1321 MD5 hashes and converts ENEX notes with media and todos', () => {
    expect(md5Bytes(new TextEncoder().encode('hello'))).toBe('5d41402abc4b2a76b9719d911017c592');
    const payload = btoa('hello');
    const xml = `<en-export><note><title>Daily Note</title><content><![CDATA[<en-note><div><en-todo checked="true"/>Done</div><en-media type="image/png" hash="5d41402abc4b2a76b9719d911017c592"/></en-note>]]></content><resource><data encoding="base64">${payload}</data><mime>image/png</mime></resource></note></en-export>`;
    const notes = parseEnexXml(xml);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.resources[0]!.md5Hex).toBe('5d41402abc4b2a76b9719d911017c592');
    const md = enmlToMarkdown(notes[0]!.enml, new Map([['5d41402abc4b2a76b9719d911017c592', '附件/1-1.png']]));
    expect(md).toContain('[x] Done');
    expect(md).toContain('![image/png](附件/1-1.png)');
  });
});
