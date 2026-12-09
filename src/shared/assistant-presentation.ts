import { AGENT_ROLE_LABELS, type AssistantProposal } from './assistant-fields.js';

type Change = AssistantProposal['changes'][number];
export type AssistantChangeGroup = {
  key: string;
  label: string;
  role?: keyof typeof AGENT_ROLE_LABELS;
  changes: Change[];
};

/** Group only known model-assignment fields; keep original values and first-occurrence order. */
export function groupAssistantChanges(changes: readonly Change[]): AssistantChangeGroup[] {
  const groups = new Map<string, AssistantChangeGroup>();
  for (const change of changes) {
    const [root, role, field, extra] = change.field.split('.');
    const member =
      root === 'agents' &&
      !extra &&
      Object.hasOwn(AGENT_ROLE_LABELS, role ?? '') &&
      ['providerSourceId', 'model', 'thinking'].includes(field)
        ? (role as keyof typeof AGENT_ROLE_LABELS)
        : undefined;
    const key = member ? `agents.${member}` : change.field;
    if (!groups.has(key))
      groups.set(key, {
        key,
        label: member ? AGENT_ROLE_LABELS[member] : change.label,
        role: member,
        changes: [],
      });
    groups.get(key)!.changes.push(change);
  }
  return [...groups.values()];
}

const TERMS: Record<string, string> = {
  Main: '测试组长',
  Runner: '测试工程师',
  Reviewer: '质量审核员',
  Run: '测试记录',
};
/** Fixed display aliases, not semantic rewriting. Machine identifiers and original data stay intact. */
function replaceProseTerms(text: string): string {
  return text
    .split(
      /(```[\s\S]*?```|`[^`\n]*`|“[^”\n]*”|「[^」\n]*」|"(?:[^"\\]|\\.)*"|https?:\/\/[^\s<>]+)/g,
    )
    .map((part, index) =>
      index % 2
        ? part
        : part
            .replace(/本次\s*Run\b/g, '本次测试')
            .replace(/本\s+Run\b/g, '本次测试')
            .replace(/\bRun\s+ID\b/g, '测试编号')
            .replace(/Main\s*\/\s*Runner\s*\/\s*Reviewer/g, '测试组长/测试工程师/质量审核员')
            .replace(/(?<![\w./:-])(Main|Runner|Reviewer|Run)(?![\w./:-])/g, (term) => TERMS[term]),
    )
    .join('');
}

export function displayUserTerms(text: string, chineseContext = false): string {
  return chineseContext || /\p{Script=Han}/u.test(text) ? replaceProseTerms(text) : text;
}

type ProseNode = { type: string; value?: string; children?: ProseNode[] };
/** Only prose text nodes are changed; code, quotes, HTML, URLs and stored Markdown are untouched. */
export function userTermAliases() {
  return (tree: ProseNode) => {
    const hasChinese = (node: ProseNode): boolean =>
      Boolean(node.type === 'text' && /\p{Script=Han}/u.test(node.value ?? '')) ||
      Boolean(node.children?.some(hasChinese));
    if (!hasChinese(tree)) return;
    const walk = (node: ProseNode) => {
      if (['code', 'inlineCode', 'html', 'blockquote', 'image'].includes(node.type)) return;
      if (node.type === 'text' && node.value) {
        // The enclosing Chinese document provides the language context for emphasis/link labels.
        node.value = replaceProseTerms(node.value);
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}
