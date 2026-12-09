import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  PreparationQuestion,
  PreparationExchange,
  PreparationAnswer,
} from '../../src/shared/preparation-dialogue.js';
import type { AssistantProposal, AssistantChange } from '../../src/shared/assistant-fields.js';
import { createV07ConsoleFixture } from './fixtures/v07-console-fixture.js';

// Synthetic transport/model results only. Never connects to a real Provider, repository or Docker.
const fixture = createV07ConsoleFixture(),
  projects = fixture.projects;
const root = resolve('dist/web'),
  evidence = resolve(
    process.env.CATCHNET_ASSISTANT_EVIDENCE ?? '.cynos/unified-assistant-evidence',
  );
const model = {
  provider: 'synthetic',
  id: 'synthetic-reasoning',
  name: 'Synthetic Reasoning',
  reasoning: true,
  input: ['text'],
  thinkingLevels: ['off', 'low', 'high'],
  available: true,
};
let deployment = {
  provider: 'synthetic',
  providerBaseUrl: 'https://synthetic.example.test',
  modelProviders: [
    {
      id: 'default',
      name: 'Synthetic',
      provider: 'synthetic',
      baseUrl: 'https://synthetic.example.test',
      verifiedAt: fixture.now,
      models: [model, { ...model, id: 'synthetic-main', name: 'Synthetic Main' }],
    },
  ],
  agents: {
    assistant: { model: '', thinking: 'max' },
    main: { model: 'synthetic-main', thinking: 'low' },
    runner: { model: 'synthetic-runner', thinking: 'off' },
    reviewer: { model: 'synthetic-reviewer', thinking: 'low' },
  },
  local: { repoDir: '/repo', reportDir: '/reports', retentionDays: 1 },
  mcp: { enabled: false, browser: 'chromium', headless: true, timeoutMs: 30000 },
  oss: {
    endpoint: '',
    region: '',
    bucket: '',
    publicBaseUrl: '',
    accessMode: 'private',
    objectPrefix: '',
  },
};
const projectConfiguration = {
  language: 'zh-CN',
  scenarioBranch: 'scenario-testing',
  scenarioMode: 'review-all',
  scenarioLabels: [],
  pollIntervalSeconds: 300,
  cron: '',
  triggerOnCommit: false,
  environmentDescription: '合成环境',
  baseUrl: '',
  externalDatabase: '',
  testDataCleanupUrl: '',
  executionDockerfile: '',
  runtimeMode: 'repository-only',
  startType: 'single-container',
  runtime: {
    workingDirectory: '.',
    prepareCommand: [],
    startCommand: [],
    servicePort: null,
    healthPath: '/',
    healthTimeoutSeconds: 120,
    composeFile: '',
    composeServices: [],
    applicationService: '',
    commandService: '',
  },
  generatedDefinition: null,
  scheduleIntervalSeconds: 0,
  browserAllowedOrigins: [],
};
type SyntheticTask = {
  id: string;
  status: string;
  draft: null;
  targetCommit: string | null;
  requirements?: string;
  attachments: [];
  conversation: PreparationExchange[];
  startedAt: string;
  model: string;
  thinking: string;
  progressStage: string;
  activity: string;
  summary: string;
  questions: PreparationQuestion[];
  stale: boolean;
  reviewState: string;
  error?: string;
  proposal?: AssistantProposal;
};
type Body = Partial<typeof deployment> & {
  requirements?: string;
  answers?: PreparationAnswer[];
  revision?: string;
  proposal?: { reason: string; impact: string; changes: AssistantChange[] };
};
const tasks = new Map<string, SyntheticTask>();
const ticks = new Map<string, number>();
let modelStarts = 0,
  saves = 0,
  probes = 0,
  failSave = true,
  hold = false,
  stopFail = true;
const writes: string[] = [];
function makeTask(scope: string, body: Body) {
  modelStarts++;
  const previous = tasks.get(scope),
    task: SyntheticTask = {
      id: randomUUID(),
      status: 'running',
      draft: null,
      targetCommit: scope === 'global' ? null : 'a'.repeat(40),
      requirements: body.requirements,
      attachments: [],
      conversation: [
        ...(previous?.conversation ?? []),
        ...(previous
          ? [
              {
                taskId: previous.id,
                at: fixture.now,
                requirements: previous.requirements ?? '',
                summary: previous.summary ?? '',
                questions: previous.questions ?? [],
                answers: body.answers ?? [],
                proposal: previous.proposal,
              },
            ]
          : []),
      ],
      startedAt: new Date().toISOString(),
      model: 'synthetic-assistant',
      thinking: 'high',
      progressStage: 'configuration',
      activity: '合成进度',
      summary: '',
      questions: [],
      stale: false,
      reviewState: 'pending',
    };
  tasks.set(scope, task);
  ticks.set(scope, 0);
  return task;
}
function task(scope: string) {
  const t = tasks.get(scope);
  if (t?.status === 'running' && !hold) {
    ticks.set(scope, (ticks.get(scope) ?? 0) + 1);
    if (ticks.get(scope)! > 1) {
      t.status = 'needs_input';
      t.summary =
        scope === 'global'
          ? '合成建议：只修改当前需要的设置。'
          : '合成项目建议：先确定测试触发需求。';
      t.questions = [
        {
          id: 'business-' + t.id,
          kind: 'single',
          prompt: '希望怎样保留历史？',
          reason: '这是合成问答，不代表真实模型效果',
          options: ['保持短期', '改为长期'],
        },
        {
          id: 'fields-' + t.id,
          kind: 'action',
          prompt: '只填写必要字段',
          reason: '不展示整组表单',
          action: scope === 'global' ? 'local-data' : 'automation',
          fields:
            scope === 'global'
              ? ['local.retentionDays']
              : ['triggerOnCommit', 'scheduleIntervalSeconds'],
        },
      ];
      if (scope !== 'global')
        t.questions.push({
          id: 'initialize-' + t.id,
          kind: 'action',
          prompt: '初始化长期场景',
          reason: '交给现有测试团队，不从聊天直接发布场景或报告',
          action: 'initialize-scenarios',
        });
    }
  }
  return t ?? null;
}
const configuredSources = new Set(['default']);
let failAssistantSelection = true;
let failSourceRead = false;
let failSelectedProbe = true;
const probedModels: string[] = [];
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname,
    method = request.method ?? 'GET';
  const json = (value: unknown, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  };
  let body: Body = {};
  if (method !== 'GET') {
    const parts = [];
    for await (const part of request) parts.push(part);
    if (parts.length) body = JSON.parse(Buffer.concat(parts).toString());
    writes.push(`${method} ${path}`);
  }
  if (path === '/api/assistant/status') {
    const stage = !deployment.modelProviders.length
      ? 'service'
      : !configuredSources.size
        ? 'credentials'
        : !deployment.agents.assistant.model
          ? 'model'
          : 'ready';
    return json({
      configured: stage === 'ready',
      stage,
      title: stage === 'model' ? '只差一个助手模型' : '先连接你的 AI 服务',
      message: stage === 'model' ? '模型服务已配置，选择助手模型即可。' : '连接自己的模型服务。',
      actionLabel: stage === 'model' ? '选择助手模型' : '连接 AI 服务',
    });
  }
  if (path === '/api/account') return json({ profile: { displayName: '合成管理员' } });
  if (path === '/api/workspace') return json({ ...fixture.workspace, activeRuns: [] });
  if (path === '/api/deployment') {
    if (method === 'PUT') {
      if (body.agents?.assistant?.model && failAssistantSelection) {
        failAssistantSelection = false;
        return json({ error: { message: '合成助手模型保存失败' } }, 503);
      }
      deployment = { ...deployment, ...body, agents: { ...deployment.agents, ...body.agents } };
      return json({ configuration: deployment });
    }
    return json({
      configuration: deployment,
      secrets: {
        providerApiKey: { configured: true },
        ossAccessKeyId: { configured: false },
        ossAccessKeySecret: { configured: false },
      },
      providerSecrets: Object.fromEntries(
        [...configuredSources].map((id) => [id, { configured: true, masked: '••••' }]),
      ),
    });
  }
  if (path === '/api/provider/providers')
    return json({
      providers: [
        { id: 'synthetic', name: 'Synthetic', baseUrl: 'https://synthetic.example.test' },
      ],
    });
  if (path === '/api/provider/models') return json({ models: [model] });
  if (path.startsWith('/api/provider/sources/') && path.endsWith('/secret')) {
    const id = decodeURIComponent(path.split('/')[4]);
    configuredSources.add(id);
    const source = deployment.modelProviders.find((item) => item.id === id);
    if (source) {
      source.verifiedAt = null;
      source.models = [];
    }
    return json({ configuration: deployment });
  }
  if (path.endsWith('/catalog')) {
    if (failSourceRead) return json({ error: { message: '合成模型目录读取失败' } }, 502);
    const source = deployment.modelProviders.find(
      (item) => item.id === decodeURIComponent(path.split('/')[4]),
    );
    if (!source) return json({ error: { message: '来源不存在' } }, 404);
    return json({
      sourceId: source.id,
      provider: source.provider,
      baseUrl: source.baseUrl,
      provenance: 'sdk-catalog',
      modelInvoked: false,
      models: [model, { ...model, id: 'synthetic-main', name: 'Synthetic Main' }],
    });
  }
  if (path.endsWith('/verify')) {
    if (!body.modelId)
      return json(
        { error: { code: 'PROBE_MODEL_REQUIRED', message: '请先选择要验证的模型' } },
        400,
      );
    probes++;
    probedModels.push(body.modelId);
    if (failSelectedProbe) {
      failSelectedProbe = false;
      return json(
        {
          error: {
            code: 'AUTHENTICATION_FAILED',
            message: '所选模型身份验证失败（HTTP 401，上游错误码 1000）',
          },
        },
        502,
      );
    }
    const source = deployment.modelProviders.find(
      (s) => s.id === decodeURIComponent(path.split('/')[4]),
    );
    if (source) {
      source.verifiedAt = fixture.now;
      source.models = [model, { ...model, id: 'synthetic-main', name: 'Synthetic Main' }];
    }
    return json({ configuration: deployment, models: [model] });
  }
  if (path === '/api/connection-resources')
    return json({ githubCredentials: [], executionServers: [] });
  if (path === '/api/assistant/fields')
    return json({
      revision: 'synthetic-revision',
      values: { 'local.retentionDays': deployment.local.retentionDays },
    });
  const project = projects.find((p) => path.startsWith(`/api/projects/${p.projectId}`));
  if (project) {
    const suffix = path.slice(`/api/projects/${project.projectId}`.length);
    if (suffix === '')
      return json({
        project,
        configuration: projectConfiguration,
        resources: { githubCredentialId: null, executionServerId: null },
        secrets: {
          gitToken: { configured: false },
          testUsername: { configured: false },
          testPassword: { configured: false },
          testDataCleanupToken: { configured: false },
        },
        managedFiles: [],
      });
    if (suffix === '/queue') return json({ queue: [] });
    if (suffix === '/runs/current') return json({ run: null });
    if (suffix === '/environment-validation') return json({ task: null });
    if (suffix === '/readiness/status')
      return json({ readiness: fixture.projectData[project.projectId].readiness });
    if (suffix === '/assistant-fields')
      return json({
        revision: 'synthetic-revision',
        values: {
          triggerOnCommit: projectConfiguration.triggerOnCommit,
          scheduleIntervalSeconds: projectConfiguration.scheduleIntervalSeconds,
        },
      });
  }
  const prefix = path.startsWith('/api/assistant/global')
    ? '/api/assistant/global'
    : project
      ? `/api/projects/${project.projectId}/environment-generation`
      : null;
  if (prefix && path.startsWith(prefix)) {
    const scope = prefix === '/api/assistant/global' ? 'global' : project!.projectId,
      suffix = path.slice(prefix.length);
    if (method === 'GET') return json({ task: task(scope) });
    if (method === 'DELETE') {
      if (stopFail) {
        stopFail = false;
        return json({ error: { message: '合成停止失败，请重试' } }, 503);
      }
      const t = tasks.get(scope);
      t.status = 'cancelled';
      t.error = '合成分析已停止';
      return json({ task: t });
    }
    if (suffix === '' || suffix.endsWith('/reply'))
      return json({ task: makeTask(scope, body) }, 202);
    if (suffix.endsWith('/proposal')) {
      const t = tasks.get(scope),
        p = body.proposal!;
      t.proposal = {
        ...p,
        id: randomUUID(),
        scope: scope === 'global' ? { kind: 'global' } : { kind: 'project', projectId: scope },
        revision: body.revision,
        status: 'pending',
        createdAt: fixture.now,
        changes: p.changes.map((c) => ({
          ...c,
          label:
            c.field === 'local.retentionDays'
              ? '本地数据保留天数'
              : c.field === 'triggerOnCommit'
                ? '新提交时检查并安排测试'
                : '定时检查间隔',
          current:
            scope === 'global'
              ? deployment.local.retentionDays
              : projectConfiguration[c.field as keyof typeof projectConfiguration],
        })),
      };
      return json({ task: t });
    }
    if (suffix.endsWith('/save')) {
      if (failSave) {
        failSave = false;
        return json({ error: { message: '合成保存失败，字段未丢失' } }, 400);
      }
      const t = tasks.get(scope);
      t.proposal.status = 'saved';
      t.proposal.receipt = '合成系统回执：设置已保存，未验证。';
      for (const c of t.proposal.changes)
        if (scope === 'global') deployment.local.retentionDays = c.value;
        else Object.assign(projectConfiguration, { [c.field]: c.value });
      t.stale = true;
      saves++;
      return json({ task: t });
    }
  }
  if (path in fixture.getResponses) return json(fixture.getResponses[path]);
  if (path.startsWith('/api/')) return json({ error: { message: '合成接口不存在' } }, 404);
  const candidate = resolve(root, path.slice(1) || 'index.html');
  if (!candidate.startsWith(root + sep) && candidate !== root) {
    response.writeHead(403).end();
    return;
  }
  let file = candidate;
  try {
    await readFile(file);
  } catch {
    file = resolve(root, 'index.html');
  }
  const mime: Record<string, string> = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
  };
  response
    .writeHead(200, { 'content-type': mime[extname(file)] ?? 'text/html' })
    .end(await readFile(file));
});
const preview = process.env.CATCHNET_ASSISTANT_PREVIEW_ONLY === '1';
await new Promise<void>((done) => server.listen(preview ? 4317 : 0, '0.0.0.0', done));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
if (preview) {
  console.log(`Synthetic assistant preview listening at ${origin}`);
} else {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  await mkdir(evidence, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${origin}/workspace`);
    await page.getByRole('button', { name: '打开罗网助手' }).waitFor();
    assert.equal(modelStarts, 0);
    assert.equal(probes, 0);
    await page.getByText('只差一个助手模型', { exact: true }).waitFor();
    assert.ok((await page.locator('.assistant-launcher-character').boundingBox())!.height >= 160);
    await page.screenshot({ path: resolve(evidence, 'synthetic-character-launcher-1440.png') });
    assert.equal(await page.locator('.assistant-launcher-copy').count(), 0);
    assert.equal(await page.getByRole('button', { name: '收起人物形象' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '展开人物形象' }).count(), 0);
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    await page.getByRole('heading', { name: '选一个模型，就能开始对话', exact: true }).waitFor();
    assert.equal(
      await page.locator('.assistant-connection-setup .model-settings-sections').count(),
      0,
    );
    assert.equal(await page.getByRole('button', { name: '保存本分组', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '删除来源', exact: true }).count(), 0);
    const manual = await page.getByRole('link', { name: /手动设置/ }).boundingBox();
    const heading = await page
      .getByRole('heading', { name: '选一个模型，就能开始对话', exact: true })
      .boundingBox();
    assert.ok(manual && heading && manual.y < heading.y);
    await page.screenshot({ path: resolve(evidence, 'synthetic-model-only-setup-1440.png') });
    assert.equal(modelStarts, 0);
    await page
      .getByRole('button', { name: '沿用测试组长的模型：Synthetic Main', exact: true })
      .click();
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLInputElement>('input[aria-label="罗网助手模型"]')?.value ===
        'Synthetic Main',
    );
    assert.equal(
      await page.getByRole('combobox', { name: '罗网助手模型', exact: true }).inputValue(),
      'Synthetic Main',
    );
    assert.equal(deployment.agents.assistant.model, '');
    assert.equal(deployment.agents.main.model, 'synthetic-main');
    await page.getByRole('combobox', { name: '罗网助手模型', exact: true }).click();
    await page
      .getByRole('option', { name: /Synthetic Reasoning/ })
      .first()
      .click();
    await page.getByRole('button', { name: '确认，开始对话', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成助手模型保存失败' }).first().waitFor();
    assert.equal(
      await page.getByRole('combobox', { name: '罗网助手模型', exact: true }).inputValue(),
      'Synthetic Reasoning',
    );
    assert.equal(deployment.agents.assistant.model, '');
    await page.getByRole('button', { name: '确认，开始对话', exact: true }).click();
    await page.getByRole('heading', { name: '一起把罗网准备好' }).waitFor();
    assert.equal(modelStarts, 0);
    assert.equal(probes, 0);
    assert.equal(deployment.agents.main.model, 'synthetic-main');
    assert.equal(
      await page.getByRole('button', { name: '关闭助手', exact: true }).isVisible(),
      true,
    );
    assert.equal(await page.locator('.assistant-panel-heading h2').count(), 0);
    assert.equal(await page.getByText('建议、保存与执行分别确认', { exact: true }).count(), 0);
    await page.screenshot({ path: resolve(evidence, 'synthetic-global-welcome-1440.png') });
    await page.getByRole('button', { name: '检查现有设置', exact: true }).click();
    await page.getByRole('group', { name: '希望怎样保留历史？' }).waitFor();
    assert.equal(modelStarts, 1);
    await page.getByLabel('本地数据保留天数', { exact: true }).fill('7');
    await page.getByRole('button', { name: '预览设置变更', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).waitFor();
    assert.equal(saves, 0);
    assert.equal(deployment.local.retentionDays, 1);
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成保存失败' }).first().waitFor();
    assert.equal(await page.getByLabel('本地数据保留天数', { exact: true }).inputValue(), '7');
    assert.equal(saves, 0);
    await page.screenshot({ path: resolve(evidence, 'synthetic-save-failure-1440.png') });
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '保存设置', exact: true }).click();
    await page
      .getByText(/操作记录：/)
      .first()
      .waitFor();
    assert.equal(saves, 1);
    assert.equal(modelStarts, 1);
    await page.getByRole('button', { name: '关闭助手', exact: true }).click();
    await page.getByRole('button', { name: '打开罗网助手' }).waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: '打开罗网助手' })
        .evaluate((n) => n === document.activeElement),
      true,
    );
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    await page.getByText('合成建议：只修改当前需要的设置。', { exact: true }).waitFor();
    assert.equal(modelStarts, 1);
    await page.getByLabel('给罗网发送消息', { exact: true }).fill('未发送内容');
    await page.getByRole('button', { name: '关闭助手' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '继续编辑', exact: true }).click();
    assert.equal(
      await page.getByLabel('给罗网发送消息', { exact: true }).inputValue(),
      '未发送内容',
    );
    await page.getByLabel('给罗网发送消息', { exact: true }).fill('');
    await page.getByRole('button', { name: '关闭助手' }).click();
    await page.goto(`${origin}/projects/${projects[0].projectId}/settings`);
    await page.getByRole('button', { name: '分析项目', exact: true }).waitFor();
    await page.getByLabel('给罗网发送消息', { exact: true }).fill('同一份项目草稿');
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    await page.getByRole('complementary', { name: '罗网助手' }).waitFor();
    assert.equal(
      await page.getByLabel('给罗网发送消息', { exact: true }).inputValue(),
      '同一份项目草稿',
    );
    assert.equal(await page.getByLabel('给罗网发送消息', { exact: true }).count(), 1);
    await page.getByRole('button', { name: '展开到项目工作区' }).click();
    await page.getByRole('button', { name: '打开罗网助手' }).waitFor();
    assert.equal(
      await page.getByLabel('给罗网发送消息', { exact: true }).inputValue(),
      '同一份项目草稿',
    );
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    await page.getByLabel('给罗网发送消息', { exact: true }).fill('');
    await page.getByRole('button', { name: '关闭助手' }).click();
    await page.getByRole('button', { name: '分析项目', exact: true }).click();
    await page.getByRole('button', { name: '准备测试场景', exact: true }).click();
    await page.getByLabel('首次初始化测试', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('首次初始化测试', { exact: true }).isChecked(), true);
    assert.equal(
      writes.some((write) => write.endsWith('/runs') || write.endsWith('/merge')),
      false,
    );
    await page.goto(`${origin}/settings/models`);
    await page.getByRole('heading', { name: '测试组长', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '罗网助手', exact: true }).count(), 1);
    await page.setViewportSize({ width: 768, height: 900 });
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    await page.getByRole('dialog', { name: '罗网助手', exact: true }).waitFor();
    await page.getByRole('region', { name: '全站助手对话', exact: true }).waitFor();
    await page.getByRole('button', { name: '发送', exact: true }).press('Tab');
    assert.equal(
      await page
        .getByRole('link', { name: /手动设置/ })
        .evaluate((n) => n === document.activeElement),
      true,
    );
    await page.screenshot({ path: resolve(evidence, 'synthetic-global-panel-768.png') });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
      true,
    );
    await page.getByRole('button', { name: '关闭助手' }).press('Escape');
    await page.getByRole('button', { name: '打开罗网助手' }).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    hold = true;
    await page.getByLabel('给罗网发送消息', { exact: true }).fill('合成停止与重连');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByRole('dialog', { name: '罗网助手正在分析', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(
      await page.getByRole('dialog', { name: '罗网助手正在分析', exact: true }).count(),
      1,
    );
    await page.getByRole('button', { name: '停止分析', exact: true }).click();
    await page.getByText('合成停止失败，请重试', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: '停止分析', exact: true }).click();
    await page.getByText('合成分析已停止', { exact: true }).first().waitFor();
    hold = false;
    assert.equal(probes, 0);
    deployment = {
      ...deployment,
      agents: { ...deployment.agents, assistant: { model: '', thinking: 'max' } },
    };
    configuredSources.clear();
    await page.goto(`${origin}/workspace`);
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    await page.getByRole('heading', { name: '补充模型服务凭据', exact: true }).waitFor();
    await page.getByLabel('助手服务 API Key', { exact: true }).waitFor();
    assert.equal(
      await page.getByRole('combobox', { name: '助手 AI 服务', exact: true }).count(),
      0,
    );
    deployment = { ...deployment, modelProviders: [] };
    await page.goto(`${origin}/workspace`);
    await page.getByText('先连接你的 AI 服务', { exact: true }).waitFor();
    await page.getByRole('button', { name: '打开罗网助手' }).click();
    await page.getByRole('combobox', { name: '助手 AI 服务', exact: true }).waitFor();
    await page.screenshot({ path: resolve(evidence, 'synthetic-empty-setup-1440.png') });
    await page.getByRole('combobox', { name: '助手 AI 服务', exact: true }).click();
    await page.getByRole('option', { name: 'Synthetic', exact: true }).click();
    await page.getByLabel('助手服务 API Key', { exact: true }).fill('synthetic-not-a-real-key');
    failSourceRead = true;
    await page.getByRole('button', { name: '保存服务，选择模型', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成模型目录读取失败' }).first().waitFor();
    assert.equal(probes, 0);
    assert.equal(deployment.modelProviders.length, 1);
    assert.equal(configuredSources.size, 1);
    assert.equal(deployment.agents.assistant.model, '');
    failSourceRead = false;
    await page.getByRole('button', { name: '重新读取候选模型', exact: true }).click();
    await page.getByRole('heading', { name: '选一个模型，就能开始对话', exact: true }).waitFor();
    assert.equal(probes, 0);
    await page
      .getByRole('button', { name: '沿用测试组长的模型：Synthetic Main', exact: true })
      .click();
    await page.getByRole('button', { name: '验证所选模型（可选）', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '验证所选模型', exact: true })
      .click();
    await page.getByRole('alert').filter({ hasText: 'HTTP 401' }).first().waitFor();
    assert.deepEqual(probedModels, ['synthetic-main']);
    assert.equal(probes, 1);
    assert.equal(
      await page.getByRole('combobox', { name: '罗网助手模型', exact: true }).inputValue(),
      'Synthetic Main',
    );
    await page.getByLabel('助手服务 API Key', { exact: true }).waitFor();
    await page.screenshot({
      path: resolve(evidence, 'synthetic-selected-model-auth-failure-1440.png'),
    });
    await page.getByLabel('助手服务 API Key', { exact: true }).fill('replacement-synthetic-key');
    await page.getByRole('button', { name: '保存新凭据', exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLInputElement>('input[aria-label="罗网助手模型"]')?.value ===
        'Synthetic Main',
    );
    assert.equal(probes, 1);
    await page.getByRole('button', { name: '验证所选模型（可选）', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: '验证所选模型', exact: true })
      .click();
    await page.getByText('这个模型的连接已验证，尚未发起分析。', { exact: true }).waitFor();
    assert.deepEqual(probedModels, ['synthetic-main', 'synthetic-main']);
    assert.equal(deployment.agents.assistant.model, '');
    assert.equal(probes, 2);
    assert.equal(deployment.modelProviders.length, 1);
    assert.equal(modelStarts, 3);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: resolve(evidence, 'synthetic-empty-setup-390.png') });
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log(
      JSON.stringify({
        synthetic: true,
        modelStarts,
        saves,
        probes,
        pageErrors: errors.length,
        realModel: false,
        realInitialization: false,
        evidence,
      }),
    );
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
}
