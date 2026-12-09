/** Structured project preparation interaction. Never carries credential values. */
export const PREPARATION_PROGRESS_LABELS = {
  reading: '正在读取项目资料',
  configuration: '正在核对已有设置和测试条件',
  understanding: '正在了解项目功能和现有测试',
  attachments: '正在查看你补充的材料',
  checking: '正在检查准备方案是否完整',
  summarizing: '正在整理建议和需要你确认的事项',
} as const;
export type PreparationProgressStage = keyof typeof PREPARATION_PROGRESS_LABELS;

export const PREPARATION_ACTIONS = [
  'general',
  'testing',
  'execution',
  'credentials',
  'automation',
  'files',
  'readiness',
  'models',
  'github',
  'servers',
  'browser',
  'object-storage',
  'local-data',
  'system',
  'handoff-global',
  'initialize-environment',
  'initialize-scenarios',
  'formal-test',
] as const;
export type PreparationAction = (typeof PREPARATION_ACTIONS)[number];
export type PreparationQuestion = {
  id: string;
  kind: 'single' | 'multiple' | 'text' | 'confirm' | 'action';
  prompt: string;
  reason: string;
  options?: string[];
  recommendation?: string;
  action?: PreparationAction;
  /** Server-validated field subset, not arbitrary UI or endpoints. */
  fields?: string[];
  /** Existing global resource selected by its owner ID, never a name heuristic. */
  resourceId?: string;
};
export type PreparationAnswer = {
  questionId: string;
  values?: string[];
  text?: string;
  confirmed?: boolean;
};
export type PreparationExchange = {
  taskId: string;
  at: string;
  requirements: string;
  summary: string;
  summaryRole?: 'assistant' | 'system';
  questions: PreparationQuestion[];
  answers: PreparationAnswer[];
  attachments?: import('./preparation-attachments.js').PreparationAttachment[];
  proposal?: import('./assistant-fields.js').AssistantProposal;
};
