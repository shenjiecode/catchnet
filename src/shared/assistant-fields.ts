import type { AssistantScope } from './assistant.js';

export type AssistantValue = string | number | boolean | string[];
export type AssistantField = {
  label: string;
  kind: 'text' | 'number' | 'boolean' | 'lines' | 'choice';
  options?: readonly string[];
  min?: number;
  max?: number;
};
export const AGENT_ROLE_LABELS = {
  assistant: '罗网助手',
  main: '测试组长',
  runner: '测试工程师',
  reviewer: '质量审核员',
} as const;

export const PROJECT_ASSISTANT_FIELDS: Record<string, AssistantField> = {
  language: { label: '报告语言', kind: 'text' },
  scenarioBranch: { label: '场景分支', kind: 'text' },
  scenarioMode: {
    label: '场景维护方式',
    kind: 'choice',
    options: ['autonomous', 'add-only', 'review-all'],
  },
  scenarioLabels: { label: '每次必测标签', kind: 'lines' },
  runtimeMode: {
    label: '运行方式',
    kind: 'choice',
    options: ['managed', 'external', 'repository-only'],
  },
  startType: { label: '启动方式', kind: 'choice', options: ['single-container', 'compose'] },
  baseUrl: { label: '非生产应用地址', kind: 'text' },
  environmentDescription: { label: '环境说明', kind: 'text' },
  browserAllowedOrigins: { label: '允许访问的额外来源', kind: 'lines' },
  testDataCleanupUrl: { label: '按 Run 清理接口地址', kind: 'text' },
  executionDockerfile: { label: '执行镜像 Dockerfile', kind: 'text' },
  triggerOnCommit: { label: '新提交时检查并安排测试', kind: 'boolean' },
  pollIntervalSeconds: { label: '新提交检查间隔（秒）', kind: 'number', min: 300, max: 31536000 },
  cron: { label: '定时检查 Cron', kind: 'text' },
  scheduleIntervalSeconds: {
    label: '定时检查间隔（秒，0 为关闭）',
    kind: 'number',
    min: 0,
    max: 604800,
  },
  'runtime.workingDirectory': { label: '工作目录', kind: 'text' },
  'runtime.prepareCommand': { label: '准备命令（每行一个参数）', kind: 'lines' },
  'runtime.startCommand': { label: '启动命令（每行一个参数）', kind: 'lines' },
  'runtime.servicePort': { label: '应用端口', kind: 'number', min: 1, max: 65535 },
  'runtime.healthPath': { label: '健康检查路径', kind: 'text' },
  'runtime.healthTimeoutSeconds': { label: '健康检查超时（秒）', kind: 'number', min: 1, max: 900 },
  'runtime.composeFile': { label: 'Compose 文件路径', kind: 'text' },
  'runtime.composeServices': { label: '启用服务（每行一个）', kind: 'lines' },
  'runtime.applicationService': { label: '应用入口服务', kind: 'text' },
  'runtime.commandService': { label: '测试工具服务', kind: 'text' },
};
export const GLOBAL_ASSISTANT_FIELDS: Record<string, AssistantField> = {
  'mcp.enabled': { label: '启用浏览器工具', kind: 'boolean' },
  'mcp.timeoutMs': { label: '浏览器工具超时（毫秒）', kind: 'number', min: 5000, max: 120000 },
  'local.retentionDays': { label: '本地数据保留天数', kind: 'number', min: 1, max: 36500 },
  'oss.endpoint': { label: '对象存储 Endpoint', kind: 'text' },
  'oss.region': { label: '对象存储区域', kind: 'text' },
  'oss.bucket': { label: '对象存储 Bucket', kind: 'text' },
  'oss.publicBaseUrl': { label: '证据访问地址', kind: 'text' },
  'oss.accessMode': { label: '证据访问方式', kind: 'choice', options: ['public', 'private'] },
  'oss.objectPrefix': { label: '对象路径前缀', kind: 'text' },
  ...(Object.fromEntries(
    (Object.keys(AGENT_ROLE_LABELS) as Array<keyof typeof AGENT_ROLE_LABELS>).flatMap((role) => [
      [
        `agents.${role}.providerSourceId`,
        { label: `${AGENT_ROLE_LABELS[role]}的模型服务`, kind: 'text' },
      ],
      [`agents.${role}.model`, { label: `${AGENT_ROLE_LABELS[role]}的模型`, kind: 'text' }],
      [
        `agents.${role}.thinking`,
        {
          label: `${AGENT_ROLE_LABELS[role]}的思考等级`,
          kind: 'choice',
          options: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        },
      ],
    ]),
  ) as Record<string, AssistantField>),
};
export function assistantFields(scope: AssistantScope): Record<string, AssistantField> {
  return scope.kind === 'global' ? GLOBAL_ASSISTANT_FIELDS : PROJECT_ASSISTANT_FIELDS;
}
export function fieldValue(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      value,
    );
}
export type AssistantChange = { field: string; value: AssistantValue };
export type AssistantProposal = {
  id: string;
  scope: AssistantScope;
  revision: string;
  reason: string;
  impact: string;
  /** Only material consequences of this save; detailed explanation stays secondary. */
  warnings?: string[];
  changes: Array<
    AssistantChange & {
      label: string;
      current: unknown;
      currentLabel?: string;
      valueLabel?: string;
    }
  >;
  /** Harness-set provenance: a form's internal preparation is not a second model recommendation. */
  origin?: 'form';
  status: 'pending' | 'saved';
  createdAt: string;
  savedAt?: string;
  receipt?: string;
};
/** Labels for controlled enum fields only; never rewrite prose, commands or stored machine values. */
export const ASSISTANT_VALUE_LABELS: Record<string, Record<string, string>> = {
  runtimeMode: {
    managed: '由罗网创建隔离测试环境',
    external: '连接已有非生产环境',
    'repository-only': '仅运行项目检查，不启动业务应用',
  },
  startType: { 'single-container': '单容器', compose: '多服务 Compose 方案' },
  scenarioMode: {
    autonomous: '自动维护场景',
    'add-only': '仅自动新增，修改需审核',
    'review-all': '场景变更全部人工审核',
  },
  'oss.accessMode': { public: '公开访问证据', private: '通过授权访问证据' },
};
export const PROJECT_CONTROL_FIELDS = [
  'test-account',
  'cleanup-token',
  'configuration-files',
  'data-files',
  'execution-server',
  'github-credential',
] as const;
export const GLOBAL_CONTROL_FIELDS = [
  'connect-ai',
  'github-credentials',
  'execution-servers',
  'oss-credentials',
  'system-settings',
] as const;
/** Fixed UI mapping for global actions without an explicit field subset. Never a URL. */
export const GLOBAL_ASSISTANT_ACTION_FIELDS: Readonly<Record<string, readonly string[]>> = {
  models: ['connect-ai'],
  github: ['github-credentials'],
  servers: ['execution-servers'],
  browser: ['mcp.enabled', 'mcp.timeoutMs'],
  'object-storage': [
    'oss.endpoint',
    'oss.region',
    'oss.bucket',
    'oss.accessMode',
    'oss.publicBaseUrl',
    'oss.objectPrefix',
    'oss-credentials',
  ],
  'local-data': ['local.retentionDays'],
  system: ['system-settings'],
};
export function allowedAssistantFields(scope: AssistantScope) {
  return [
    ...Object.keys(assistantFields(scope)),
    ...(scope.kind === 'global' ? GLOBAL_CONTROL_FIELDS : PROJECT_CONTROL_FIELDS),
  ];
}
