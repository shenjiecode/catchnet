import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

import { chromium } from 'playwright';

import { createV07ConsoleFixture } from './fixtures/v07-console-fixture.js';

const root = resolve('dist/web');
const fixture = createV07ConsoleFixture();
const emptyFixture = createV07ConsoleFixture({ state: 'empty' });
const projects = structuredClone(fixture.projects);
const newProject = {
  projectId: '33333333-3333-4333-8333-333333333333',
  displayName: '合成接入项目',
  githubRepositoryId: '1003',
  repositoryOwner: 'cynos-ai',
  repositoryName: 'synthetic-onboarding',
  status: 'paused' as 'active' | 'paused',
  configRevision: 1,
  createdAt: fixture.now,
  updatedAt: fixture.now,
};
const projectAConfiguration = {
  language: 'zh-CN',
  browserAllowedOrigins: [],
  scenarioBranch: 'scenario-testing',
  scenarioMode: 'autonomous',
  scenarioLabels: ['core'],
  pollIntervalSeconds: 60,
  cron: '',
  triggerOnCommit: true,
  environmentDescription: '合成非生产环境',
  baseUrl: 'https://fixture.example.test',
  externalDatabase: '',
  testDataCleanupUrl: '',
  executionDockerfile: 'Dockerfile',
  runtimeMode: 'external',
  startType: 'single-container',
  runtime: {
    workingDirectory: '.',
    prepareCommand: [],
    startCommand: [],
    servicePort: null,
    healthPath: '/',
    healthTimeoutSeconds: 60,
    composeFile: 'compose.yml',
    composeServices: [],
    applicationService: '',
    commandService: '',
  },
};
const configuration = {
  generatedDefinition: null as {
    sourceCommit: string;
    summary: string;
    files: Array<{ path: string; content: string }>;
  } | null,
  scheduleIntervalSeconds: 0,
  language: 'zh-CN',
  browserAllowedOrigins: [],
  scenarioBranch: 'scenario-testing',
  scenarioMode: 'autonomous',
  scenarioLabels: [],
  pollIntervalSeconds: 0,
  cron: '',
  triggerOnCommit: false,
  environmentDescription: '',
  baseUrl: '',
  externalDatabase: '',
  testDataCleanupUrl: '',
  executionDockerfile: '',
  runtimeMode: 'managed',
  startType: 'single-container',
  runtime: {
    workingDirectory: '.',
    prepareCommand: [],
    startCommand: [],
    servicePort: null,
    healthPath: '/',
    healthTimeoutSeconds: 60,
    composeFile: 'compose.yml',
    composeServices: [],
    applicationService: '',
    commandService: '',
  },
};
const secrets = {
  gitToken: { configured: false, masked: null },
  testUsername: { configured: false, masked: null },
  testPassword: { configured: false, masked: null },
  testDataCleanupToken: { configured: false, masked: null },
};
const environmentDraft = {
  generatedDefinition: {
    sourceCommit: 'a'.repeat(40),
    summary: 'AI 草案',
    preparation: {
      scope: '完整网页与后端（合成交互测试）',
      data: '每次创建合成数据',
      account: { mode: 'generated', description: '创建普通测试用户' },
      externalServices: '不发送真实短信',
      decisions: ['短信使用模拟发送'],
      evidence: ['src/auth.ts：登录入口'],
    },
    files: [
      {
        path: '.catchnet-generated/compose.yml',
        content: 'services:\n  app:\n    image: node:24\n  tools:\n    image: node:24\n',
      },
    ],
  },
  runtime: {
    ...configuration.runtime,
    servicePort: 3000,
    composeFile: '.catchnet-generated/compose.yml',
    composeServices: ['app', 'tools'],
    applicationService: 'app',
    commandService: 'tools',
    initializationSteps: [],
  },
};
let generationNeedsInput = false;
let structuredQuestions = false;
let failInlineConfiguration = false;
let expectedReplyCount = 4;
let rejectReplyOnce = false;
const syntheticQuestions = [
  {
    id: 'single',
    kind: 'single',
    prompt: '选择主测试身份',
    reason: '合成提问演示',
    options: ['管理员', '访客'],
    recommendation: '访客覆盖公开入口',
  },
  {
    id: 'multi',
    kind: 'multiple',
    prompt: '本轮测试范围',
    reason: '确认业务优先级',
    options: ['登录', '订单', '权限'],
  },
  { id: 'text', kind: 'text', prompt: '补充业务限制', reason: '代码中无法得知' },
  { id: 'confirm', kind: 'confirm', prompt: '允许使用合成数据？', reason: '只确认方案，不执行' },
  {
    id: 'action',
    kind: 'action',
    prompt: '检查配置文件',
    reason: '通过受控组件提供',
    action: 'files',
  },
];
let holdGeneration = false;
let failGenerationPoll = false;
let failGenerationStop = false;
let generationTask: Record<string, unknown> | null = null;
const attachmentContents = new Map<string, { data: Buffer; mimeType: string }>();
function mockPreparationAttachments(files: Array<{ name: string; data: string }> = []) {
  return files.map((file) => {
    const id = `fixture-attachment-${attachmentContents.size + 1}`;
    const data = Buffer.from(file.data, 'base64');
    const mimeType = file.name.endsWith('.png') ? 'image/png' : 'text/plain';
    attachmentContents.set(id, { data, mimeType });
    return { id, name: file.name, mimeType, byteSize: data.length };
  });
}
let validationTask: Record<string, unknown> | null = null;
let validationShouldFail = true;
const managedFiles: Array<{
  id: string;
  path: string;
  purpose: string;
  revision: number;
  byteSize: number;
  configured: boolean;
  serviceName: null;
}> = [];
const deploymentConfiguration = {
  language: 'zh-CN',
  provider: 'openai-compatible',
  providerBaseUrl: 'https://provider.example.test/v1',
  modelProviders: [
    {
      id: 'fixture-source',
      name: 'OpenAI compatible',
      provider: 'openai-compatible',
      baseUrl: 'https://provider.example.test/v1',
      verifiedAt: '2026-09-27T08:00:00.000Z',
      models: [
        {
          provider: 'openai-compatible',
          id: 'deepseek-v4-flash',
          name: 'DeepSeek Flash',
          input: ['text'],
          reasoning: true,
          thinkingLevels: ['off', 'low'],
          available: true,
        },
        {
          provider: 'openai-compatible',
          id: 'deepseek-v4-flash-vision-exp',
          name: 'DeepSeek Vision',
          input: ['text', 'image'],
          reasoning: true,
          thinkingLevels: ['off', 'low'],
          available: true,
        },
      ],
    },
  ],
  agents: {
    main: { providerSourceId: 'fixture-source', model: 'deepseek-v4-flash', thinking: 'medium' },
    runner: { providerSourceId: 'fixture-source', model: 'deepseek-v4-flash', thinking: 'low' },
    reviewer: {
      providerSourceId: 'fixture-source',
      model: 'deepseek-v4-flash-vision-exp',
      thinking: 'high',
    },
  },
  local: { repoDir: '/data/repositories', reportDir: '/data/reports', retentionDays: 30 },
  mcp: { enabled: true, browser: 'chromium', headless: true, timeoutMs: 30000 },
  oss: {
    endpoint: 'https://oss.example.test',
    region: 'fixture',
    bucket: 'evidence',
    publicBaseUrl: 'https://evidence.example.test',
    accessMode: 'private',
    objectPrefix: 'catchnet',
  },
};
const deploymentSecrets = {
  providerApiKey: { configured: true, masked: '••••' },
  ossAccessKeyId: { configured: false, masked: null },
  ossAccessKeySecret: { configured: false, masked: null },
};
const deploymentProviderSecrets = {
  'fixture-source': { configured: true, masked: '••••••••' },
};
let adminDisplayName = '管理员';
let created = false;
let ready = false;
let resumeCalls = 0;
let emptyWorkspace = false;
const deletedProjects = new Set<string>();
let deletionBlocked = true;
let readinessFailure = false;
let readinessGitTimeout = false;
let parallelPreparing = false;
let testPollingFailure = false;
let completedRun = false;
let zeroProgressRun = false;
let projectACurrentReads = 0;
let holdWorkspace = false;
let holdConfiguration = false;
let globalSettingsUnlocked = false;
let resourceInventoryFailure = false;
const catalogFailure = false;
const delayOpenAiCatalog = false;
let systemCheckFailure = false;
let releaseWorkspace: () => void = () => undefined;
let releaseConfiguration: () => void = () => undefined;
const workspaceGate = new Promise<void>((resolve) => {
  releaseWorkspace = resolve;
});
const configurationGate = new Promise<void>((resolve) => {
  releaseConfiguration = resolve;
});
const writes: string[] = [];
const apiRequests: string[] = [];
let stopFailure = false;
let stopGate: Promise<void> | null = null;
let followupGate: Promise<void> | null = null;
let followupFailure = false;
let archiveRetryable = true;
const retestKeys: string[] = [];
const linkedRequests: (typeof fixture.projectData)[string]['queue'] = [];

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
  const requested = pathname === '/' ? 'index.html' : pathname.slice(1);
  const candidate = resolve(root, requested);
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    response.writeHead(403).end();
    return;
  }
  let path = candidate;
  try {
    await readFile(path);
  } catch {
    path = resolve(root, 'index.html');
  }
  const bytes = await readFile(path);
  const extension = extname(path);
  response
    .writeHead(200, {
      'content-type':
        extension === '.js' ? 'text/javascript' : extension === '.css' ? 'text/css' : 'text/html',
    })
    .end(bytes);
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const closeConfig = async () => {
    const close = page
      .locator('.content-dialog[open]')
      .getByRole('button', { name: '关闭', exact: true });
    if (await close.isVisible()) await close.click();
  };
  const openConfig = async (label: string) => {
    await closeConfig();
    if (!(await page.getByRole('button', { name: '高级配置', exact: true }).isVisible()))
      await page.getByRole('link', { name: '项目设置', exact: true }).click();
    await page.getByRole('button', { name: '高级配置', exact: true }).click();
    await page.getByRole('button', { name: '查看 / 修改' + label, exact: true }).click();
  };
  const saveConfiguration = async (name: string) => {
    await Promise.all([
      page.waitForResponse(
        (response) =>
          (response.url().endsWith(`/api/projects/${newProject.projectId}/configuration`) ||
            (response.url().includes('/environment-generation/') &&
              response.url().endsWith('/apply'))) &&
          response.request().method() === 'PUT',
      ),
      page.getByRole('button', { name, exact: true }).click(),
    ]);
    await page.getByText('项目配置已保存', { exact: true }).last().waitFor();
  };
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    apiRequests.push(`${method} ${pathname}`);
    if (method !== 'GET') writes.push(`${method} ${pathname}`);
    if (pathname === '/api/mode') return route.fulfill({ json: { mode: 'multi-project' } });
    if (pathname === '/api/assistant/status') return route.fulfill({ json: { configured: true } });
    if (pathname === '/api/auth/status') {
      return route.fulfill({ json: { configured: true, authenticated: true } });
    }
    if (pathname === '/api/workspace') {
      if (holdWorkspace) await workspaceGate;
      if (emptyWorkspace) return route.fulfill({ json: emptyFixture.workspace });
      const workspace = structuredClone(fixture.workspace);
      workspace.projects[0].project.status = projects[0].status;
      if (parallelPreparing) {
        workspace.activeRuns.push({
          ...workspace.activeRuns[0],
          project: projects[1],
          queueId: 2,
          runId: null,
          phase: 'preparing',
          stage: '准备目标，尚未创建 Run',
          progress: null,
        });
        workspace.capacity.occupied = 2;
      }
      if (globalSettingsUnlocked) workspace.activeRuns = [];
      if (zeroProgressRun && workspace.activeRuns[0]) {
        workspace.activeRuns[0].progress = { completed: 0, total: 0 };
        workspace.activeRuns[0].currentScenario = null;
      }
      workspace.projects = workspace.projects.filter(
        (summary) => !deletedProjects.has(summary.project.projectId),
      );
      return route.fulfill({ json: workspace });
    }
    if (pathname === '/api/system/status' && method === 'GET') {
      return route.fulfill({ json: fixture.systemStatus });
    }
    if (pathname === '/api/system/resources' && method === 'GET') {
      if (resourceInventoryFailure) {
        return route.fulfill({
          status: 503,
          json: { error: { message: '无法确认 Docker 资源归属' } },
        });
      }
      return route.fulfill({ json: fixture.systemResources });
    }
    if (/^\/api\/system\/checks\/(provider|browser|oss)$/.test(pathname) && method === 'POST') {
      const id = pathname.split('/').at(-1);
      const check = fixture.systemStatus.dependencies.find((item) => item.id === id)!;
      if (systemCheckFailure) {
        return route.fulfill({
          status: 500,
          json: { error: { message: '检查执行失败，请查看服务日志并重试' } },
        });
      }
      if (id === 'oss') {
        return route.fulfill({
          json: {
            check,
            result: {
              status: 'not_available',
              message: 'OSS 能力尚未提供',
              checkedAt: null,
              latencyMs: null,
            },
          },
        });
      }
      return route.fulfill({
        json: {
          check,
          result: {
            status: 'ok',
            message: check.message,
            checkedAt: check.checkedAt,
            latencyMs: 12,
          },
        },
      });
    }
    if (pathname === '/api/provider/providers' && method === 'GET') {
      return route.fulfill({
        json: {
          providers: [
            {
              id: 'openai-compatible',
              name: 'OpenAI compatible',
              baseUrl: 'https://provider.example.test/v1',
            },
            { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.example.test/v1' },
          ],
        },
      });
    }
    if (pathname === '/api/provider/models' && method === 'GET') {
      const provider = new URL(request.url()).searchParams.get('provider');
      if (provider === 'openai' && delayOpenAiCatalog)
        await new Promise((resolve) => setTimeout(resolve, 500));
      if (catalogFailure) {
        return route
          .fulfill({ status: 503, json: { error: { message: '目录暂不可用' } } })
          .catch(() => undefined);
      }
      return route
        .fulfill({
          json: {
            provider,
            models:
              provider === 'openai-compatible'
                ? [
                    {
                      id: 'deepseek-v4-flash',
                      name: 'DeepSeek Flash',
                      input: ['text'],
                      reasoning: true,
                      thinkingLevels: ['off', 'low'],
                      available: false,
                    },
                    {
                      id: 'deepseek-v4-flash-vision-exp',
                      name: 'DeepSeek Vision',
                      input: ['text', 'image'],
                      reasoning: true,
                      thinkingLevels: ['off', 'low'],
                      available: false,
                    },
                  ]
                : provider === 'openai'
                  ? [
                      {
                        id: 'gpt-vision-fixture',
                        name: 'OpenAI Vision',
                        input: ['text', 'image'],
                        reasoning: false,
                        thinkingLevels: ['off'],
                        available: false,
                      },
                    ]
                  : [],
          },
        })
        .catch(() => undefined);
    }
    if (pathname === '/api/deployment' && method === 'GET') {
      return route.fulfill({
        json: {
          configuration: deploymentConfiguration,
          secrets: deploymentSecrets,
          providerSecrets: deploymentProviderSecrets,
        },
      });
    }
    if (pathname === '/api/deployment' && method === 'PUT') {
      const patch = request.postDataJSON();
      if (patch.agents) deploymentConfiguration.agents = patch.agents;
      if (patch.mcp) deploymentConfiguration.mcp = patch.mcp;
      if (patch.oss) deploymentConfiguration.oss = patch.oss;
      if (patch.local)
        deploymentConfiguration.local = { ...deploymentConfiguration.local, ...patch.local };
      if (patch.provider !== undefined) deploymentConfiguration.provider = patch.provider;
      if (patch.providerBaseUrl !== undefined)
        deploymentConfiguration.providerBaseUrl = patch.providerBaseUrl;
      if (patch.modelProviders) deploymentConfiguration.modelProviders = patch.modelProviders;
      return route.fulfill({ json: { configuration: deploymentConfiguration } });
    }
    const deploymentSecretMatch = pathname.match(
      /^\/api\/deployment\/secrets\/(providerApiKey|ossAccessKeyId|ossAccessKeySecret)$/,
    );
    if (deploymentSecretMatch && ['PUT', 'DELETE'].includes(method)) {
      const key = deploymentSecretMatch[1] as keyof typeof deploymentSecrets;
      deploymentSecrets[key] =
        method === 'PUT'
          ? { configured: true, masked: '••••' }
          : { configured: false, masked: null };
      return route.fulfill({ json: { key, metadata: deploymentSecrets[key] } });
    }
    if (pathname === '/api/account' && method === 'GET') {
      return route.fulfill({ json: { profile: { displayName: adminDisplayName } } });
    }
    if (pathname === '/api/system-settings' && method === 'GET') {
      return route.fulfill({
        json: {
          runtime: { maxConcurrentProjects: 2 },
          startup: {
            host: '127.0.0.1',
            port: 3000,
            dataDir: '/data',
            databasePath: '/data/catchnet.db',
            repoDir: '/data/repos',
            reportDir: '/data/reports',
            logLevel: 'info',
          },
        },
      });
    }
    if (pathname === '/api/account' && method === 'PUT') {
      adminDisplayName = request.postDataJSON().displayName;
      return route.fulfill({ json: { profile: { displayName: adminDisplayName } } });
    }
    if (pathname === '/api/auth/password' && method === 'POST') {
      if (request.postDataJSON().currentPassword !== 'current-password') {
        return route.fulfill({
          status: 401,
          json: { error: { code: 'INVALID_CURRENT_PASSWORD', message: '当前管理员密码不正确' } },
        });
      }
      assert.equal(request.postDataJSON().currentPassword, 'current-password');
      return route.fulfill({ json: { authenticated: false, passwordChanged: true } });
    }
    if (pathname === '/api/projects' && method === 'GET') {
      return route.fulfill({
        json: {
          projects: (created ? [...projects, newProject] : projects).filter(
            (project) => !deletedProjects.has(project.projectId),
          ),
        },
      });
    }
    if (pathname === `/api/projects/${projects[0].projectId}` && method === 'DELETE') {
      if (deletionBlocked)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: 'PROJECT_DELETE_CONFLICT',
              message: '项目仍有待处理任务，请先停止测试并完成归档',
            },
          },
        });
      deletedProjects.add(projects[0].projectId);
      return route.fulfill({ json: { deleted: true } });
    }
    if (pathname === '/api/connection-resources' && method === 'GET') {
      return route.fulfill({
        json: {
          githubCredentials: [
            {
              id: '44444444-4444-4444-8444-444444444444',
              name: '合成共享 Token',
              configured: true,
              createdAt: fixture.now,
              updatedAt: fixture.now,
            },
          ],
          executionServers: [],
        },
      });
    }
    if (pathname === '/api/projects' && method === 'POST') {
      const body = request.postDataJSON();
      assert.equal(body.displayName, newProject.displayName);
      assert.equal(body.repositoryUrl, 'https://github.com/cynos-ai/synthetic-onboarding');
      assert.equal(body.githubCredentialId, '44444444-4444-4444-8444-444444444444');
      assert.equal(body.gitToken, undefined);
      created = true;
      return route.fulfill({ status: 201, json: { project: newProject } });
    }
    if (pathname === `/api/projects/${projects[0].projectId}/pause` && method === 'POST') {
      projects[0].status = 'paused';
      return route.fulfill({ json: { project: projects[0] } });
    }
    const projectABase = `/api/projects/${projects[0].projectId}`;
    if (pathname.startsWith(projectABase)) {
      const suffix = pathname.slice(projectABase.length);
      const projectData = fixture.projectData[projects[0].projectId];
      if (suffix === '' && method === 'GET') {
        return route.fulfill({
          json: {
            project: projects[0],
            configuration: projectAConfiguration,
            resources: { githubCredentialId: null, executionServerId: null },
            managedFiles: [],
            secrets: {
              gitToken: { configured: true, masked: '••••' },
              testUsername: { configured: true, masked: '••••' },
              testPassword: { configured: true, masked: '••••' },
              testDataCleanupToken: { configured: false, masked: null },
            },
          },
        });
      }
      if (suffix === '/readiness/status') {
        if (readinessGitTimeout)
          return route.fulfill({
            json: {
              readiness: {
                ...projectData.readiness,
                status: 'not_ready',
                checks: projectData.readiness.checks.map((check) =>
                  check.id === 'image'
                    ? {
                        ...check,
                        status: 'failed',
                        message: 'Git 远程检查超时，请检查仓库网络后重新检查',
                      }
                    : check,
                ),
              },
            },
          });
        if (readinessFailure) {
          return route.fulfill({
            status: 504,
            json: { error: { code: 'GIT_REMOTE_TIMEOUT', message: 'Git 远程检查超时' } },
          });
        }
        return route.fulfill({ json: { readiness: projectData.readiness } });
      }
      if (suffix === '/index') {
        return route.fulfill({
          json: {
            index: {
              commitSha: fixture.workspace.projects[0].indexedCommit,
              syncedAt: fixture.now,
              errors: [],
            },
          },
        });
      }
      if (suffix === '/runs') {
        const currentRun = zeroProgressRun
          ? {
              ...projectData.runs[0],
              scenarioProgress: { completed: 0, total: 0 },
              currentScenario: null,
              blockingReasons: ['Agent 会话异常，等待 Harness 收敛'],
              activities: [
                ...(projectData.runs[0].activities ?? []),
                { at: fixture.now, message: 'Agent 会话异常', kind: 'warning' },
              ],
            }
          : projectData.runs[0];
        const runs = completedRun
          ? [
              {
                ...currentRun,
                status: 'completed',
                phase: 'completed',
                result: 'passed',
                finishedAt: fixture.now,
                scenarioResults: [{ id: 'AUTH-LOGIN-001', result: 'passed' }],
                archive: {
                  reportStatus: 'published',
                  reportCommitSha: 'f'.repeat(40),
                  archiveStatus: 'completed',
                  archiveError: null,
                  progressed: true,
                  progressedAt: fixture.now,
                  scenarioStatus: 'pull_request',
                  scenarioCommitSha: null,
                  scenarioPrUrl: 'https://github.com/cynos-ai/cynos-website/pull/123',
                  scenarioError: null,
                },
              },
            ]
          : [currentRun];
        return route.fulfill({ json: { runs } });
      }
      if (suffix === '/runs/current') {
        projectACurrentReads += 1;
        if (testPollingFailure) {
          return route.fulfill({
            status: 503,
            json: { error: { code: 'TEMPORARY', message: '合成轮询失败' } },
          });
        }
        const run = zeroProgressRun
          ? {
              ...projectData.runs[0],
              scenarioProgress: { completed: 0, total: 0 },
              currentScenario: null,
              blockingReasons: ['Agent 会话异常，等待 Harness 收敛'],
              activities: [
                ...(projectData.runs[0].activities ?? []),
                { at: fixture.now, message: 'Agent 会话异常', kind: 'warning' },
              ],
            }
          : projectData.runs[0];
        return route.fulfill({ json: { run: completedRun ? null : run } });
      }
      if (suffix === '/queue') return route.fulfill({ json: { queue: projectData.queue } });
      if (suffix === '/scenarios') {
        return route.fulfill({ json: { scenarios: projectData.scenarios } });
      }
      const scenarioMatch = suffix.match(/^\/scenarios\/(.+)$/);
      if (scenarioMatch) {
        const scenario = structuredClone(projectData.scenarios[0]);
        scenario.content += '\n\n<script>window.__v07Xss = true</script>';
        return route.fulfill({ json: { scenario } });
      }
      if (suffix === '/reports') {
        return route.fulfill({ json: { reports: projectData.reports } });
      }
      if (suffix === `/reports/${projectData.runs[0].runId}`) {
        const report = structuredClone(projectData.reports[0]);
        report.content += '\n\n<img src=x onerror="window.__v07Xss=true">';
        return route.fulfill({ json: { report } });
      }
      if (suffix.startsWith(`/runs/${projectData.runs[0].runId}/evidence/`)) {
        return route.fulfill({
          contentType: 'image/png',
          body: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64',
          ),
        });
      }
      if (suffix === `/runs/${projectData.runs[0].runId}`) {
        const baseRun = projectData.runs[0];
        return route.fulfill({
          json: {
            queue: {
              ...fixture.projectData[projects[1].projectId].queue[0],
              queueId: 1,
              runId: baseRun.runId,
              status: 'completed',
              configRevision: 1,
              archiveStatus: archiveRetryable ? 'partial' : 'completed',
            },
            followups: linkedRequests,
            run: {
              ...baseRun,
              status: 'completed',
              phase: 'completed',
              result: 'passed',
              telemetry: {
                stages: [
                  {
                    phase: 'runner',
                    startedAt: '2026-01-01T00:00:00Z',
                    finishedAt: '2026-01-01T00:01:30Z',
                  },
                ],
                sessions: [
                  {
                    sessionId: 'known',
                    kind: 'runner-execution',
                    startedAt: null,
                    finishedAt: fixture.now,
                    usage: {
                      provider: 'fixture',
                      model: 'fixture',
                      tokens: { input: 10, output: 5, cacheRead: 2, cacheWrite: 3, total: 20 },
                      sdkEstimatedCostUsd: null,
                    },
                  },
                  {
                    sessionId: 'unknown',
                    kind: 'reviewer-audit',
                    startedAt: null,
                    finishedAt: fixture.now,
                    usage: null,
                  },
                ],
              },
              finishedAt: fixture.now,
              scenarioResults: [{ id: 'AUTH-LOGIN-001', result: 'passed' }],
              activities: [
                ...(baseRun.activities ?? []),
                {
                  at: fixture.now,
                  message: '合成清理告警',
                  kind: 'warning',
                  code: 'test_data_cleanup_failed',
                },
              ],
              archive: {
                reportStatus: 'published',
                reportCommitSha: 'f'.repeat(40),
                archiveStatus: archiveRetryable ? 'partial' : 'completed',
                archiveError: null,
                progressed: true,
                progressedAt: fixture.now,
                scenarioStatus: 'pull_request',
                scenarioCommitSha: null,
                scenarioPrUrl: 'https://github.com/cynos-ai/cynos-website/pull/123',
                scenarioError: null,
              },
              issues: [],
              artifacts: {
                'review.md': '# AI Reviewer 审核\n\n审核结论：通过。',
                'report.md': '# 正式报告\n\n通过。',
              },
            },
          },
        });
      }
      if (suffix === `/runs/${projectData.runs[0].runId}/retest` && method === 'POST') {
        const body = request.postDataJSON();
        assert.equal(body.confirmed, true);
        assert.match(body.idempotencyKey, /^[0-9a-f-]{36}$/);
        retestKeys.push(body.idempotencyKey);
        if (followupGate) await followupGate;
        if (followupFailure)
          return route.fulfill({ status: 409, json: { error: { message: '合成重测冲突' } } });
        const queue = {
          ...fixture.projectData[projects[1].projectId].queue[0],
          queueId: 91,
          runId: null,
          status: 'queued' as const,
          sourceRunId: projectData.runs[0].runId,
          configRevision: 2,
          resolvedTargetCommit: null,
        };
        linkedRequests.push(queue);
        return route.fulfill({ status: 202, json: { queue } });
      }
      if (suffix === `/runs/${projectData.runs[0].runId}/archive/retry` && method === 'POST') {
        assert.deepEqual(request.postDataJSON(), {});
        archiveRetryable = false;
        return route.fulfill({ json: { queue: { archiveStatus: 'completed' } } });
      }
      if (suffix === '/repository/sync' && method === 'POST') {
        return route.fulfill({
          json: { sync: { status: 'synced', commitSha: 'a'.repeat(40), errors: [] } },
        });
      }
      if (suffix === '/readiness/check' && method === 'POST') {
        return route.fulfill({ json: { readiness: projectData.readiness } });
      }
    }
    const projectBBase = `/api/projects/${projects[1].projectId}`;
    if (pathname.startsWith(projectBBase)) {
      const suffix = pathname.slice(projectBBase.length);
      const projectData = fixture.projectData[projects[1].projectId];
      if (suffix === '' && method === 'GET') {
        return route.fulfill({
          json: {
            project: projects[1],
            configuration: projectAConfiguration,
            secrets,
          },
        });
      }
      if (suffix === '/readiness/status') {
        return route.fulfill({ json: { readiness: projectData.readiness } });
      }
      if (suffix === '/runs/current') return route.fulfill({ json: { run: null } });
      if (suffix === '/runs') return route.fulfill({ json: { runs: projectData.runs } });
      if (/^\/queue\/\d+\/stop$/.test(suffix) && method === 'POST') {
        assert.deepEqual(request.postDataJSON(), { confirmed: true });
        if (stopGate) await stopGate;
        if (stopFailure)
          return route.fulfill({ status: 409, json: { error: { message: '合成停止冲突' } } });
        return route.fulfill({
          json: {
            queue: {
              ...projectData.queue[0],
              status: 'interrupted',
              stopRequestedAt: fixture.now,
              stopReason: 'user_requested',
            },
          },
        });
      }
      if (suffix === '/queue') return route.fulfill({ json: { queue: projectData.queue } });
    }
    const base = `/api/projects/${newProject.projectId}`;
    if (!pathname.startsWith(base)) {
      return route.fulfill({ status: 404, json: { error: { message: '不存在' } } });
    }
    const suffix = pathname.slice(base.length);
    if (suffix === '' && method === 'GET') {
      return route.fulfill({
        json: {
          project: newProject,
          configuration,
          secrets,
          resources: {
            githubCredentialId: '44444444-4444-4444-8444-444444444444',
            executionServerId: null,
          },
          managedFiles,
        },
      });
    }
    if (suffix === '/readiness/status' && method === 'GET') {
      return route.fulfill({ json: { readiness: readiness() } });
    }
    if (suffix === '/index' && method === 'GET') {
      return route.fulfill({
        json: { index: { commitSha: 'a'.repeat(40), syncedAt: fixture.now, errors: [] } },
      });
    }
    if (suffix === '/runs' && method === 'GET') {
      return route.fulfill({ json: { runs: [] } });
    }
    if (suffix === '/runs' && method === 'POST') {
      assert.ok(request.postDataJSON().request);
      return route.fulfill({ status: 202, json: { queue: { queueId: 31 } } });
    }
    if (suffix === '/merge' && method === 'POST') {
      const body = request.postDataJSON();
      assert.equal(body.confirmed, true);
      assert.equal(body.sourceRef, 'refs/heads/feat/synthetic');
      return route.fulfill({ status: 202, json: { queue: { queueId: 32 } } });
    }
    if (suffix === '/runs/current' && method === 'GET') {
      return route.fulfill({ json: { run: null } });
    }
    if (suffix.startsWith('/preparation-attachments/') && method === 'GET') {
      const item = attachmentContents.get(suffix.split('/').at(-1)!);
      return item
        ? route.fulfill({ body: item.data, contentType: item.mimeType })
        : route.fulfill({ status: 404, json: {} });
    }
    if (suffix === '/environment-generation' && method === 'GET')
      return route.fulfill({ json: { task: generationTask } });
    if (suffix === '/environment-generation' && method === 'POST') {
      const body = request.postDataJSON();
      const attachments = mockPreparationAttachments(body.attachments);
      const failedTurn =
        generationTask?.status === 'failed'
          ? [
              {
                taskId: generationTask.id,
                at: generationTask.startedAt,
                requirements: generationTask.requirements,
                summary: generationTask.error,
                summaryRole: 'system',
                questions: [],
                answers: [],
              },
            ]
          : [];
      generationTask = {
        conversation: failedTurn,
        requirements: body.requirements,
        attachments,
        id: 'fixture-generation',
        status: 'running',
        startedAt: new Date().toISOString(),
        model: 'synthetic-main-model',
        thinking: 'high',
        activity: '已读取 package.json，等待模型下一步',
        progressStage: 'understanding',
        filesRead: 1,
        definitionAttempts: 0,
        draft: null,
        error: null,
        targetCommit: null,
        reviewState: 'pending',
        stale: false,
      };
      return route.fulfill({ json: { task: generationTask } });
    }
    if (suffix === '/environment-generation/fixture-generation/reply' && method === 'POST') {
      const body = request.postDataJSON();
      assert.equal(body.answers.length, expectedReplyCount);
      if (expectedReplyCount === 4) {
        assert.deepEqual(
          body.answers.find((a: { questionId: string }) => a.questionId === 'multi').values,
          ['登录', '权限'],
        );
        assert.equal(
          body.answers.find((a: { questionId: string }) => a.questionId === 'confirm').confirmed,
          false,
        );
      }
      if (rejectReplyOnce) {
        rejectReplyOnce = false;
        return route.fulfill({
          status: 503,
          json: { error: { code: 'SYNTHETIC_FAILURE', message: '合成发送失败，请稍后重试' } },
        });
      }
      structuredQuestions = false;
      generationNeedsInput = false;
      generationTask = {
        ...generationTask,
        status: 'running',
        requirements: body.requirements,
        attachments: mockPreparationAttachments(body.attachments),
        questions: [],
        conversation: [
          {
            taskId: 'answered',
            at: new Date().toISOString(),
            requirements: '',
            summary: '合成确认',
            questions: syntheticQuestions,
            answers: body.answers,
          },
        ],
      };
      return route.fulfill({ json: { task: generationTask } });
    }
    if (suffix === '/environment-generation/fixture-generation' && method === 'DELETE') {
      if (failGenerationStop)
        return route.fulfill({ status: 503, json: { error: { message: '合成停止分析失败' } } });
      generationTask = { ...generationTask, status: 'cancelled', error: '配置生成已停止' };
      return route.fulfill({ json: { task: generationTask } });
    }
    if (suffix === '/environment-generation/fixture-generation' && method === 'GET') {
      if (failGenerationPoll)
        return route.fulfill({ status: 503, json: { error: { message: '合成进度连接失败' } } });
      if (holdGeneration || generationTask?.status !== 'running')
        return route.fulfill({ json: { task: generationTask } });
      generationTask = {
        ...generationTask,
        status: generationNeedsInput || structuredQuestions ? 'needs_input' : 'completed',
        draft:
          generationNeedsInput ||
          structuredQuestions ||
          configuration.runtimeMode === 'repository-only'
            ? null
            : environmentDraft,
        questions: structuredQuestions ? syntheticQuestions : [],
        summary: structuredQuestions
          ? '需要确认几个业务选择（合成交互测试）'
          : configuration.runtimeMode === 'repository-only'
            ? '插件测试建议（合成）：验证目标宿主版本的安装、加载与卸载；尚未实际执行。'
            : '',
        targetCommit: 'a'.repeat(40),
        missingInputs: generationNeedsInput
          ? [{ item: '上传 .env.test', reason: '需要测试配置文件', destination: 'files' }]
          : [],
      };
      return route.fulfill({ json: { task: generationTask } });
    }
    if (suffix === '/environment-generation/fixture-generation/apply' && method === 'PUT') {
      Object.assign(configuration, request.postDataJSON());
      newProject.configRevision += 1;
      generationTask = { ...generationTask, reviewState: 'applied' };
      return route.fulfill({ json: { configuration } });
    }
    if (suffix === '/environment-generation/fixture-generation/discard' && method === 'POST') {
      generationTask = { ...generationTask, reviewState: 'discarded' };
      return route.fulfill({ json: { task: generationTask } });
    }
    if (suffix === '/environment-validation' && method === 'POST') {
      validationTask = {
        id: 'fixture-validation',
        status: 'running',
        steps: [{ stage: 'source', status: 'running' }],
        cleanupConfirmed: false,
        stale: false,
      };
      return route.fulfill({ json: { task: validationTask } });
    }
    if (suffix === '/environment-validation' && method === 'GET') {
      if (validationTask?.status === 'running')
        validationTask = {
          ...validationTask,
          status: validationShouldFail ? 'failed' : 'passed',
          targetCommit: 'a'.repeat(40),
          cleanupConfirmed: true,
          steps: [
            {
              stage: 'health',
              status: validationShouldFail ? 'failed' : 'passed',
              durationMs: 1250,
            },
            { stage: 'cleanup', status: 'passed', durationMs: 50 },
          ],
          failure: validationShouldFail
            ? { stage: 'health', message: '应用健康检查超时：HTTP 503' }
            : null,
        };
      return route.fulfill({ json: { task: validationTask } });
    }
    if (suffix === '/files' && method === 'POST') {
      const body = request.postDataJSON();
      const bytes = body.encodedContent
        ? Buffer.from(body.encodedContent, 'base64')
        : Buffer.from(body.content, 'utf8');
      if (body.purpose === 'data') assert.equal(bytes.toString(), 'SELECT 42;\n');
      else assert.equal(bytes.toString(), 'FIXTURE=edited\n');
      const file = {
        id: `fixture-${managedFiles.length}`,
        path: body.path,
        purpose: body.purpose,
        revision: 1,
        byteSize: bytes.length,
        configured: true,
        serviceName: null,
      };
      managedFiles.push(file);
      return route.fulfill({ json: { file } });
    }
    if (suffix === '/queue' && method === 'GET') {
      return route.fulfill({ json: { queue: [] } });
    }
    if (suffix === '/scenarios' && method === 'GET') {
      return route.fulfill({ json: { scenarios: [] } });
    }
    if (suffix === '/profile' && method === 'PUT') {
      newProject.displayName = request.postDataJSON().displayName;
      return route.fulfill({ json: { project: newProject } });
    }
    if (suffix === '/configuration' && method === 'PUT') {
      if (failInlineConfiguration)
        return route.fulfill({ status: 503, json: { error: { message: '合成配置保存失败' } } });
      if (holdConfiguration) await configurationGate;
      Object.assign(configuration, request.postDataJSON());
      newProject.configRevision += 1;
      return route.fulfill({ json: { project: newProject, configuration } });
    }
    const secretMatch = suffix.match(
      /^\/secrets\/(gitToken|testUsername|testPassword|testDataCleanupToken)$/,
    );
    if (suffix === '/test-account' && method === 'PUT') {
      const body = request.postDataJSON();
      for (const key of ['testUsername', 'testPassword'] as const) {
        if (body[key]) secrets[key] = { configured: true, masked: '••••' };
      }
      return route.fulfill({
        json: {
          secrets: { testUsername: secrets.testUsername, testPassword: secrets.testPassword },
        },
      });
    }
    if (secretMatch && method === 'PUT') {
      const key = secretMatch[1] as keyof typeof secrets;
      assert.ok(request.postDataJSON().value);
      secrets[key] = { configured: true, masked: '••••' };
      return route.fulfill({ json: { key, metadata: secrets[key] } });
    }
    if (suffix === '/image/prepare' && method === 'POST') {
      return route.fulfill({
        json: {
          image: {
            targetCommit: 'a'.repeat(40),
            imageId: `sha256:${'b'.repeat(64)}`,
            reused: false,
          },
        },
      });
    }
    if (suffix === '/readiness/check' && method === 'POST') {
      ready = true;
      return route.fulfill({ json: { readiness: readiness() } });
    }
    if (suffix === '/resume' && method === 'POST') {
      resumeCalls += 1;
      assert.equal(ready, true);
      newProject.status = 'active';
      return route.fulfill({ json: { project: newProject, readiness: readiness() } });
    }
    return route.fulfill({ status: 404, json: { error: { message: '不存在' } } });
  });

  await page.goto(`${origin}/workspace`);
  parallelPreparing = true;
  await page.reload();
  await page.locator('.active-run-block .run-focus').nth(1).waitFor();
  assert.equal(await page.locator('.active-run-block .run-focus').count(), 2);
  assert.equal(
    await page.locator('.active-run-block a').nth(1).getAttribute('href'),
    `/projects/${projects[1].projectId}/test`,
  );
  parallelPreparing = false;
  await page.reload();
  await page.getByRole('heading', { name: '需要处理' }).waitFor();
  await page.getByText('Runner 执行').waitFor();
  await page.getByText('3/8').waitFor();
  await page.getByText('验证固定验收场景').waitFor();
  emptyWorkspace = true;
  await page.reload();
  await page.getByText('还没有项目').waitFor();
  assert.deepEqual(await page.locator('.empty-callout li').allTextContents(), [
    '连接 GitHub 仓库',
    '配置非生产测试环境',
    '检查并明确启用项目',
  ]);
  emptyWorkspace = false;

  await page.getByRole('link', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '已暂停' }).click();
  assert.equal(await page.getByText('Closure 7 Fixture').count(), 1);
  await page.getByRole('button', { name: '全部' }).click();
  const firstProject = page.locator('.project-directory > li').first();
  assert.ok((await firstProject.innerText()).includes('官网非生产测试'));
  const pauseButton = firstProject.getByRole('button', { name: '暂停', exact: true });
  await pauseButton.click();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await pauseButton.evaluate((element) => element === document.activeElement), true);
  await pauseButton.click();
  await page.getByRole('dialog').getByRole('button', { name: '确认暂停' }).click();
  await page.getByText('官网非生产测试').waitFor();
  assert.ok(writes.includes(`POST /api/projects/${projects[0].projectId}/pause`));

  await page.goto(`${origin}/projects/new`);
  await page.getByLabel('项目名称').fill(newProject.displayName);
  await page.getByLabel('GitHub 仓库地址').fill('https://github.com/cynos-ai/synthetic-onboarding');
  await page.getByRole('combobox', { name: 'GitHub Token', exact: true }).click();
  await page.getByRole('option', { name: '合成共享 Token', exact: true }).click();
  await page.getByRole('button', { name: '验证仓库并进入项目设置' }).click();
  await page.getByText('等待分析项目', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, `/projects/${newProject.projectId}/settings`);
  assert.equal(await page.getByRole('navigation', { name: '项目设置分组' }).count(), 0);
  assert.equal(await page.getByRole('link', { name: '运行准备', exact: true }).count(), 0);
  await openConfig('测试规则');
  assert.equal((await page.locator('body').innerText()).includes('synthetic-secret-token'), false);

  await page.getByRole('combobox', { name: '语言', exact: true }).click();
  await page.getByRole('option', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: '保存测试策略' }).click();
  await page.getByText(/项目配置已保存/).waitFor();
  await closeConfig();
  assert.equal(await page.getByLabel('测试网址').count(), 0);
  assert.equal(writes.filter((write) => write.endsWith('/environment-generation')).length, 0);
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).count(), 1);
  assert.equal(await page.getByLabel('给罗网发送消息').isVisible(), true);
  assert.equal(await page.getByRole('list', { name: '准备流程' }).count(), 0);
  assert.equal(await page.locator('.preparation-validation').count(), 0);
  assert.equal(await page.getByRole('button', { name: /^方案与文件/ }).count(), 0);
  const initialContent = await page.locator('.preparation-workspace').innerText();
  assert.ok(!initialContent.includes('前后端'));
  assert.ok(initialContent.length < 320);
  await page.getByRole('heading', { name: '先让罗网了解这个项目', exact: true }).waitFor();
  await page
    .getByText('读取项目代码和已有设置，找出测试所需的条件，再与你确认缺项。', { exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole('button', { name: '分析项目', exact: true }).getAttribute('form'),
    'preparation-feedback',
  );
  assert.ok(
    (
      await page.getByRole('button', { name: '分析项目', exact: true }).getAttribute('class')
    )?.includes('button-primary'),
  );
  assert.equal(await page.locator('.preparation-composer button[type=submit]').count(), 1);
  await page.getByRole('button', { name: '高级配置', exact: true }).click();
  await page.keyboard.press('Escape');
  assert.equal(
    await page
      .getByRole('button', { name: '高级配置', exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-workspace-empty.png`,
      fullPage: true,
    });
  holdGeneration = true;
  const composer = page.getByLabel('给罗网发送消息');
  assert.equal(
    await page.getByRole('button', { name: '先了解项目（推荐）', exact: true }).count(),
    0,
  );
  assert.equal(
    await page.getByRole('button', { name: '我来补充测试目标', exact: true }).count(),
    0,
  );
  assert.equal(await page.getByRole('article', { name: '罗网的消息', exact: true }).count(), 0);
  assert.equal(writes.filter((write) => write.endsWith('/environment-generation')).length, 0);
  await composer.fill('');
  const quickRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/environment-generation'),
  );
  await page.getByRole('button', { name: '分析项目', exact: true }).click();
  assert.equal((await quickRequest).postDataJSON().requirements, '请分析项目并提出测试准备建议。');
  await page.getByRole('dialog', { name: '正在分析项目', exact: true }).waitFor();
  assert.equal(writes.filter((write) => write.endsWith('/environment-generation')).length, 1);
  assert.equal(await page.getByRole('group', { name: '项目分析引导', exact: true }).count(), 0);
  assert.equal(
    writes.filter((write) => write.endsWith('/apply') || write.endsWith('/environment-validation'))
      .length,
    0,
  );
  await page.getByRole('button', { name: '停止分析', exact: true }).click();
  await page
    .getByRole('dialog', { name: '正在分析项目', exact: true })
    .waitFor({ state: 'hidden' });
  generationTask = {
    ...generationTask,
    status: 'failed',
    error: '读取项目准备状态失败，尚未调用 AI；请重试，若持续失败请联系管理员',
  };
  await page.reload();
  const failureMessage = page.getByRole('article', { name: '操作记录', exact: true });
  await failureMessage.getByRole('alert').filter({ hasText: '读取项目准备状态失败' }).waitFor();
  assert.equal(await page.getByRole('article', { name: '罗网的消息', exact: true }).count(), 0);
  assert.ok(!(await failureMessage.innerText()).includes('补充测试目标'));
  assert.equal(writes.filter((write) => write.endsWith('/environment-generation')).length, 1);
  if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-context-failure.png`,
      fullPage: true,
    });
  const contextRetryRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/environment-generation'),
  );
  await failureMessage.getByRole('button', { name: '重试分析', exact: true }).click();
  assert.equal((await contextRetryRequest).postDataJSON().replyToTaskId, 'fixture-generation');
  await page.getByRole('dialog', { name: '正在分析项目', exact: true }).waitFor();
  await page
    .getByRole('article', { name: '操作记录', exact: true })
    .getByText('读取项目准备状态失败，尚未调用 AI；请重试，若持续失败请联系管理员', { exact: true })
    .waitFor();
  assert.equal(writes.filter((write) => write.endsWith('/environment-generation')).length, 2);
  await page.getByRole('button', { name: '停止分析', exact: true }).click();
  await page
    .getByRole('dialog', { name: '正在分析项目', exact: true })
    .waitFor({ state: 'hidden' });
  // A managed-mode answer is a message, not an environment draft or a readiness proof.
  generationTask = {
    ...generationTask,
    status: 'completed',
    summary: '只解释当前测试范围，没有生成新的环境方案（合成回复）。',
    error: null,
    draft: null,
  };
  await page.reload();
  await page.getByText('准备建议已整理', { exact: true }).waitFor();
  await page
    .getByText('只解释当前测试范围，没有生成新的环境方案（合成回复）。', { exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole('button', { name: '确认方案，保存并验证', exact: true }).count(),
    0,
  );
  assert.equal(await page.getByRole('link', { name: /^(前往测试页|开始测试)$/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '分析项目', exact: true }).count(), 0);
  // A fresh synthetic project state for the independent composer/attachment journey.
  generationTask = null;
  await page.reload();
  await page.getByRole('button', { name: '分析项目', exact: true }).waitFor();
  const generationsBeforeComposer = writes.filter((write) =>
    write.endsWith('/environment-generation'),
  ).length;
  await composer.fill('验证 Pi 插件安装与加载');
  await composer.press('Shift+Enter');
  await composer.press('End');
  await composer.type('不连接真实微信账号');
  assert.equal(
    writes.filter((write) => write.endsWith('/environment-generation')).length,
    generationsBeforeComposer,
  );
  await page.getByLabel('选择图片或附件').setInputFiles([
    { name: '目标.md', mimeType: 'text/markdown', buffer: Buffer.from('优先验证安装与卸载') },
    {
      name: '示意.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNuoAAAAASUVORK5CYII=',
        'base64',
      ),
    },
  ]);
  await page
    .locator('.preparation-pending-attachments')
    .getByText('示意.png', { exact: true })
    .waitFor();
  assert.equal(await page.locator('.preparation-pending-attachments img').count(), 1);
  await page.getByRole('button', { name: '移除附件 示意.png', exact: true }).click();
  assert.equal(await page.locator('.preparation-pending-attachments li').count(), 1);
  await composer.press('Enter');
  const progress = page.getByRole('dialog', { name: '正在分析项目', exact: true });
  await progress.waitFor();
  await progress.getByText('正在了解项目功能和现有测试', { exact: true }).waitFor();
  assert.equal(await progress.locator('details').count(), 0);
  assert.equal(await progress.locator('.busy-assistant-character').count(), 1);
  assert.equal(await progress.getByText(/已用时/).count(), 0);
  assert.equal(await progress.getByText(/synthetic-main-model.*思考等级/).isVisible(), false);
  assert.equal(await page.getByRole('link', { name: '概览', exact: true }).count(), 1);
  await assert.rejects(() =>
    page.getByRole('link', { name: '概览', exact: true }).click({ timeout: 250 }),
  );
  failGenerationPoll = true;
  await progress
    .getByRole('alert')
    .getByText(/暂时无法更新分析进度/)
    .waitFor();
  assert.equal(
    await progress.getByRole('button', { name: '停止分析', exact: true }).isEnabled(),
    true,
  );
  failGenerationPoll = false;
  await progress.getByRole('alert').waitFor({ state: 'hidden' });
  generationTask = { ...generationTask, progressStage: undefined };
  await progress.getByText('正在分析项目，请稍候…', { exact: true }).waitFor();
  generationTask = { ...generationTask, progressStage: 'configuration' };
  await progress.getByText('正在核对已有设置和测试条件', { exact: true }).waitFor();
  if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-analysis-default.png`,
      fullPage: false,
    });
  await progress.getByRole('button', { name: '停止分析', exact: true }).focus();
  assert.equal(
    await progress
      .getByRole('button', { name: '停止分析', exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  assert.equal(await progress.getByRole('button').count(), 1);
  await page.locator('.preparation-message-user').getByText('目标.md', { exact: true }).waitFor();
  assert.equal(await page.locator('.preparation-pending-attachments li').count(), 0);
  assert.equal(await progress.getByText('技术详情', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await progress.isVisible(), true);
  await assert.rejects(() =>
    page.getByRole('combobox', { name: '执行服务器', exact: true }).click({ timeout: 250 }),
  );
  assert.equal(
    await page.getByRole('button', { name: '高级配置', exact: true }).isDisabled(),
    true,
  );
  assert.equal(await page.getByLabel('给罗网发送消息').isDisabled(), true);
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const bounds = await progress.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
    if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
      await page.screenshot({
        path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-loading-overlay-${width}.png`,
        fullPage: false,
      });
  }
  failGenerationStop = true;
  await progress.getByRole('button', { name: '停止分析', exact: true }).click();
  await progress.getByRole('alert').getByText('合成停止分析失败', { exact: true }).waitFor();
  assert.equal(
    await progress.getByRole('button', { name: '停止分析', exact: true }).isEnabled(),
    true,
  );
  failGenerationStop = false;
  await page.reload();
  await progress.waitFor();
  await page.getByRole('button', { name: '停止分析', exact: true }).click();
  await progress.waitFor({ state: 'hidden' });
  holdGeneration = false;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const definitionEditor = page.getByLabel('配置内容（JSON）');
  await page.getByText('完整网页与后端（合成交互测试）', { exact: true }).waitFor();
  assert.equal(await definitionEditor.isVisible(), false);
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
      await page.screenshot({
        path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-preparation-${width}.png`,
        fullPage: true,
      });
  }
  assert.equal(writes.filter((write) => write.endsWith('/environment-validation')).length, 0);
  await page.getByLabel('给罗网发送消息').fill('需要管理员身份');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '仅保存方案', exact: true }).waitFor();
  await page.getByRole('button', { name: /^方案与文件/ }).click();
  const filesDialog = page.getByRole('dialog', { name: '方案与文件', exact: true });
  await filesDialog.getByText('待确认草案 · 尚未保存', { exact: true }).waitFor();
  await filesDialog.getByText(/^查看生成的配置文件/).click();
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const bounds = await filesDialog.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
    if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
      await page.screenshot({
        path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-files-dialog-${width}.png`,
        fullPage: false,
      });
  }
  await page.getByText('高级：查看 / 编辑原始 JSON', { exact: true }).click();
  await definitionEditor.waitFor();
  assert.equal(configuration.generatedDefinition, null);
  const draft = JSON.parse(await definitionEditor.inputValue());
  const withoutPlan = structuredClone(draft);
  delete withoutPlan.generatedDefinition.preparation;
  await definitionEditor.fill(JSON.stringify(withoutPlan));
  assert.equal(
    await page.getByRole('button', { name: '仅保存方案', exact: true }).isDisabled(),
    true,
  );
  assert.equal(await page.getByText('查看旧方案说明', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '打开方案与文件修正', exact: true }).click();
  draft.generatedDefinition.summary = '人工修改';
  await definitionEditor.fill(JSON.stringify(draft));
  await page
    .getByRole('dialog', { name: '方案与文件', exact: true })
    .getByRole('button', { name: '关闭', exact: true })
    .click();
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page
    .getByRole('dialog', { name: '按反馈重新生成方案？', exact: true })
    .getByRole('button', { name: '继续编辑', exact: true })
    .click();
  await saveConfiguration('仅保存方案');
  assert.equal(configuration.generatedDefinition!.summary, '人工修改');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '仅保存方案', exact: true }).waitFor();
  await page.getByRole('button', { name: /^方案与文件/ }).click();
  if (!(await definitionEditor.isVisible()))
    await page.getByText('高级：查看 / 编辑原始 JSON', { exact: true }).click();
  await page.getByText('上次保存的配置', { exact: true }).waitFor();
  assert.equal(configuration.generatedDefinition!.summary, '人工修改');
  await page.keyboard.press('Escape');
  assert.equal(
    await page
      .getByRole('button', { name: /^方案与文件/ })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await saveConfiguration('确认方案，保存并验证');
  await page.getByLabel('附上最近一次验证失败').check();
  const retryRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/environment-generation'),
  );
  await page.getByRole('button', { name: '发送', exact: true }).click();
  assert.equal((await retryRequest).postDataJSON().useValidationFailure, true);
  await page.getByRole('button', { name: '仅保存方案', exact: true }).waitFor();
  await page.getByRole('button', { name: '放弃草案', exact: true }).click();
  validationShouldFail = false;
  await page.getByRole('button', { name: '验证已保存方案', exact: true }).click();
  await page.getByText('准备核验已通过', { exact: true }).waitFor();
  assert.equal(await page.getByText('检查应用健康 · 1.3 秒', { exact: true }).isVisible(), false);
  await page.locator('.preparation-validation > summary').click();
  await page.getByText('检查应用健康 · 1.3 秒', { exact: true }).waitFor();
  await page.getByText('清理验证环境 · 不到 1 秒', { exact: true }).waitFor();
  await page
    .getByText('测试账号登录与身份：未验证。当前方案未配置专门核验，可让 AI 补充。', {
      exact: true,
    })
    .waitFor();
  generationNeedsInput = true;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByText('上传 .env.test', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '仅保存方案', exact: true }).count(), 0);
  assert.equal(
    await page.getByRole('button', { name: '上传配置文件', exact: true }).isVisible(),
    true,
  );
  await page.reload();
  await page.getByText('上传 .env.test', { exact: true }).waitFor();
  generationNeedsInput = false;
  structuredQuestions = true;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('group', { name: '选择主测试身份', exact: true }).waitFor();
  await page.reload();
  await page.getByRole('group', { name: '选择主测试身份', exact: true }).waitFor();
  assert.equal(
    await page.getByRole('button', { name: '提交回答并继续分析', exact: true }).count(),
    0,
  );
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).count(), 1);
  assert.ok((await page.locator('.preparation-avatar-user').count()) > 0);
  assert.ok(
    (await page
      .locator('.preparation-avatar-assistant img[src="/brand/assistant/avatar-ui.webp"]')
      .count()) > 0,
  );
  assert.equal(await page.locator('.preparation-question-sheet').count(), 1);
  assert.equal(await page.locator('.preparation-config-action').count(), 1);
  const choiceAppearance = await page
    .getByRole('group', { name: '选择主测试身份', exact: true })
    .evaluate((group) => {
      const labels = Array.from(group.querySelectorAll('.question-options label'));
      const first = getComputedStyle(labels[0]);
      const other = getComputedStyle(labels.at(-1)!);
      return {
        sameFill: first.backgroundColor === other.backgroundColor,
        sameInk: first.color === other.color,
        cursor: other.cursor,
        border: getComputedStyle(group).borderTopWidth,
      };
    });
  assert.deepEqual(choiceAppearance, {
    sameFill: true,
    sameInk: true,
    cursor: 'pointer',
    border: '0px',
  });
  const repliesBefore = writes.filter((write) => write.endsWith('/reply')).length;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  assert.equal(writes.filter((write) => write.endsWith('/reply')).length, repliesBefore);
  await page.getByLabel('访客', { exact: true }).check();
  assert.equal(
    await page.locator('.preparation-send-group .preparation-answer-status').innerText(),
    '1 项回答将一起发送',
  );
  await page.getByRole('link', { name: '概览', exact: true }).click();
  await page
    .getByRole('dialog', { name: '离开准备对话？', exact: true })
    .getByRole('button', { name: '继续编辑', exact: true })
    .click();
  assert.equal(await page.getByLabel('访客', { exact: true }).isChecked(), true);
  await composer.fill('另外能否用 Mock 模拟微信？其余问题稍后回答。');
  await page.getByLabel('选择图片或附件').setInputFiles({
    name: 'reply.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('只使用合成数据'),
  });
  await page
    .locator('.preparation-pending-attachments')
    .getByText('reply.md', { exact: true })
    .waitFor();
  expectedReplyCount = 1;
  rejectReplyOnce = true;
  await composer.press('Enter');
  await page.getByText('合成发送失败，请稍后重试', { exact: true }).first().waitFor();
  await page.getByRole('group', { name: '选择主测试身份', exact: true }).waitFor();
  assert.equal(await page.getByLabel('访客', { exact: true }).isChecked(), true);
  assert.equal(await composer.inputValue(), '另外能否用 Mock 模拟微信？其余问题稍后回答。');
  assert.equal(await page.locator('.preparation-pending-attachments li').count(), 1);
  const partialReply = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/reply'),
  );
  await composer.press('Enter');
  const partialBody = (await partialReply).postDataJSON();
  assert.deepEqual(partialBody.answers, [{ questionId: 'single', values: ['访客'] }]);
  assert.equal(partialBody.requirements, '另外能否用 Mock 模拟微信？其余问题稍后回答。');
  assert.equal(partialBody.attachments[0].name, 'reply.md');
  await page.getByRole('button', { name: '仅保存方案', exact: true }).waitFor();
  await page.getByText(/选择主测试身份\s+•\s+访客/).waitFor();
  assert.equal(await composer.inputValue(), '');
  assert.equal(await page.locator('.preparation-pending-attachments li').count(), 0);
  assert.equal(writes.filter((write) => write.endsWith('/reply')).length, repliesBefore + 2);
  await page.getByRole('button', { name: '放弃草案', exact: true }).click();
  structuredQuestions = true;
  expectedReplyCount = 4;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('group', { name: '选择主测试身份', exact: true }).waitFor();
  await page
    .getByRole('group', { name: '选择主测试身份', exact: true })
    .getByLabel('其他', { exact: true })
    .check();
  await page
    .getByRole('group', { name: '选择主测试身份', exact: true })
    .getByLabel('你的其他方案', { exact: true })
    .fill('维护者身份');
  await page.getByLabel('访客', { exact: true }).check();
  assert.equal(
    await page
      .getByRole('group', { name: '选择主测试身份', exact: true })
      .getByLabel('你的其他方案', { exact: true })
      .count(),
    0,
  );
  await page
    .getByRole('group', { name: '本轮测试范围', exact: true })
    .getByLabel('登录', { exact: true })
    .check();
  await page
    .getByRole('group', { name: '本轮测试范围', exact: true })
    .getByLabel('权限', { exact: true })
    .check();
  await page.getByLabel('你的回答', { exact: true }).fill('不要发送真实短信');
  const confirmation = page.getByRole('group', { name: '允许使用合成数据？', exact: true });
  await confirmation.getByLabel('其他', { exact: true }).check();
  const beforeIncomplete = writes.filter((write) => write.endsWith('/reply')).length;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page
    .getByText('已选择“其他”的问题需要填写具体说明；回答和消息尚未发送。', { exact: true })
    .waitFor();
  assert.equal(writes.filter((write) => write.endsWith('/reply')).length, beforeIncomplete);
  await confirmation.getByLabel('你的其他方案', { exact: true }).fill('使用匿名公开数据');
  await page.getByLabel('不同意，请重新考虑', { exact: true }).check();
  await page.getByRole('button', { name: '上传配置文件', exact: true }).click();
  const inlineConfig = page.getByRole('region', { name: '对话中的配置', exact: true });
  await inlineConfig.waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await inlineConfig.getByLabel('项目内相对路径', { exact: true }).fill('draft.env');
  assert.equal(
    await page.getByRole('button', { name: '继续分析', exact: true }).isDisabled(),
    true,
  );
  await inlineConfig.getByRole('button', { name: '收起配置', exact: true }).click();
  await page
    .getByRole('dialog', { name: '收起配置？', exact: true })
    .getByRole('button', { name: '继续编辑', exact: true })
    .click();
  assert.equal(
    await inlineConfig.getByLabel('项目内相对路径', { exact: true }).inputValue(),
    'draft.env',
  );
  await inlineConfig.getByRole('button', { name: '收起配置', exact: true }).click();
  await page
    .getByRole('dialog', { name: '收起配置？', exact: true })
    .getByRole('button', { name: '放弃并收起', exact: true })
    .click();
  assert.equal(await page.getByLabel('访客', { exact: true }).isChecked(), true);
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForFunction(() => document.documentElement.scrollHeight <= innerHeight + 1);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
      await page.screenshot({
        path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-dialogue-${width}.png`,
        fullPage: true,
      });
  }
  const beforeReply = writes.filter(
    (write) =>
      write.endsWith('/configuration') ||
      write.endsWith('/apply') ||
      write.endsWith('/environment-validation'),
  ).length;
  await composer.fill('完整回答附上补充说明');
  await page.getByLabel('选择图片或附件').setInputFiles({
    name: 'complete.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('额外限制'),
  });
  await page
    .locator('.preparation-pending-attachments')
    .getByText('complete.md', { exact: true })
    .waitFor();
  const fullReply = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/reply'),
  );
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const fullBody = (await fullReply).postDataJSON();
  assert.equal(fullBody.answers.length, 4);
  assert.equal(fullBody.requirements, '完整回答附上补充说明');
  assert.equal(fullBody.attachments[0].name, 'complete.md');
  await page.getByRole('button', { name: '仅保存方案', exact: true }).waitFor();
  assert.equal(
    writes.filter(
      (write) =>
        write.endsWith('/configuration') ||
        write.endsWith('/apply') ||
        write.endsWith('/environment-validation'),
    ).length,
    beforeReply,
  );
  await page.getByText(/允许使用合成数据？\s+不同意/).waitFor();
  await page.getByRole('button', { name: '放弃草案', exact: true }).click();
  structuredQuestions = true;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('group', { name: '选择主测试身份', exact: true }).waitFor();
  await page.getByLabel('访客', { exact: true }).check();
  await composer.fill('保存配置后继续分析，保留这段文字');
  await page.getByLabel('选择图片或附件').setInputFiles({
    name: 'retained.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('保留附件'),
  });
  await page
    .locator('.preparation-pending-attachments')
    .getByText('retained.md', { exact: true })
    .waitFor();
  generationTask = { ...generationTask, stale: true };
  await openConfig('测试规则');
  await page.getByRole('combobox', { name: '语言', exact: true }).click();
  await page.getByRole('option', { name: '简体中文', exact: true }).click();
  await saveConfiguration('保存测试策略');
  await closeConfig();
  await page.getByText('未发送的回答已过期，不会自动丢弃。', { exact: false }).waitFor();
  const beforeStale = writes.filter(
    (write) => write.endsWith('/environment-generation') || write.endsWith('/reply'),
  ).length;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  assert.equal(
    writes.filter((write) => write.endsWith('/environment-generation') || write.endsWith('/reply'))
      .length,
    beforeStale,
  );
  await page.getByRole('button', { name: '清除过期回答', exact: true }).click();
  await page
    .getByRole('dialog', { name: '清除过期回答？', exact: true })
    .getByRole('button', { name: '保留回答', exact: true })
    .click();
  assert.equal(await page.getByLabel('访客', { exact: true }).isChecked(), true);
  await page.getByRole('button', { name: '清除过期回答', exact: true }).click();
  await page
    .getByRole('dialog', { name: '清除过期回答？', exact: true })
    .getByRole('button', { name: '清除过期回答', exact: true })
    .click();
  assert.equal(await composer.inputValue(), '保存配置后继续分析，保留这段文字');
  assert.equal(await page.locator('.preparation-pending-attachments li').count(), 1);
  structuredQuestions = false;
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '仅保存方案', exact: true }).waitFor();
  await page.getByRole('button', { name: '放弃草案', exact: true }).click();
  structuredQuestions = true;
  syntheticQuestions[4] = {
    ...syntheticQuestions[4],
    action: 'execution',
    prompt: '请选择适合插件的运行方式',
  };
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '选择运行环境', exact: true }).click();
  await inlineConfig.waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  const beforeInlineSave = writes.filter(
    (write) =>
      write.endsWith('/environment-generation') || write.endsWith('/environment-validation'),
  ).length;
  await inlineConfig.getByRole('combobox', { name: '运行模式', exact: true }).click();
  await page.getByRole('option', { name: '仅仓库测试', exact: true }).click();
  assert.equal(await page.getByLabel('测试网址').count(), 0);
  assert.equal(
    await page.getByRole('button', { name: '继续分析', exact: true }).isDisabled(),
    true,
  );
  assert.equal(await page.locator('.preparation-inline-fields').count(), 1);
  failInlineConfiguration = true;
  await inlineConfig.getByRole('button', { name: '保存运行方式', exact: true }).click();
  await inlineConfig.getByRole('alert').getByText('合成配置保存失败', { exact: true }).waitFor();
  await inlineConfig
    .getByRole('combobox', { name: '运行模式', exact: true })
    .getByText('仅仓库测试', { exact: true })
    .waitFor();
  assert.equal(await inlineConfig.getByRole('status').count(), 0);
  failInlineConfiguration = false;
  for (const width of [768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const bounds = await inlineConfig.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
    if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
      await page.screenshot({
        path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-inline-config-failure-${width}.png`,
        fullPage: false,
      });
  }
  generationTask = { ...generationTask, stale: true };
  await inlineConfig.getByRole('button', { name: '保存运行方式', exact: true }).click();
  await inlineConfig
    .getByRole('status')
    .getByText(/运行方式已保存：仅仓库测试/)
    .waitFor();
  await inlineConfig.getByRole('button', { name: '继续修改', exact: true }).waitFor();
  assert.equal(
    await inlineConfig.getByRole('combobox', { name: '运行模式', exact: true }).count(),
    0,
  );
  assert.equal(
    writes.filter(
      (write) =>
        write.endsWith('/environment-generation') || write.endsWith('/environment-validation'),
    ).length,
    beforeInlineSave,
  );
  if (process.env.CATCHNET_PREPARATION_EVIDENCE_DIR)
    await page.screenshot({
      path: `${process.env.CATCHNET_PREPARATION_EVIDENCE_DIR}/synthetic-inline-config-saved.png`,
      fullPage: false,
    });
  structuredQuestions = false;
  await page.getByRole('button', { name: '继续分析', exact: true }).click();
  await page.getByText('准备建议已整理', { exact: true }).waitFor();
  await page.getByRole('link', { name: '前往测试页', exact: true }).waitFor();
  assert.equal(configuration.runtimeMode, 'repository-only');
  await openConfig('运行环境');
  const backBounds = await page
    .getByRole('button', { name: '返回配置总览', exact: true })
    .boundingBox();
  const panelBounds = await page.locator('.settings-panel').boundingBox();
  assert.ok(backBounds && panelBounds && panelBounds.y - backBounds.y - backBounds.height >= 16);
  await page.getByRole('combobox', { name: '运行模式', exact: true }).click();
  await page.getByRole('option', { name: '已有测试环境', exact: true }).click();
  await saveConfiguration('保存运行方式');
  await page.getByLabel('测试网址').fill('https://synthetic.example.test');
  await page.getByRole('button', { name: '保存测试网址' }).click();
  await page.getByText(/项目配置已保存/).waitFor();

  await openConfig('测试数据与账号');
  assert.equal(await page.getByLabel('文件内容', { exact: true }).count(), 0);
  assert.equal(await page.locator('.settings-panel .settings-panel').count(), 0);
  assert.equal(await page.getByText('尚未保存受控文件', { exact: true }).count(), 0);
  const dataUploader = page.locator('.file-upload');
  await dataUploader.getByRole('button', { name: '选择文件', exact: true }).focus();
  assert.equal(
    await dataUploader
      .getByRole('button', { name: '选择文件', exact: true })
      .evaluate((element) => element === document.activeElement),
    true,
  );
  await page.getByLabel('上传文件', { exact: true }).setInputFiles({
    name: 'seed.sql',
    mimeType: 'application/sql',
    buffer: Buffer.from('SELECT 42;\n'),
  });
  await dataUploader.getByText('seed.sql', { exact: true }).waitFor();
  await dataUploader.getByRole('button', { name: '移除', exact: true }).click();
  await dataUploader.getByRole('button', { name: '选择文件', exact: true }).waitFor();
  assert.equal(await page.getByLabel('文件内容', { exact: true }).count(), 0);
  await page.getByLabel('上传文件', { exact: true }).setInputFiles({
    name: 'seed.sql',
    mimeType: 'application/sql',
    buffer: Buffer.from('SELECT 42;\n'),
  });
  await dataUploader.getByText('seed.sql', { exact: true }).waitFor();
  await page.getByLabel('项目内相对路径', { exact: true }).fill('data/seed.sql');
  await page.getByRole('button', { name: '新增文件', exact: true }).click();
  await page.getByText('受控文件已保存', { exact: true }).waitFor();
  assert.equal(managedFiles[0].path, 'data/seed.sql');
  await openConfig('配置文件');
  await page.getByLabel('项目内相对路径', { exact: true }).fill('unsaved.env');
  await page.keyboard.press('Escape');
  await page
    .getByRole('dialog', { name: '关闭配置？', exact: true })
    .getByRole('button', { name: '继续编辑', exact: true })
    .click();
  assert.equal(
    await page.getByLabel('项目内相对路径', { exact: true }).inputValue(),
    'unsaved.env',
  );
  await page.getByLabel('项目内相对路径', { exact: true }).fill('');
  assert.equal(await page.getByText('尚未保存受控文件', { exact: true }).count(), 0);
  await page.getByLabel('上传文件', { exact: true }).setInputFiles({
    name: 'oversized.env',
    mimeType: 'text/plain',
    buffer: Buffer.alloc(256 * 1024 + 1, 'a'),
  });
  await page.getByText('文件不能超过 256 KiB', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('项目内相对路径', { exact: true }).inputValue(), '');
  await page.getByLabel('上传文件', { exact: true }).setInputFiles({
    name: '.env.test',
    mimeType: 'text/plain',
    buffer: Buffer.from('FIXTURE=original\n'),
  });
  await page.getByLabel('项目内相对路径', { exact: true }).fill('.env.test');
  assert.equal(await page.getByLabel('文件内容', { exact: true }).isVisible(), false);
  await page.getByText('编辑文件内容（可选）', { exact: true }).click();
  await page.getByLabel('文件内容').fill('FIXTURE=edited\n');
  await page.getByRole('button', { name: '新增文件', exact: true }).click();
  await page.getByText('受控文件已保存', { exact: true }).waitFor();
  await openConfig('触发规则');
  const scheduledRule = page.getByRole('region', { name: /定时触发测试/ });
  const scheduleSwitch = page.getByRole('switch', { name: '启用定时检查' });
  assert.equal(await page.getByRole('spinbutton', { name: '每隔', exact: true }).isVisible(), true);
  assert.equal(
    await page.getByRole('spinbutton', { name: '每隔', exact: true }).isDisabled(),
    true,
  );
  assert.equal(await scheduledRule.getAttribute('data-enabled'), 'false');
  await scheduleSwitch.focus();
  await page.keyboard.press('Space');
  assert.equal(await scheduleSwitch.isChecked(), true);
  assert.equal(await scheduledRule.getAttribute('data-enabled'), 'true');
  await scheduleSwitch.uncheck();
  await page.getByLabel('启用定时检查').check();
  await page.getByRole('combobox', { name: '每隔单位' }).click();
  await page.getByRole('option', { name: '秒', exact: true }).click();
  await page.getByRole('spinbutton', { name: '每隔', exact: true }).fill('7');
  await saveConfiguration('保存触发规则');
  assert.equal(configuration.scheduleIntervalSeconds, 7);
  await page.getByText('Cron（高级，UTC）', { exact: true }).click();
  await page.getByLabel('Cron', { exact: true }).fill('0 8 * * *');
  assert.equal(
    await page.getByRole('spinbutton', { name: '每隔', exact: true }).isDisabled(),
    true,
  );
  await saveConfiguration('保存触发规则');
  assert.equal(configuration.scheduleIntervalSeconds, 0);
  await page.getByLabel('Cron', { exact: true }).fill('');
  assert.equal(await page.getByRole('spinbutton', { name: '每隔', exact: true }).isEnabled(), true);
  await saveConfiguration('保存触发规则');
  assert.equal(configuration.scheduleIntervalSeconds, 7);
  await page.getByLabel('启用定时检查').uncheck();
  await saveConfiguration('保存触发规则');
  assert.equal(configuration.cron, '');
  await openConfig('测试数据与账号');
  const accountRow = page
    .getByRole('heading', { name: '测试账号', exact: true })
    .locator('xpath=ancestor::section[contains(@class,"settings-group")]');
  await accountRow.getByLabel('测试密码', { exact: true }).waitFor();
  await accountRow.getByLabel('测试账号', { exact: true }).fill('synthetic-user');
  await accountRow.getByLabel('测试密码', { exact: true }).fill('synthetic-account-password');
  const accountWritesBefore = writes.filter((write) => write.endsWith('/test-account')).length;
  await accountRow.getByRole('button', { name: '保存测试账号' }).click();
  await page.getByText(/测试账号已保存/).waitFor();
  assert.equal(
    writes.filter((write) => write.endsWith('/test-account')).length,
    accountWritesBefore + 1,
  );
  assert.equal(secrets.testUsername.configured, true);
  assert.equal(secrets.testPassword.configured, true);
  assert.equal(await accountRow.getByLabel('测试账号', { exact: true }).inputValue(), '');
  assert.equal(await accountRow.getByLabel('测试密码', { exact: true }).inputValue(), '');
  assert.equal((await page.locator('body').innerText()).includes('synthetic-user'), false);

  await openConfig('依赖检查');
  await page.getByRole('button', { name: '准备或重建镜像' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认准备镜像' }).click();
  await page.getByText('准备执行镜像完成').waitFor();
  await page.reload();
  await openConfig('依赖检查');
  await page.getByRole('heading', { name: '仓库与同步' }).waitFor();
  assert.equal(resumeCalls, 0);
  await page.getByRole('button', { name: '重新检查' }).click();
  await page.getByText('运行准备检查完成').waitFor();
  assert.equal(resumeCalls, 0);
  await page.getByRole('button', { name: '启用项目' }).click();
  await page.getByText('启用项目完成').waitFor();
  assert.equal(resumeCalls, 1);

  await page.goto(`${origin}/projects/${projects[0].projectId}/settings/general`);
  await page.getByRole('heading', { name: '基本资料', exact: true }).waitFor();
  const profileCells = await page.locator('.profile-grid > *').evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      return { height: box.height, width: box.width };
    }),
  );
  assert.equal(profileCells.length, 4);
  assert.ok(
    Math.max(...profileCells.map((cell) => cell.height)) -
      Math.min(...profileCells.map((cell) => cell.height)) <=
      1,
    JSON.stringify(profileCells),
  );
  assert.ok(
    Math.max(...profileCells.map((cell) => cell.width)) -
      Math.min(...profileCells.map((cell) => cell.width)) <=
      1,
  );

  await page.goto(`${origin}/projects/${projects[0].projectId}/overview`);
  await page
    .getByRole('heading', { name: '测试正在执行' })
    .waitFor({ timeout: 5_000 })
    .catch(async () => {
      throw new Error(
        `${await page.locator('body').innerText()}\n${apiRequests.slice(-12).join('\n')}`,
      );
    });
  assert.equal(await page.locator('.overview-hero .button').count(), 1);
  await openConfig('依赖检查');
  await page.getByRole('heading', { name: '仓库与同步' }).waitFor();
  assert.equal(await page.getByLabel('场景维护模式').count(), 0);
  await page.getByRole('button', { name: '同步场景与报告' }).click();
  await page.getByText(/同步场景与报告完成/).waitFor();
  await page.getByRole('button', { name: '准备或重建镜像' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '返回' }).click();
  readinessFailure = true;
  await page.reload();
  await openConfig('依赖检查');
  await page.getByText('Git 远程检查超时').waitFor();
  await page.getByRole('heading', { name: '仓库与同步' }).waitFor();
  readinessFailure = false;
  readinessGitTimeout = true;
  await page.reload();
  await openConfig('依赖检查');
  await page
    .getByRole('region', { name: '执行镜像', exact: true })
    .locator('p')
    .filter({ hasText: 'Git 远程检查超时，请检查仓库网络后重新检查' })
    .waitFor();
  readinessGitTimeout = false;

  await page.goto(`${origin}/projects/${projects[0].projectId}/settings/testing`);
  await page.getByText('设置暂时锁定').waitFor();
  assert.equal(await page.getByLabel('场景分支').isDisabled(), true);
  assert.ok(
    (await page.locator('.lock-notice').innerText()).includes(
      fixture.projectData[projects[0].projectId].runs[0].runId,
    ),
  );

  await page.goto(`${origin}/projects/${newProject.projectId}/settings/environment`);
  await page.getByLabel('环境备注（可选）').fill('有未保存修改的合成环境');
  await closeConfig();
  await page.getByRole('link', { name: '概览', exact: true }).click();
  await page.getByRole('dialog').getByText('当前页面的修改尚未保存。').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: '继续编辑' }).click();
  assert.match(page.url(), /\/settings\/environment$/);
  await page.getByRole('button', { name: '高级配置', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '放弃并切换' }).click();
  await page.getByRole('button', { name: '查看 / 修改运行环境', exact: true }).click();
  await page.getByLabel('环境备注（可选）').fill('重新填写的合成环境');
  holdConfiguration = true;
  const pendingWrite = page.waitForRequest(
    (request) =>
      request.method() === 'PUT' &&
      request.url().endsWith(`/api/projects/${newProject.projectId}/configuration`),
  );
  await page.getByRole('button', { name: '保存测试网址' }).click();
  await pendingWrite;
  await closeConfig();
  await page.getByRole('link', { name: '项目', exact: true }).click();
  assert.match(page.url(), /\/settings\/environment$/);
  releaseConfiguration();
  await page.getByText('项目配置已保存', { exact: true }).waitFor();
  assert.ok(writes.includes(`PUT /api/projects/${newProject.projectId}/configuration`));

  await page.goto(`${origin}/projects/${newProject.projectId}/test`);
  await page.getByRole('heading', { name: '发起测试' }).waitFor();
  await page.getByRole('button', { name: '纳入来源后测试' }).click();
  await page.getByLabel('测试要求').fill('验证合成来源变更');
  await page.getByLabel('来源 branch、tag 或 commit').fill('refs/heads/feat/synthetic');
  await page.getByLabel('我确认把该来源纳入当前项目场景测试分支后再测试').check();
  await page.getByRole('button', { name: '检查请求' }).click();
  const requestDialog = page.getByRole('dialog');
  await requestDialog.getByText('refs/heads/feat/synthetic').waitFor();
  await requestDialog.getByRole('button', { name: '确认进入队列' }).click();
  await page.getByText('测试请求已进入项目队列。').waitFor();
  assert.ok(writes.includes(`POST /api/projects/${newProject.projectId}/merge`));

  await page.goto(`${origin}/projects/${projects[1].projectId}/test`);
  await page.getByRole('heading', { name: '测试请求正在等待' }).waitFor();
  await page.getByText('项目已暂停', { exact: true }).waitFor();
  await page.getByLabel('项目内第 1 位').waitFor();

  const stopUrl = `POST /api/projects/${projects[1].projectId}/queue/2/stop`;
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole('button', { name: '取消排队', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByText(/后续队列仍可能继续/)
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      false,
    );
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
  }
  assert.equal(
    writes.filter((item) => item === stopUrl).length,
    0,
    'confirmation can be canceled with keyboard',
  );
  stopFailure = true;
  await page.getByRole('button', { name: '取消排队', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认停止', exact: true }).click();
  await page.getByRole('alert').getByText('合成停止冲突').waitFor();
  stopFailure = false;
  let releaseStop!: () => void;
  stopGate = new Promise<void>((resolve) => {
    releaseStop = resolve;
  });
  const writesBeforeStop = writes.filter((item) => item === stopUrl).length;
  await page.getByRole('dialog').getByRole('button', { name: '确认停止', exact: true }).dblclick();
  await page.getByRole('dialog').getByRole('button', { name: '正在提交…' }).waitFor();
  assert.equal(
    writes.filter((item) => item === stopUrl).length,
    writesBeforeStop + 1,
    'double click submits once',
  );
  await page.goBack();
  releaseStop();
  stopGate = null;
  await page.waitForTimeout(100);
  assert.equal(
    await page.getByText('停止请求已记录', { exact: true }).count(),
    0,
    'late stop response cannot change another page',
  );
  await page.goto(`${origin}/projects/${projects[1].projectId}/test`);
  await page.getByRole('button', { name: '取消排队', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认停止', exact: true }).click();
  await page.getByText('停止请求已记录', { exact: true }).waitFor();

  await page.goto(`${origin}/projects/${projects[0].projectId}/test`);
  await page.getByRole('heading', { name: '验证登录状态恢复与注册错误处理' }).waitFor();
  assert.equal(await page.locator('.run-stages > li').count(), 8);
  await page.getByText('3/8').waitFor();
  zeroProgressRun = true;
  await page.reload();
  await page.getByText('0/0').waitFor();
  await page.getByText('Agent 会话异常', { exact: true }).waitFor();
  await page.getByText('Agent 会话异常，等待 Harness 收敛').waitFor();
  zeroProgressRun = false;
  await page.reload();
  await page.getByText('3/8').waitFor();
  testPollingFailure = true;
  await page.getByText(/自动刷新失败.*合成轮询失败/).waitFor({ timeout: 5_000 });
  await page.getByText('3/8').waitFor();
  testPollingFailure = false;
  const readsBeforeLeaving = projectACurrentReads;
  await page.getByRole('link', { name: '概览', exact: true }).click();
  await page.waitForTimeout(2_200);
  assert.equal(projectACurrentReads, readsBeforeLeaving);

  completedRun = true;
  await page.goto(`${origin}/projects/${projects[0].projectId}/test`);
  await page.getByRole('heading', { name: '验证登录状态恢复与注册错误处理' }).waitFor();
  await page.getByText('刚刚完成').waitFor();
  await page.getByRole('button', { name: '发起新测试' }).waitFor();

  const fixtureRunId = fixture.projectData[projects[0].projectId].runs[0].runId;
  await page.goto(`${origin}/projects/${projects[0].projectId}/runs`);
  await page.getByRole('heading', { name: '测试记录' }).waitFor();
  await page.getByText('正式报告已发布').waitFor();
  await page.goto(`${origin}/projects/${projects[0].projectId}/runs/${fixtureRunId}`);
  await page.getByText('数据清理告警：合成清理告警。该告警不改写正式测试结论。').waitFor();
  const telemetry = page.getByRole('region', { name: '运行时间与模型用量' });
  await telemetry.getByText(/耗时 1 分 30 秒/).waitFor();
  await telemetry.getByText(/已结束会话的部分用量/).waitFor();
  await telemetry.getByText(/reviewer-audit.*输入 未知/).waitFor();
  await telemetry.getByText(/SDK 估价.*未知/).waitFor();
  await page.getByRole('button', { name: '重试归档', exact: true }).click();
  await page.getByText('归档重试已结束：completed').waitFor();
  await page.getByRole('button', { name: '重试归档', exact: true }).waitFor({ state: 'detached' });
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole('button', { name: '重新测试当前版本', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByText(/认领时固定当前场景分支提交/)
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      false,
    );
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
  }
  followupFailure = true;
  await page.getByRole('button', { name: '重新测试当前版本', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '创建新测试', exact: true }).click();
  await page.getByRole('dialog').getByRole('alert').getByText('合成重测冲突').waitFor();
  followupFailure = false;
  let releaseFollowup!: () => void;
  followupGate = new Promise<void>((resolve) => {
    releaseFollowup = resolve;
  });
  const retestsBefore = retestKeys.length;
  await page
    .getByRole('dialog')
    .getByRole('button', { name: '创建新测试', exact: true })
    .dblclick();
  await page.getByRole('dialog').getByRole('button', { name: '正在提交…' }).waitFor();
  assert.equal(retestKeys.length, retestsBefore + 1);
  assert.equal(retestKeys[0], retestKeys[1], 'ambiguous retry keeps the same request token');
  await page.goto(`${origin}/projects/${projects[1].projectId}/test`);
  releaseFollowup();
  followupGate = null;
  await page.waitForTimeout(100);
  assert.equal(await page.getByText(/已创建关联请求/).count(), 0);
  await page.goto(`${origin}/projects/${projects[0].projectId}/runs/${fixtureRunId}`);
  await page
    .getByRole('region', { name: '关联测试' })
    .getByText(/请求 #91/)
    .waitFor();
  await page
    .getByRole('region', { name: '关联测试' })
    .getByText(/新旧 target 尚不能比较/)
    .waitFor();
  await page.getByRole('link', { name: '审核', exact: true }).click();
  await page
    .locator('.detail-panel > header')
    .getByRole('heading', { name: '质量审核', exact: true })
    .waitFor();
  await page.getByRole('link', { name: '正式报告', exact: true }).click();
  await page.locator('.detail-panel > header').getByRole('heading', { name: '正式报告' }).waitFor();
  assert.equal(await page.locator('.markdown-view script').count(), 0);
  assert.equal(
    await page.evaluate(() => (window as Window & { __v07Xss?: boolean }).__v07Xss),
    undefined,
  );
  await page.getByRole('link', { name: '证据', exact: true }).click();
  await page.getByText('页面含可见表单值').waitFor();
  await page.getByAltText('证据 login.png').waitFor();
  await page.getByRole('link', { name: '技术信息', exact: true }).click();
  await page.getByText(projects[0].projectId, { exact: true }).waitFor();

  await page.goto(`${origin}/projects/${projects[0].projectId}/scenarios`);
  await page.getByRole('link', { name: /AUTH-LOGIN-001 · 登录状态恢复/ }).click();
  await page.getByRole('heading', { name: '场景定义' }).waitFor();
  assert.equal(await page.locator('.markdown-view script').count(), 0);
  assert.equal(
    await page.evaluate(() => (window as Window & { __v07Xss?: boolean }).__v07Xss),
    undefined,
  );

  await page.goto(`${origin}/projects/${projects[1].projectId}/runs/${fixtureRunId}`);
  await page.getByText('读取失败').waitFor();
  await page.goto(`${origin}/projects/${projects[1].projectId}/scenarios/AUTH-LOGIN-001`);
  await page.getByText('读取失败').waitFor();

  resourceInventoryFailure = true;
  await page.goto(`${origin}/system`);
  await page.getByRole('heading', { name: '系统状态' }).waitFor();
  await page.getByText('无法确认 Docker 资源归属').waitFor();
  assert.equal(await page.getByText(`sha256:${'d'.repeat(64)}`).count(), 0);
  resourceInventoryFailure = false;
  await page.getByRole('button', { name: '重试' }).click();
  await page.getByText('正在引用').waitFor();
  await page.getByRole('button', { name: '立即检查' }).last().click();
  assert.ok(writes.includes('POST /api/system/checks/oss'));
  await page.getByText('OSS 能力尚未提供', { exact: true }).waitFor();
  systemCheckFailure = true;
  await page.getByRole('button', { name: '立即检查' }).nth(1).click();
  await page
    .locator('.dependency-note')
    .filter({ hasText: /^检查执行失败，请查看服务日志并重试$/ })
    .waitFor();
  systemCheckFailure = false;

  await page.goto(`${origin}/settings/models`);
  await page.getByText(/全局执行配置已锁定，相关测试记录/).waitFor();
  assert.equal(await page.getByRole('button', { name: '保存本分组' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '模型注册' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '删除来源' }).first().isDisabled(), true);
  await page.goto(`${origin}/settings/object-storage`);
  assert.equal(await page.getByLabel('Endpoint', { exact: true }).isDisabled(), true);
  const lockedOssSecret = page.getByLabel('设置OSS Access Key ID');
  assert.equal(await lockedOssSecret.isEnabled(), true);
  await lockedOssSecret.fill('synthetic-locked-oss-id');
  assert.equal(
    await page.getByRole('button', { name: '保存', exact: true }).first().isEnabled(),
    true,
  );
  await lockedOssSecret.fill('');
  globalSettingsUnlocked = true;
  await page.goto(`${origin}/settings/models`);
  await page.getByRole('heading', { name: '模型配置', exact: true }).waitFor();
  await page.getByRole('heading', { name: '角色配置', exact: true }).waitFor();
  await page.getByRole('heading', { name: '测试组长', exact: true }).waitFor();
  assert.equal(await page.getByText(/已载入 .* 个已知模型/).count(), 0);
  assert.equal(await page.getByText('Thinking 自动选择', { exact: true }).count(), 0);
  assert.equal(await page.locator('datalist').count(), 0);
  assert.equal(
    await page.getByLabel(/质量审核员模型要求/).getAttribute('title'),
    '需要支持图像输入，用于审核截图证据。',
  );
  await page.locator('.model-capabilities .capability-icon').first().waitFor();
  assert.equal(await page.locator('.model-capabilities .capability-icon').count(), 7);
  const mainThinking = page.getByLabel('测试组长思考等级');
  const runnerThinking = page.getByLabel('测试工程师思考等级');
  const reviewerThinking = page.getByLabel('质量审核员思考等级');
  assert.equal((await mainThinking.textContent())?.trim(), 'low');
  assert.equal((await runnerThinking.textContent())?.trim(), 'low');
  assert.equal((await reviewerThinking.textContent())?.trim(), 'low');
  await mainThinking.click();
  assert.deepEqual(await page.getByRole('option').allTextContents(), ['off', 'low']);
  await page.getByRole('option', { name: 'off', exact: true }).click();
  const roleModels = [
    page.getByRole('combobox', { name: '测试组长模型' }),
    page.getByRole('combobox', { name: '测试工程师模型' }),
    page.getByRole('combobox', { name: '质量审核员模型' }),
  ];
  assert.equal(await roleModels[0].inputValue(), 'DeepSeek Flash');
  assert.equal(await roleModels[2].inputValue(), 'DeepSeek Vision');
  await roleModels[0].focus();
  await roleModels[0].press('ArrowDown');
  assert.equal(await page.getByRole('listbox').count(), 1);
  assert.equal(await page.getByRole('option').count(), 2);
  await roleModels[0].press('Escape');
  assert.equal(await page.getByRole('listbox').count(), 0);
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
      true,
    );
  }
  await page.getByRole('button', { name: '模型注册' }).click();
  assert.equal(await page.getByRole('button', { name: '删除来源' }).count(), 2);
  await page.getByRole('button', { name: '删除来源' }).last().click();
  await page.getByRole('dialog').getByRole('button', { name: '确认删除' }).click();
  await page.getByText('未保存的模型来源已移除', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '删除来源' }).count(), 1);
  await page.getByRole('button', { name: '保存本分组' }).click();
  await page.getByText('配置已保存', { exact: true }).waitFor();
  assert.ok(writes.includes('PUT /api/deployment'));
  assert.equal(deploymentConfiguration.agents.main.thinking, 'off');
  await page.goto(`${origin}/settings/object-storage`);
  assert.equal(await page.getByRole('link', { name: '全局凭据', exact: true }).count(), 0);
  assert.equal((await page.locator('body').innerText()).includes('GitHub Token'), false);
  assert.equal((await page.locator('body').innerText()).includes('测试账号'), false);
  assert.equal((await page.locator('body').innerText()).includes('新值（不会回显）'), false);
  const connectionHeading = await page.getByRole('heading', { name: '连接信息' }).boundingBox();
  const credentialHeading = await page.getByRole('heading', { name: '访问凭据' }).boundingBox();
  const advancedHeading = await page.getByRole('heading', { name: '高级选项' }).boundingBox();
  assert.ok(connectionHeading && credentialHeading && advancedHeading);
  assert.ok(connectionHeading.y < credentialHeading.y && credentialHeading.y < advancedHeading.y);
  assert.match(
    (await page.getByLabel(/Endpoint说明/).getAttribute('title')) ?? '',
    /省略协议时自动使用 HTTPS/,
  );
  const endpoint = page.getByLabel('Endpoint', { exact: true });
  await endpoint.fill('oss.example.test');
  await endpoint.press('Tab');
  assert.equal(await endpoint.inputValue(), 'https://oss.example.test');
  await page.getByRole('button', { name: '保存本分组' }).click();
  await page.getByText('配置已保存', { exact: true }).waitFor();
  assert.equal(deploymentConfiguration.oss.endpoint, 'https://oss.example.test');
  await page.getByLabel('设置OSS Access Key ID').fill('synthetic-oss-id');
  await page.getByRole('button', { name: '保存', exact: true }).nth(0).click();
  await page.getByText('凭据已更新', { exact: true }).waitFor();
  await page.getByLabel('设置OSS Access Key Secret').fill('synthetic-oss-key');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('凭据已更新', { exact: true }).waitFor();
  assert.ok(writes.includes('PUT /api/deployment/secrets/ossAccessKeyId'));
  assert.ok(writes.includes('PUT /api/deployment/secrets/ossAccessKeySecret'));
  assert.equal((await page.locator('body').innerText()).includes('synthetic-oss-id'), false);
  assert.equal((await page.locator('body').innerText()).includes('synthetic-oss-key'), false);

  await page.goto(`${origin}/account`);
  await page.getByLabel('管理员显示名称').fill('罗网管理员');
  await page.getByRole('button', { name: '保存显示名称' }).click();
  await page.getByText('显示名称已更新为“罗网管理员”。').waitFor();

  holdWorkspace = true;
  const delayedRequest = page.waitForRequest((request) => request.url().endsWith('/api/workspace'));
  await page.getByRole('link', { name: '总览', exact: true }).click();
  await delayedRequest;
  await page.getByRole('link', { name: '系统状态', exact: true }).click();
  await page.getByRole('heading', { name: '系统状态' }).waitFor();
  releaseWorkspace();
  await page.waitForTimeout(100);
  assert.equal(await page.getByText('Runner 执行').count(), 0);

  const responsivePaths = [
    '/workspace',
    `/projects/new?projectId=${newProject.projectId}`,
    `/projects/${projects[0].projectId}/overview`,
    `/projects/${projects[0].projectId}/readiness`,
    `/projects/${newProject.projectId}/settings/execution`,
    `/projects/${newProject.projectId}/settings/credentials`,
    `/projects/${newProject.projectId}/settings/automation`,
    `/projects/${newProject.projectId}/settings/files`,
    `/projects/${projects[0].projectId}/test`,
    `/projects/${projects[0].projectId}/runs`,
    `/projects/${projects[0].projectId}/runs/${fixtureRunId}/evidence`,
    `/projects/${projects[0].projectId}/scenarios/AUTH-LOGIN-001`,
    '/system',
    '/settings/models',
    '/settings/object-storage',
    '/account',
  ];
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of responsivePaths) {
      await page.goto(`${origin}${path}`);
      await page
        .locator('h1')
        .waitFor()
        .catch(() => {
          throw new Error(`Missing page heading at ${path}: ${pageErrors.join('; ')}`);
        });
      if (path.endsWith('/settings/execution')) {
        await page.getByRole('combobox', { name: '执行服务器', exact: true }).waitFor();
        await page.getByText('运行参数（高级）', { exact: true }).click();
        await page.getByText('浏览器额外来源', { exact: true }).first().click();
        const saveOrigins = await page
          .getByRole('button', { name: '保存额外来源', exact: true })
          .boundingBox();
        assert.ok(
          saveOrigins && saveOrigins.height < 70,
          'save button must not stretch with its textarea',
        );
      } else if (path.endsWith('/settings/credentials')) {
        await page
          .getByRole('region', { name: '测试账号', exact: true })
          .getByLabel('测试账号', { exact: true })
          .waitFor();
        await page.getByText('测试后清理（可选）', { exact: true }).click();
        await page.getByLabel('清理接口 Token', { exact: true }).waitFor();
      } else if (path.endsWith('/settings/automation')) {
        await page.getByRole('switch', { name: '启用定时检查' }).waitFor();
      } else if (path.endsWith('/settings/files')) {
        await page.locator('.file-upload').waitFor();
      }
      await page.addStyleTag({ content: 'html { overflow-y: scroll; scrollbar-gutter: stable; }' });
      assert.ok(
        await page.evaluate(() => document.documentElement.clientWidth < window.innerWidth),
        'vertical scrollbar must consume layout width',
      );
      const dimensions = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.equal(
        dimensions.scrollWidth,
        dimensions.clientWidth,
        `overflow at ${width}px: ${path}`,
      );
      assert.equal(await page.locator('h1').count(), 1, `expected one h1 at ${path}`);
    }
  }

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 768,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
    screenWidth: 1536,
    screenHeight: 1800,
  });
  await page.goto(`${origin}/settings/models`);
  await page.getByRole('heading', { name: '全局设置' }).waitFor();
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent?.trim()),
    '跳到主要内容',
  );
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle),
    'solid',
  );
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'main-content');
  assert.equal(await page.evaluate(() => window.devicePixelRatio), 2);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth === document.documentElement.clientWidth,
    ),
    true,
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedMotion = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.animationDuration = '10s';
    probe.style.transitionDuration = '10s';
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const result = { animation: style.animationDuration, transition: style.transitionDuration };
    probe.remove();
    return result;
  });
  assert.ok(['0.01ms', '1e-05s'].includes(reducedMotion.animation));
  assert.ok(['0.01ms', '1e-05s'].includes(reducedMotion.transition));
  await cdp.detach();

  await page.goto(`${origin}/projects`);
  const deleteButton = page
    .locator('.project-directory > li')
    .filter({ hasText: projects[0].displayName })
    .getByRole('button', { name: '删除', exact: true });
  const deletionRequest = `DELETE /api/projects/${projects[0].projectId}`;
  assert.equal(
    await deleteButton.evaluate((element) => {
      const style = getComputedStyle(element);
      return style.color !== style.backgroundColor;
    }),
    true,
  );
  const beforeDelete = writes.filter((write) => write === deletionRequest).length;
  await deleteButton.click();
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(writes.filter((write) => write === deletionRequest).length, beforeDelete);
  assert.equal(await deleteButton.evaluate((element) => element === document.activeElement), true);
  await deleteButton.click();
  await page.getByRole('dialog').getByRole('button', { name: '删除项目', exact: true }).click();
  await page.getByText('项目仍有待处理任务，请先停止测试并完成归档', { exact: true }).waitFor();
  assert.equal(await deleteButton.count(), 1);
  deletionBlocked = false;
  await deleteButton.click();
  await page.getByRole('dialog').getByRole('button', { name: '删除项目', exact: true }).click();
  await page.getByText('项目已删除', { exact: true }).waitFor();
  await deleteButton.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.project-directory > li').count(), 1);

  await page.goto(`${origin}/account`);
  await page.getByLabel('当前密码').fill('current-password');
  await page.getByLabel('新密码', { exact: true }).fill('new-password-123');
  await page.getByLabel('确认新密码').fill('different-password');
  await page.getByRole('button', { name: '更新密码并退出' }).click();
  await page.getByText('两次输入的新密码不一致').waitFor();
  await page.getByLabel('确认新密码').fill('new-password-123');
  await page.getByLabel('当前密码').fill('incorrect-current-password');
  await page.getByRole('button', { name: '更新密码并退出' }).click();
  await page.locator('.app-message').filter({ hasText: '当前管理员密码不正确' }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/account');
  assert.equal(await page.getByText('登录已过期，请重新登录', { exact: true }).count(), 0);
  await page.getByLabel('当前密码').fill('current-password');
  await page.getByRole('button', { name: '更新密码并退出' }).click();
  await page.getByRole('heading', { name: '管理员登录' }).waitFor();
  await page
    .locator('.app-message-success')
    .filter({ hasText: '密码已更新，请重新登录' })
    .waitFor();
  assert.equal(await page.locator('.login-panel .notice-error').count(), 0);
  assert.ok(writes.includes('POST /api/auth/password'));

  assert.deepEqual(pageErrors, []);
} finally {
  await browser.close();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}

function readiness() {
  const status = ready ? ('ok' as const) : ('not_checked' as const);
  return {
    status: ready ? ('ready' as const) : ('not_checked' as const),
    checkedAt: ready ? fixture.now : null,
    staleReason: null,
    checks: [
      {
        id: 'repository',
        label: '仓库身份',
        status,
        message: ready ? '通过' : '尚未检查',
        checkedAt: ready ? fixture.now : null,
      },
      {
        id: 'environment',
        label: '非生产环境',
        status,
        message: ready ? '通过' : '尚未检查',
        checkedAt: ready ? fixture.now : null,
      },
      {
        id: 'credentials',
        label: '测试凭据',
        status,
        message: ready ? '通过' : '尚未检查',
        checkedAt: ready ? fixture.now : null,
      },
      {
        id: 'image',
        label: '执行镜像',
        status,
        message: ready ? '通过' : '尚未检查',
        checkedAt: ready ? fixture.now : null,
      },
    ],
  };
}
