import { randomUUID } from 'node:crypto';
import type { AssistantScope } from '../../shared/assistant.js';
import { allowedAssistantFields } from '../../shared/assistant-fields.js';
import { Type } from 'typebox';
import { ConfigurationError } from '../configuration.js';
import {
  PREPARATION_ACTIONS,
  type PreparationAnswer,
  type PreparationQuestion,
} from '../../shared/preparation-dialogue.js';

export const preparationQuestionsSchema = Type.Object(
  {
    summary: Type.String({
      minLength: 1,
      maxLength: 2000,
      description:
        '面向操作者的 Markdown 短回复。开头一两句结论；不同重点用空行分段，多项内容用短列表，不把所有说明串成单段。',
    }),
    questions: Type.Array(
      Type.Object(
        {
          kind: Type.Union(
            ['single', 'multiple', 'text', 'confirm', 'action'].map((value) => Type.Literal(value)),
          ),
          prompt: Type.String({
            minLength: 1,
            maxLength: 300,
            description:
              '只问一个用户能判断的业务选择，或说明需要进行的配置操作；不转嫁代码能确定的技术判断。',
          }),
          reason: Type.String({
            minLength: 1,
            maxLength: 1000,
            description:
              '说明为什么需要此决定及实际影响；不罗列源码字段、工具名或脚本。保留必要联网与外部副作用信息。',
          }),
          options: Type.Optional(
            Type.Array(
              Type.String({
                minLength: 1,
                maxLength: 200,
                description: '简短、真实可行的业务选项，用户能理解结果差别；不列不适用方案来凑数。',
              }),
              { minItems: 2, maxItems: 8 },
            ),
          ),
          recommendation: Type.Optional(
            Type.String({
              maxLength: 500,
              description: '用一句业务语言给出推荐与理由，不重复技术细节；推荐不代表用户已同意。',
            }),
          ),
          resourceId: Type.Optional(
            Type.String({
              minLength: 1,
              maxLength: 128,
              description:
                '修改/验证已有 GitHub 凭据或执行服务器时，使用准备上下文中的真实资源 ID；不重新请求整张新增表单。',
            }),
          ),
          fields: Type.Optional(
            Type.Array(Type.String({ maxLength: 100 }), { minItems: 1, maxItems: 12 }),
          ),
          action: Type.Optional(
            Type.Union(PREPARATION_ACTIONS.map((value) => Type.Literal(value))),
          ),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 5 },
    ),
  },
  { additionalProperties: false },
);

export function normalizePreparationQuestions(
  value: unknown,
  scope: AssistantScope = { kind: 'project', projectId: '' },
): {
  summary: string;
  questions: PreparationQuestion[];
} {
  const input = record(value);
  const summary = text(input.summary, 2000);
  if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 5)
    throw new ConfigurationError('每轮只能提出 1–5 个必要问题');
  const questions = input.questions.map((raw): PreparationQuestion => {
    const q = record(raw);
    const kind = q.kind as PreparationQuestion['kind'];
    if (
      !['single', 'multiple', 'text', 'confirm', 'action'].includes(kind) ||
      Object.keys(q).some(
        (key) =>
          ![
            'kind',
            'prompt',
            'reason',
            'options',
            'recommendation',
            'action',
            'fields',
            'resourceId',
          ].includes(key),
      )
    )
      throw new ConfigurationError('问题类型或字段无效');
    const result: PreparationQuestion = {
      id: randomUUID(),
      kind,
      prompt: text(q.prompt, 300),
      reason: text(q.reason, 1000),
    };
    if (q.recommendation !== undefined) result.recommendation = text(q.recommendation, 500);
    if (kind === 'single' || kind === 'multiple') {
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8)
        throw new ConfigurationError('选择题需要 2–8 个选项');
      result.options = q.options.map((option) => text(option, 200));
      if (new Set(result.options).size !== result.options.length)
        throw new ConfigurationError('选项不能重复');
    } else if (q.options !== undefined) throw new ConfigurationError('该问题不支持选项');
    if (kind === 'action') {
      if (!PREPARATION_ACTIONS.includes(q.action as never))
        throw new ConfigurationError('不支持的配置组件');
      result.action = q.action as PreparationQuestion['action'];
      const globalActions = [
        'models',
        'github',
        'servers',
        'browser',
        'object-storage',
        'local-data',
        'system',
      ];
      if (
        (scope.kind === 'global' && !globalActions.includes(result.action!)) ||
        (scope.kind === 'project' && globalActions.includes(result.action!))
      )
        throw new ConfigurationError('该操作不属于当前助手范围，请显式转交');
      if (q.resourceId !== undefined) {
        if (scope.kind !== 'global' || !['github', 'servers'].includes(result.action!))
          throw new ConfigurationError('该配置动作不支持资源定位');
        result.resourceId = text(q.resourceId, 128);
      }
      if (q.fields !== undefined) {
        const allowed = allowedAssistantFields(scope);
        if (
          !Array.isArray(q.fields) ||
          !q.fields.length ||
          q.fields.length > 12 ||
          q.fields.some((f) => typeof f !== 'string' || !allowed.includes(f)) ||
          new Set(q.fields).size !== q.fields.length
        )
          throw new ConfigurationError('配置字段不属于当前范围');
        result.fields = q.fields as string[];
      }
    } else if (q.action !== undefined || q.fields !== undefined || q.resourceId !== undefined)
      throw new ConfigurationError('普通问题不能指定执行操作');
    return result;
  });
  return { summary, questions };
}

export function normalizePreparationAnswers(
  questions: PreparationQuestion[],
  value: unknown,
): PreparationAnswer[] {
  const expected = questions.filter((q) => q.kind !== 'action');
  if (!Array.isArray(value) || value.length > expected.length)
    throw new ConfigurationError('回答数量或格式无效');
  const seen = new Set<string>();
  return value.map((raw) => {
    const a = record(raw);
    if (Object.keys(a).some((key) => !['questionId', 'values', 'text', 'confirmed'].includes(key)))
      throw new ConfigurationError('回答字段无效');
    const question = expected.find((q) => q.id === a.questionId);
    if (!question || seen.has(question.id)) throw new ConfigurationError('问题已失效或回答重复');
    seen.add(question.id);
    const result: PreparationAnswer = { questionId: question.id };
    if (question.kind === 'confirm') {
      if (a.values !== undefined || (a.confirmed !== undefined && typeof a.confirmed !== 'boolean'))
        throw new ConfigurationError('确认回答格式无效');
      if (a.text !== undefined && a.text !== '') result.text = text(a.text, 2000);
      if (typeof a.confirmed !== 'boolean' && !result.text)
        throw new ConfigurationError('请选择同意、不同意，或填写其他方案');
      if (typeof a.confirmed === 'boolean') result.confirmed = a.confirmed;
    } else {
      if (a.confirmed !== undefined) throw new ConfigurationError('回答类型无效');
      if (a.text !== undefined && a.text !== '') result.text = text(a.text, 2000);
      if (question.kind === 'text') {
        if (!result.text || a.values !== undefined) throw new ConfigurationError('请填写回答');
      } else {
        if (a.values !== undefined && !Array.isArray(a.values))
          throw new ConfigurationError('选项回答无效');
        const selected = (a.values ?? []) as unknown[];
        if (
          selected.some(
            (option) => typeof option !== 'string' || !question.options?.includes(option),
          ) ||
          new Set(selected).size !== selected.length ||
          (question.kind === 'single' && selected.length > 1)
        )
          throw new ConfigurationError('请选择本轮提供的选项');
        if (!selected.length && !result.text)
          throw new ConfigurationError('请选择选项或补充其他答案');
        result.values = selected as string[];
      }
    }
    return result;
  });
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ConfigurationError('问题或回答格式无效');
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new ConfigurationError('问题或回答长度无效');
  return value.trim();
}
