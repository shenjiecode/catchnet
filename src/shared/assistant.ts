import type { AgentConfig, HarnessConfig } from './types.js';

export const DEFAULT_ASSISTANT: AgentConfig = { model: '', thinking: 'max' };
export function assistantConfig(config: HarnessConfig): AgentConfig {
  return config.agents.assistant ?? { ...DEFAULT_ASSISTANT };
}
export type AssistantSetupStage = 'service' | 'credentials' | 'model' | 'ready';
export interface AssistantAvailability {
  configured: boolean;
  providerConfigured: boolean;
  modelConfigured: boolean;
  stage: AssistantSetupStage;
  model: string;
  providerSourceId: string | null;
  thinking: AgentConfig['thinking'];
  title: string;
  message: string;
  actionLabel: string;
}
export const ASSISTANT_SETUP_COPY = {
  service: {
    title: '先连接你的 AI 服务',
    message: '连接模型服务并选择助手模型，再由罗网助手引导后续设置。',
    actionLabel: '连接 AI 服务',
  },
  credentials: {
    title: '补充模型服务凭据',
    message: '已有模型服务，请补充它的凭据，再选择罗网助手模型。',
    actionLabel: '补充服务凭据',
  },
  model: {
    title: '只差一个助手模型',
    message: '模型服务已配置，选择罗网助手使用的模型即可。已有测试团队配置保持不变。',
    actionLabel: '选择助手模型',
  },
  ready: {
    title: '罗网助手已配置',
    message: '已保存模型选择，尚不代表已验证连接。',
    actionLabel: '打开罗网助手',
  },
} satisfies Record<AssistantSetupStage, { title: string; message: string; actionLabel: string }>;
export type AssistantScope = { kind: 'global' } | { kind: 'project'; projectId: string };
export const GLOBAL_ASSISTANT_ID = '00000000-0000-4000-8000-000000000001';
