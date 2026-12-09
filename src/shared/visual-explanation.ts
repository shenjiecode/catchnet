import { parse } from 'yaml';

export type VisualNode = { id: string; label: string; decision: boolean };
export type VisualEdge = { from: string; to: string; label: string; dashed: boolean };
export type VisualDiagram =
  | { kind: 'flow'; direction: 'LR' | 'TD'; nodes: VisualNode[]; edges: VisualEdge[] }
  | { kind: 'sequence'; actors: VisualNode[]; messages: VisualEdge[] };

export class VisualSyntaxError extends Error {
  constructor(message = '这里只支持简短流程图和时序图，请查看文字说明或图表原文。') {
    super(message);
    this.name = 'VisualSyntaxError';
  }
}

const ID = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
function identifier(value: string) {
  if (!ID.test(value) || ['constructor', 'prototype', '__proto__'].includes(value))
    throw new VisualSyntaxError('图表节点标识无效。');
  return value;
}
function hasForbiddenChars(value: string, allowNewlineAndTab: boolean) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x7f) return true;
    if (code <= 0x1f) {
      if (allowNewlineAndTab && (code === 0x09 || code === 0x0a)) continue;
      return true;
    }
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) return true;
  }
  return false;
}

function label(value: string, max = 96) {
  const text = value.trim();
  if (!text || text.length > max || hasForbiddenChars(text, false))
    throw new VisualSyntaxError('图表文字为空、过长或含有控制字符。');
  return text;
}

/** Parse data only. No Mermaid engine, HTML, directives, links or executable attributes. */
export function parseVisualDiagram(source: string): VisualDiagram {
  if (source.length > 8192 || hasForbiddenChars(source.replace(/\r\n/g, '\n'), true))
    throw new VisualSyntaxError('图表内容过大或含有控制字符。');
  const lines = source
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length > 48) throw new VisualSyntaxError('图表过长，请拆成几个重点。');
  const heading = lines.shift();
  const nodes = new Map<string, VisualNode>();
  const edges: VisualEdge[] = [];
  const sequence = heading === 'sequenceDiagram';
  if (!sequence && heading !== 'flowchart LR' && heading !== 'flowchart TD')
    throw new VisualSyntaxError();
  for (const line of lines) {
    if (sequence) {
      const actor = /^participant ([A-Za-z][A-Za-z0-9_]*) as (.+)$/.exec(line);
      if (actor) {
        const id = identifier(actor[1]);
        if (nodes.has(id)) throw new VisualSyntaxError('图表参与者不能重复。');
        nodes.set(id, { id, label: label(actor[2], 48), decision: false });
        continue;
      }
      const message = /^([A-Za-z][A-Za-z0-9_]*)(->>|-->>)([A-Za-z][A-Za-z0-9_]*): (.+)$/.exec(line);
      if (!message) throw new VisualSyntaxError();
      edges.push({
        from: identifier(message[1]),
        to: identifier(message[3]),
        label: label(message[4]),
        dashed: message[2] === '-->>',
      });
    } else {
      const node = /^([A-Za-z][A-Za-z0-9_]*)(\[|\{)"((?:[^"\\]|\\.)*)"(\]|\})$/.exec(line);
      if (node) {
        const id = identifier(node[1]);
        if (nodes.has(id) || (node[2] === '[' ? node[4] !== ']' : node[4] !== '}'))
          throw new VisualSyntaxError('流程节点定义无效或重复。');
        let text: string;
        try {
          text = JSON.parse(`"${node[3]}"`) as string;
        } catch {
          throw new VisualSyntaxError('流程节点文字格式无效。');
        }
        nodes.set(id, { id, label: label(text), decision: node[2] === '{' });
        continue;
      }
      const edge =
        /^([A-Za-z][A-Za-z0-9_]*) -->\s*(?:\|([^|]+)\|\s*)?([A-Za-z][A-Za-z0-9_]*)$/.exec(line);
      if (!edge) throw new VisualSyntaxError();
      edges.push({
        from: identifier(edge[1]),
        to: identifier(edge[3]),
        label: edge[2] ? label(edge[2], 48) : '',
        dashed: false,
      });
    }
  }
  if (!nodes.size || nodes.size > (sequence ? 5 : 12) || edges.length > (sequence ? 16 : 18))
    throw new VisualSyntaxError(
      sequence ? '时序图最多 5 个参与者、16 条消息。' : '流程图最多 12 个节点、18 条边。',
    );
  for (const edge of edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to))
      throw new VisualSyntaxError('请先定义图中的所有节点或参与者。');
  }
  if (sequence && !edges.length) throw new VisualSyntaxError('时序图缺少消息。');
  return sequence
    ? { kind: 'sequence', actors: [...nodes.values()], messages: edges }
    : {
        kind: 'flow',
        direction: heading === 'flowchart LR' ? 'LR' : 'TD',
        nodes: [...nodes.values()],
        edges,
      };
}

/** Only call for a report: the original content remains available separately. */
export function reportNarrative(content: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return content;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  return end < 0
    ? content
    : lines
        .slice(end + 1)
        .join('\n')
        .trimStart();
}

/** Read display facts from the exact report being displayed, never another cache snapshot. */
export function reportResultData(
  content: string,
): { result: string; rows: Array<{ result: string }> } | null {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end < 0) return null;
  const header = lines.slice(1, end).join('\n');
  if (header.length > 65536) return null;
  try {
    const data: unknown = parse(header, { maxAliasCount: 20 });
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const fields = data as Record<string, unknown>;
    if (
      typeof fields.result !== 'string' ||
      !['passed', 'failed', 'blocked'].includes(fields.result) ||
      !Array.isArray(fields.scenario_results) ||
      fields.scenario_results.length > 10000
    )
      return null;
    if (
      fields.scenario_results.some(
        (row) =>
          !row ||
          typeof row !== 'object' ||
          typeof row.id !== 'string' ||
          !['passed', 'failed', 'blocked'].includes(row.result),
      )
    )
      return null;
    return {
      result: fields.result,
      rows: fields.scenario_results.map((row) => ({ result: row.result as string })),
    };
  } catch {
    return null;
  }
}

export function resultDistribution(rows: readonly { result: string }[] | undefined) {
  if (!rows || rows.some((row) => !['passed', 'failed', 'blocked'].includes(row.result)))
    return null;
  return {
    total: rows.length,
    passed: rows.filter((row) => row.result === 'passed').length,
    failed: rows.filter((row) => row.result === 'failed').length,
    blocked: rows.filter((row) => row.result === 'blocked').length,
  };
}
