import { wrapUntrustedContent } from '@ai-dlc/ai-core';

export interface AdfMark {
  readonly type: string;
  readonly attrs?: Record<string, unknown>;
}

export interface AdfNode {
  readonly type: string;
  readonly text?: string;
  readonly attrs?: Record<string, unknown>;
  readonly marks?: ReadonlyArray<AdfMark>;
  readonly content?: ReadonlyArray<AdfNode>;
}

function applyMarks(text: string, marks?: ReadonlyArray<AdfMark>): string {
  if (!marks || marks.length === 0) {
    return text;
  }
  let output = text;
  for (const mark of marks) {
    switch (mark.type) {
      case 'code':
        output = `\`${output}\``;
        break;
      case 'strong':
        output = `**${output}**`;
        break;
      case 'em':
        output = `*${output}*`;
        break;
      case 'strike':
        output = `~~${output}~~`;
        break;
      case 'link': {
        const href =
          typeof mark.attrs?.['href'] === 'string' ? mark.attrs['href'] : '';
        output = href ? `[${output}](${href})` : output;
        break;
      }
      default:
        break;
    }
  }
  return output;
}

function renderInlineNodes(nodes?: ReadonlyArray<AdfNode>): string {
  if (!nodes || nodes.length === 0) {
    return '';
  }
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return applyMarks(node.text ?? '', node.marks);
        case 'hardBreak':
          return '\n';
        case 'mention': {
          const mentionText =
            typeof node.attrs?.['text'] === 'string'
              ? node.attrs['text']
              : '@user';
          return mentionText.startsWith('@') ? mentionText : `@${mentionText}`;
        }
        case 'emoji': {
          const shortName =
            typeof node.attrs?.['shortName'] === 'string'
              ? node.attrs['shortName']
              : '';
          return shortName;
        }
        case 'inlineCard': {
          const url =
            typeof node.attrs?.['url'] === 'string' ? node.attrs['url'] : '';
          return url;
        }
        default:
          return renderInlineNodes(node.content);
      }
    })
    .join('');
}

function renderTable(node: AdfNode): string {
  const rows = node.content ?? [];
  if (rows.length === 0) {
    return '';
  }
  const renderedRows: string[][] = [];
  for (const row of rows) {
    if (row.type !== 'tableRow') continue;
    const cells = (row.content ?? []).map((cell) =>
      renderBlockNodes(cell.content ?? [])
        .replace(/\n+/g, ' ')
        .replace(/\|/g, '\\|')
        .trim()
    );
    if (cells.length > 0) {
      renderedRows.push(cells);
    }
  }
  if (renderedRows.length === 0) {
    return '';
  }
  const header = renderedRows[0] ?? [];
  const colCount = header.length;
  const separator = Array.from({ length: colCount }, () => '---');
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
    ...renderedRows.slice(1).map((r) => {
      const padded = Array.from({ length: colCount }, (_, i) => r[i] ?? '');
      return `| ${padded.join(' | ')} |`;
    })
  ];
  return lines.join('\n');
}

function renderList(
  node: AdfNode,
  ordered: boolean,
  depth = 0
): string {
  const indent = '  '.repeat(depth);
  const items = node.content ?? [];
  const lines: string[] = [];
  let index = 1;

  for (const item of items) {
    const prefix = ordered ? `${index}. ` : '- ';
    index += 1;

    const childBlocks = item.content ?? [];
    const itemLines: string[] = [];
    for (const child of childBlocks) {
      if (child.type === 'bulletList') {
        itemLines.push(renderList(child, false, depth + 1));
      } else if (child.type === 'orderedList') {
        itemLines.push(renderList(child, true, depth + 1));
      } else {
        const text = renderNode(child, depth);
        if (text) {
          itemLines.push(text);
        }
      }
    }

    const firstLine = itemLines[0] ?? '';
    lines.push(`${indent}${prefix}${firstLine}`);
    for (const extra of itemLines.slice(1)) {
      lines.push(
        extra.startsWith('  ') ? extra : `${indent}  ${extra}`
      );
    }
  }
  return lines.join('\n');
}

function renderTaskList(node: AdfNode): string {
  const items = node.content ?? [];
  return items
    .filter((item) => item.type === 'taskItem')
    .map((item) => {
      const state = item.attrs?.['state'] === 'DONE' ? 'x' : ' ';
      const text = renderInlineNodes(item.content).trim();
      return `- [${state}] ${text}`;
    })
    .join('\n');
}

function renderNode(node: AdfNode, depth = 0): string {
  switch (node.type) {
    case 'doc':
      return renderBlockNodes(node.content ?? []);
    case 'paragraph':
      return renderInlineNodes(node.content).trim();
    case 'heading': {
      const rawLevel =
        typeof node.attrs?.['level'] === 'number' ? node.attrs['level'] : 2;
      const level = Math.min(6, Math.max(1, rawLevel));
      return `${'#'.repeat(level)} ${renderInlineNodes(node.content).trim()}`;
    }
    case 'bulletList':
      return renderList(node, false, depth);
    case 'orderedList':
      return renderList(node, true, depth);
    case 'taskList':
      return renderTaskList(node);
    case 'codeBlock': {
      const lang =
        typeof node.attrs?.['language'] === 'string'
          ? node.attrs['language']
          : '';
      const codeText = (node.content ?? [])
        .map((c) => c.text ?? '')
        .join('');
      return `\`\`\`${lang}\n${codeText}\n\`\`\``;
    }
    case 'blockquote': {
      const inner = renderBlockNodes(node.content ?? []);
      return inner
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    }
    case 'panel': {
      const panelType =
        typeof node.attrs?.['panelType'] === 'string'
          ? node.attrs['panelType'].toUpperCase()
          : 'NOTE';
      const inner = renderBlockNodes(node.content ?? []);
      return inner
        .split('\n')
        .map((line, i) => (i === 0 ? `> **[${panelType}]** ${line}` : `> ${line}`))
        .join('\n');
    }
    case 'table':
      return renderTable(node);
    case 'rule':
      return '---';
    default:
      return renderInlineNodes(node.content);
  }
}

function renderBlockNodes(nodes: ReadonlyArray<AdfNode>): string {
  return nodes
    .map((n) => renderNode(n))
    .filter((block) => block.trim().length > 0)
    .join('\n\n');
}

/**
 * Deterministically converts Jira Atlassian Document Format (ADF) or plain text
 * into normalized GitHub-Flavored Markdown.
 */
export function parseAdfToMarkdown(adfOrText: unknown): string {
  if (typeof adfOrText === 'string') {
    return adfOrText.trim();
  }
  if (!adfOrText || typeof adfOrText !== 'object') {
    return '';
  }
  const node = adfOrText as AdfNode;
  if (typeof node.type !== 'string') {
    return '';
  }
  return renderNode(node).trim();
}

export interface ExtractedJiraSections {
  readonly acceptanceCriteria: ReadonlyArray<string>;
  readonly testCases: ReadonlyArray<string>;
  readonly uatPoints: ReadonlyArray<string>;
}

function extractItemsFromText(rawText: string): string[] {
  return rawText
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^[-*]\s+\[[ xX]\]\s+/, '')
        .replace(/^[-*]\s+/, '')
        .replace(/^\d+\.\s+/, '')
        .trim()
    )
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

function extractSectionByHeading(
  markdown: string,
  headingRegex: RegExp
): string[] {
  const lines = markdown.split('\n');
  let capturing = false;
  let capturedLevel = 0;
  const capturedLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 2;
      const title = headingMatch[2] ?? '';
      if (capturing && level <= capturedLevel) {
        break;
      }
      if (!capturing && headingRegex.test(title)) {
        capturing = true;
        capturedLevel = level;
        continue;
      }
    }
    if (capturing) {
      capturedLines.push(line);
    }
  }

  return extractItemsFromText(capturedLines.join('\n'));
}

/**
 * Extracts Acceptance Criteria, Test Cases, and UAT Points from dedicated Jira custom fields
 * (when provided) with deterministic fallback to Markdown headings inside the description.
 */
export function extractJiraTicketSections(params: {
  readonly normalizedMarkdown: string;
  readonly customAcceptanceCriteria?: unknown;
  readonly customTestCases?: unknown;
  readonly customUatPoints?: unknown;
}): ExtractedJiraSections {
  const customAc = params.customAcceptanceCriteria
    ? extractItemsFromText(parseAdfToMarkdown(params.customAcceptanceCriteria))
    : [];
  const customTests = params.customTestCases
    ? extractItemsFromText(parseAdfToMarkdown(params.customTestCases))
    : [];
  const customUat = params.customUatPoints
    ? extractItemsFromText(parseAdfToMarkdown(params.customUatPoints))
    : [];

  return {
    acceptanceCriteria:
      customAc.length > 0
        ? customAc
        : extractSectionByHeading(
            params.normalizedMarkdown,
            /^acceptance\s+criteria\b/i
          ),
    testCases:
      customTests.length > 0
        ? customTests
        : extractSectionByHeading(
            params.normalizedMarkdown,
            /^test\s+cases?\b/i
          ),
    uatPoints:
      customUat.length > 0
        ? customUat
        : extractSectionByHeading(
            params.normalizedMarkdown,
            /^(?:uat|user\s+acceptance\s+testing)\b/i
          )
  };
}

/**
 * Wraps normalized Jira ticket text in a nonced <untrusted_content> security fence
 * before passing to any LLM agent prompt.
 */
export function fenceJiraContentForAgent(
  jiraKey: string,
  title: string,
  normalizedMarkdown: string,
  comments: ReadonlyArray<{ author: string; body: string }>
): string {
  const payload = [
    `Jira Key: ${jiraKey}`,
    `Title: ${title}`,
    '',
    'Description:',
    normalizedMarkdown,
    ...(comments.length > 0
      ? [
          '',
          'Comments:',
          ...comments.map((c, idx) => `[Comment ${idx + 1} by ${c.author}]:\n${c.body}`)
        ]
      : [])
  ].join('\n');

  return wrapUntrustedContent(`jira_issue_${jiraKey}`, payload);
}
