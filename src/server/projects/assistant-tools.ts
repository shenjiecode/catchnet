import { Type } from 'typebox';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { AssistantScope } from '../../shared/assistant.js';
import type { AssistantProposal } from '../../shared/assistant-fields.js';
import type { AssistantProposalService } from './assistant-proposals.js';

export function proposalTool(
  scope: AssistantScope,
  service: AssistantProposalService,
  accept: (value: AssistantProposal) => void,
): ToolDefinition {
  return {
    name: 'propose_assistant_settings',
    label: '提出设置变更',
    description:
      '仅提出当前范围的最小设置变更。reason 只说明当前推荐；changes 交准确值。warnings 仅用于本次保存前必须知道的实际后果，没有则省略。不要在提案里预告后续任务或解释未来测试费用。每个测试成员独立选择服务/模型，审核员必须支持图像输入，不默认复制助手配置。提交结束本轮，不写配置；凭据使用受控组件。',
    parameters: Type.Object(
      {
        reason: Type.String({
          minLength: 1,
          maxLength: 1500,
          description:
            '一两句业务理由；参数已由卡片展示，不在这里逐项复述。若确有多个重点，用 Markdown 空行或短列表分开。',
        }),
        warnings: Type.Optional(
          Type.Array(Type.String({ minLength: 1, maxLength: 1500 }), {
            maxItems: 4,
            description:
              '只有本次保存会直接引起付费调用、自动测试、公开访问、删除或明确影响已有项目时才提示具体后果。普通模型设置不调用模型，不预告未来费用、不主动提省钱换型号、不列后续配置清单。没有实际提醒就省略。',
          }),
        ),
        changes: Type.Array(
          Type.Object(
            {
              field: Type.String({ maxLength: 100 }),
              value: Type.Union([
                Type.String({ maxLength: 4096 }),
                Type.Boolean(),
                Type.Number(),
                Type.Array(Type.String({ maxLength: 4096 }), { maxItems: 64 }),
              ]),
            },
            { additionalProperties: false },
          ),
          { minItems: 1, maxItems: 24 },
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      accept(service.create(scope, params));
      return {
        content: [{ type: 'text', text: '提案已记录，尚未保存；等待用户明确保存。' }],
        details: {},
      };
    },
  };
}
