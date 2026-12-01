export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface FileDiagnostic {
  line: number;
  column: number;
  severity: DiagnosticSeverity;
  code: string;
  source: string;
  message: string;
}

/**
 * Lightweight VS Code markdownlint-style syntax & structure checker.
 * Pure TypeScript, zero external dependencies, runs in <1ms on both desktop and web.
 */
export function lintMarkdown(content: string, maxDiagnostics = 25): FileDiagnostic[] {
  const diagnostics: FileDiagnostic[] = [];
  const push = (diag: FileDiagnostic) => {
    if (diagnostics.length < maxDiagnostics) diagnostics.push(diag);
  };

  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  let startIdx = 0;
  // Check YAML frontmatter closure if document starts with `---`
  if (lines[0]?.trim() === '---') {
    let closedAt = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]!.trim() === '---') {
        closedAt = i;
        break;
      }
    }
    if (closedAt < 0) {
      push({
        line: 1,
        column: 1,
        severity: 'error',
        code: 'MD-FRONTMATTER',
        source: 'markdownlint',
        message: 'YAML frontmatter 起始分隔符 `---` 未闭合',
      });
    } else {
      startIdx = closedAt + 1;
    }
  }

  let inFence = false;
  let fenceMarker = '';
  let fenceStartLine = 0;
  let prevHeadingLevel = 0;
  let consecutiveBlanks = 0;
  const seenHeadings = new Set<string>();

  for (let i = startIdx; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i]!;
    const trimmed = line.trim();

    // Fenced code blocks (``` or ~~~)
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const info = fenceMatch[2]!.trim();
      if (!inFence) {
        inFence = true;
        fenceMarker = marker[0]!;
        fenceStartLine = lineNo;
        if (!info) {
          push({
            line: lineNo,
            column: 1,
            severity: 'info',
            code: 'MD040',
            source: 'markdownlint',
            message: '围栏代码块建议声明语言标识（如 ```ts、```json）',
          });
        }
      } else if (marker[0] === fenceMarker && !info) {
        inFence = false;
        fenceMarker = '';
      }
      consecutiveBlanks = 0;
      continue;
    }

    if (inFence) continue;

    // MD012: Multiple consecutive blank lines
    if (!trimmed) {
      consecutiveBlanks++;
      if (consecutiveBlanks === 2) {
        push({
          line: lineNo,
          column: 1,
          severity: 'warning',
          code: 'MD012',
          source: 'markdownlint',
          message: '存在连续多个空行，建议仅保留单个空行',
        });
      }
      continue;
    }
    consecutiveBlanks = 0;

    // MD010: Hard tabs
    const tabIdx = line.indexOf('\t');
    if (tabIdx >= 0) {
      push({
        line: lineNo,
        column: tabIdx + 1,
        severity: 'warning',
        code: 'MD010',
        source: 'markdownlint',
        message: '包含硬制表符 (Tab)，建议改用空格缩进',
      });
    }

    // ATX Headings (# Heading)
    const headingMatch = line.match(/^(#{1,6})(\s+)(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const titleText = headingMatch[3]!.replace(/\s+#+\s*$/, '').trim();
      if (prevHeadingLevel > 0 && level > prevHeadingLevel + 1) {
        push({
          line: lineNo,
          column: 1,
          severity: 'warning',
          code: 'MD001',
          source: 'markdownlint',
          message: `标题层级跳跃：从 H${prevHeadingLevel} 直接跳至 H${level}`,
        });
      }
      prevHeadingLevel = level;
      const headingKey = `${level}:${titleText.toLowerCase()}`;
      if (seenHeadings.has(headingKey)) {
        push({
          line: lineNo,
          column: 1,
          severity: 'warning',
          code: 'MD024',
          source: 'markdownlint',
          message: `存在重复的同级标题：「${titleText}」`,
        });
      } else {
        seenHeadings.add(headingKey);
      }
    } else if (/^#{1,6}[^#\s]/.test(line)) {
      push({
        line: lineNo,
        column: 1,
        severity: 'error',
        code: 'MD018',
        source: 'markdownlint',
        message: 'ATX 标题 `#` 后缺少空格',
      });
    }

    // MD042: Empty link destination `[text]()` or `[text](#)`
    const emptyLinkRe = /\[([^\]]+)\]\(\s*(#?)\s*\)/g;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = emptyLinkRe.exec(line)) !== null) {
      push({
        line: lineNo,
        column: linkMatch.index + 1,
        severity: 'error',
        code: 'MD042',
        source: 'markdownlint',
        message: `Markdown 链接「${linkMatch[1]}」的目标地址为空`,
      });
    }
  }

  if (inFence) {
    push({
      line: fenceStartLine,
      column: 1,
      severity: 'error',
      code: 'MD-FENCE',
      source: 'markdownlint',
      message: `第 ${fenceStartLine} 行开启的围栏代码块未闭合`,
    });
  }

  return diagnostics;
}
