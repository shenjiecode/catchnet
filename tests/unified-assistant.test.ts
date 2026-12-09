import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { it, vi } from 'vitest';
import { environmentFixture } from './environment-fixture.js';
import { createAssistantProposalService } from '../src/server/projects/assistant-proposals.js';
import {
  createGlobalAssistantService,
  assistantAvailability,
} from '../src/server/projects/global-assistant.js';
import { createEnvironmentGenerationService } from '../src/server/projects/environment-generation.js';
import { normalizePreparationQuestions } from '../src/server/projects/preparation-dialogue.js';
import { createConfigurationStore } from '../src/server/configuration.js';
import { registerAssistantRoutes } from '../src/server/projects/assistant-routes.js';
import {
  loadGlobalAssistantInstructions,
  loadPreparationDialogueInstructions,
  createRoleInstructionLoader,
} from '../src/server/runs/role-instructions.js';
import { createPiAgentSessionFactory } from '../src/server/runs/agent-session.js';
import { selectStageThinking } from '../src/server/runs/provider.js';
import type { PiModel } from '../src/server/runs/provider.js';
import type { AgentSessionFactory, AgentSessionInput } from '../src/server/runs/types.js';
import type { GitRepository } from '../src/server/repository/git-repository.js';

const projectScope = (projectId: string) => ({ kind: 'project' as const, projectId });
const globalScope = { kind: 'global' } as const;
const change = (field: string, value: unknown) => ({
  reason: '合成配置建议',
  impact: '仅用于合成测试，未执行任何业务验证',
  changes: [{ field, value }],
});
const propose = (f: ReturnType<typeof environmentFixture>) => createAssistantProposalService(f);
function sessions(
  reply: (input: AgentSessionInput) => Promise<void>,
  dispose = vi.fn(),
): AgentSessionFactory {
  return { create: async (input) => ({ prompt: async () => reply(input), dispose }) };
}
async function tool(input: AgentSessionInput, name: string, value: unknown) {
  return input.customTools
    .find((t) => t.name === name)!
    .execute('synthetic', value as never, input.signal, undefined, {} as never);
}
function source(f: ReturnType<typeof environmentFixture>) {
  return async () => ({
    commit: f.commit,
    repository: {
      directory: '/repo',
      listTree: async () => [
        { path: 'package.json', type: 'blob', mode: '100644' },
        { path: '.env', type: 'blob', mode: '100644' },
        { path: 'link', type: 'blob', mode: '120000' },
      ],
      readTextFileAtCommit: async () => ({ content: 'const fixture = "private-source-canary";' }),
    } as unknown as GitRepository,
  });
}

it('adds a separate empty assistant without changing legacy raw settings, history or test role defaults; backup copy can roll back', async () => {
  const f = environmentFixture(),
    dir = await mkdtemp(join(tmpdir(), 'catchnet-assistant-migration-'));
  try {
    const old = f.deployment.getHarness();
    delete old.agents.assistant;
    f.database
      .prepare("UPDATE app_config SET value=? WHERE key='harness'")
      .run(JSON.stringify(old));
    const before = f.database.prepare("SELECT value FROM app_config WHERE key='harness'").get();
    const dbfile = join(dir, 'before.db');
    await f.database.backup(dbfile);
    const store = createConfigurationStore(f.database, { repoDir: '/repo', reportDir: '/reports' });
    assert.deepEqual(store.getHarness().agents.assistant, {
      model: '',
      providerSourceId: '',
      thinking: 'max',
    });
    assert.deepEqual(
      f.database.prepare("SELECT value FROM app_config WHERE key='harness'").get(),
      before,
    );
    const testRoles = {
      main: old.agents.main,
      runner: old.agents.runner,
      reviewer: old.agents.reviewer,
    };
    store.updateHarness({
      agents: { assistant: { model: 'explicit-assistant', thinking: 'high' } },
    });
    for (const role of ['main', 'runner', 'reviewer'] as const)
      assert.deepEqual(store.getHarness().agents[role], testRoles[role]);
    const Database = (await import('better-sqlite3')).default;
    const restored = new Database(dbfile);
    try {
      assert.deepEqual(
        restored.prepare("SELECT value FROM app_config WHERE key='harness'").get(),
        before,
      );
      assert.equal(restored.prepare('SELECT count(*) AS n FROM projects').get()!.n, 1);
    } finally {
      restored.close();
    }
  } finally {
    f.database.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('checks assistant availability without invoking models and without requiring the testing team', () => {
  const f = environmentFixture();
  try {
    assert.equal(assistantAvailability(f.deployment, f.secrets).configured, true);
    f.deployment.updateHarness({
      agents: { main: { model: '' }, runner: { model: '' }, reviewer: { model: '' } },
    });
    assert.equal(assistantAvailability(f.deployment, f.secrets).configured, true);
    f.deployment.updateHarness({ agents: { assistant: { model: '' } } });
    const missingModel = assistantAvailability(f.deployment, f.secrets);
    assert.equal(missingModel.configured, false);
    assert.equal(missingModel.providerConfigured, true);
    assert.equal(missingModel.stage, 'model');
    assert.equal(missingModel.title, '只差一个助手模型');
    assert.equal(missingModel.actionLabel, '选择助手模型');
    assert.equal(f.deployment.getHarness().agents.assistant?.model, '');
    f.deployment.updateHarness({ agents: { assistant: { model: 'synthetic-assistant' } } });
    f.secrets.deployment().delete('providerApiKey');
    assert.equal(assistantAvailability(f.deployment, f.secrets).configured, false);
    assert.equal(assistantAvailability(f.deployment, f.secrets).stage, 'credentials');
    f.deployment.updateHarness({ modelProviders: [] });
    assert.equal(assistantAvailability(f.deployment, f.secrets).stage, 'service');
  } finally {
    f.database.close();
  }
});

it('previews against authoritative validators without writes; explicitly saves atomically and idempotently', () => {
  const f = environmentFixture();
  try {
    const service = propose(f),
      scope = projectScope(f.project.projectId),
      before = f.configuration.get(f.project.projectId),
      revision = f.configuration.revision!(f.project.projectId);
    const proposal = service.create(scope, {
      ...change('triggerOnCommit', true),
      changes: [
        { field: 'triggerOnCommit', value: true },
        { field: 'scheduleIntervalSeconds', value: 600 },
      ],
    });
    assert.deepEqual(f.configuration.get(f.project.projectId), before);
    assert.equal(f.configuration.revision!(f.project.projectId), revision);
    assert.match(proposal.warnings?.join('\n') ?? '', /安排测试/);
    const saved = service.save(scope, proposal);
    assert.equal(proposal.status, 'pending');
    assert.equal(saved.status, 'saved');
    assert.equal(f.configuration.get(f.project.projectId).triggerOnCommit, true);
    assert.equal(f.configuration.get(f.project.projectId).scheduleIntervalSeconds, 600);
    const after = f.configuration.revision!(f.project.projectId);
    assert.deepEqual(service.save(scope, saved), saved);
    assert.equal(f.configuration.revision!(f.project.projectId), after);
    assert.equal(
      (f.database.prepare('SELECT count(*) AS n FROM test_request_queue').get() as { n: number }).n,
      0,
    );
  } finally {
    f.database.close();
  }
});

it('rejects stale proposals after manual changes including A→B→A; global and project scopes cannot be forged', () => {
  const f = environmentFixture();
  try {
    const service = propose(f),
      scope = projectScope(f.project.projectId),
      p = service.create(scope, change('runtimeMode', 'repository-only'));
    f.configuration.update(f.project.projectId, { language: 'en-US' });
    f.configuration.update(f.project.projectId, { language: 'zh-CN' });
    assert.throws(() => service.save(scope, p), /已变化/);
    assert.equal(p.status, 'pending');
    const g = service.create(globalScope, change('local.retentionDays', 7));
    f.deployment.updateHarness({ local: { retentionDays: 8 } });
    f.deployment.updateHarness({ local: { retentionDays: 1 } });
    assert.throws(() => service.save(globalScope, g), /已变化/);
    assert.throws(() => service.save(globalScope, p), /不属于/);
    assert.throws(() => service.create(scope, change('agents.main.model', 'attack')), /越界/);
    assert.throws(() => service.create(globalScope, change('runtimeMode', 'managed')), /越界/);
    assert.throws(() => service.create(scope, change('__proto__.polluted', 'yes')), /越界/);
    assert.equal(({} as { polluted?: string }).polluted, undefined);
  } finally {
    f.database.close();
  }
});

for (const [name, request] of [
  ['secret', change('testPassword', 'must-not-store')],
  ['bad type', change('triggerOnCommit', 'true')],
  [
    'invalid schedule',
    {
      ...change('cron', '* * * * *'),
      changes: [
        { field: 'cron', value: '* * * * *' },
        { field: 'scheduleIntervalSeconds', value: 60 },
      ],
    },
  ],
  [
    'duplicate',
    {
      ...change('runtimeMode', 'managed'),
      changes: [
        { field: 'runtimeMode', value: 'managed' },
        { field: 'runtimeMode', value: 'external' },
      ],
    },
  ],
] as const)
  it(`rejects ${name} proposals without partial persistence`, () => {
    const f = environmentFixture();
    try {
      const before = f.configuration.get(f.project.projectId),
        rev = f.configuration.revision!(f.project.projectId);
      assert.throws(() => propose(f).create(projectScope(f.project.projectId), request));
      assert.deepEqual(f.configuration.get(f.project.projectId), before);
      assert.equal(f.configuration.revision!(f.project.projectId), rev);
    } finally {
      f.database.close();
    }
  });

it('invalidates proposals on credential and binding revision changes without exposing secret values', () => {
  const f = environmentFixture();
  try {
    const service = propose(f),
      scope = projectScope(f.project.projectId),
      p = service.create(scope, change('runtimeMode', 'external'));
    f.secrets.project(f.project.projectId).set('testPassword', 'secret-revision-canary');
    assert.throws(() => service.save(scope, p), /已变化/);
    assert.ok(!JSON.stringify(p).includes('secret-revision-canary'));
  } finally {
    f.database.close();
  }
});

it('global runtime has no project tools/context and disposes before waiting; attachments and questions survive restart', async () => {
  const f = environmentFixture(),
    dispose = vi.fn();
  let prompt = '';
  const s = sessions(async (input) => {
    assert.equal(input.role, 'assistant-global');
    assert.equal(input.config.model, 'synthetic-assistant');
    assert.ok(!input.toolNames.includes('read_project_file'));
    prompt = input.userMessage;
    await tool(input, 'ask_preparation_questions', {
      summary: '合成全站建议',
      questions: [
        { kind: 'single', prompt: '怎样保留历史？', reason: '存储取舍', options: ['短期', '长期'] },
      ],
    });
  }, dispose);
  const options = { ...f, proposals: propose(f), cwd: '/repo', sessions: s };
  let service = createGlobalAssistantService(options);
  try {
    f.secrets.project(f.project.projectId).set('testPassword', 'private-project-canary');
    f.resources.createGithubCredential({
      name: 'saved-github-resource-canary',
      token: 'private-github-token-canary',
    });
    service.start({
      requirements: 'global-only-canary',
      attachments: [
        { name: 'note.txt', data: Buffer.from('attachment-canary').toString('base64') },
      ],
    });
    await vi.waitFor(() => assert.equal(service.current()?.status, 'needs_input'));
    assert.equal(dispose.mock.calls.length, 1);
    assert.ok(!prompt.includes('private-project-canary'));
    assert.ok(!prompt.includes('private-github-token-canary'));
    assert.ok(prompt.includes('saved-github-resource-canary'));
    const context = JSON.parse(prompt).preparationContext;
    assert.equal(context.githubCredentials[0].configured, true);
    assert.equal(context.projectCount, 1);
    const harness = f.deployment.getHarness();
    assert.deepEqual(
      context.configurationTopics.map((topic: { action: string }) => topic.action),
      ['local-data', 'object-storage', 'browser'],
    );
    assert.deepEqual(
      context.configurationTopics.map((topic: { label: string }) => topic.label),
      ['测试证据留存', '云存储', '浏览器自动化'],
    );
    assert.deepEqual(context.configurationTopics[0].current, {
      retentionDays: harness.local.retentionDays,
    });
    assert.deepEqual(context.configurationTopics[1].current, {
      configured: false,
      backend: 'local',
    });
    assert.deepEqual(context.configurationTopics[2].current, {
      enabled: harness.mcp.enabled,
      timeoutMs: harness.mcp.timeoutMs,
    });
    // These are authoritative current values and legal form routes, not an invented user confirmation.
    for (const topic of context.configurationTopics) {
      assert.ok(!Object.hasOwn(topic, 'confirmed'));
      assert.ok(topic.fields.length > 0);
      const question = normalizePreparationQuestions(
        {
          summary: '合成设置入口',
          questions: [
            {
              kind: 'action',
              action: topic.action,
              prompt: topic.label,
              reason: '用户确认设置',
              fields: topic.fields,
            },
          ],
        },
        globalScope,
      ).questions[0];
      assert.deepEqual(question.fields, topic.fields);
    }
    assert.ok(!prompt.includes(f.project.projectId));
    const old = service.current()!,
      q = old.questions![0];
    await service.close();
    service = createGlobalAssistantService(options);
    assert.equal(service.current()?.id, old.id);
    assert.equal(service.attachment(old.attachments![0].id).bytes.toString(), 'attachment-canary');
    service.reply(old.id, {
      answers: [{ questionId: q.id, values: ['短期'] }],
      requirements: '补充',
      attachments: [],
    });
    await vi.waitFor(() => assert.equal(service.current()?.status, 'needs_input'));
    assert.deepEqual(service.current()?.conversation?.[0].answers, [
      { questionId: q.id, values: ['短期'] },
    ]);
    assert.throws(() => service.reply(old.id, { answers: [] }), /更新/);
    assert.throws(() => service.attachment('arbitrary-id'), /不属于/);
  } finally {
    await service.close();
    f.database.close();
  }
});

it('project assistant binds source, instructions, receipts and proposals without borrowing Main or leaking source secrets', async () => {
  const f = environmentFixture();
  const services: ReturnType<typeof createEnvironmentGenerationService>[] = [];
  try {
    const b = f.projects.createVerified({
      displayName: 'B',
      repository: { githubRepositoryId: '222', owner: 'example', name: 'b' },
    });
    f.secrets.project(f.project.projectId).set('testPassword', 'private-source-canary');
    const service = createEnvironmentGenerationService({
      ...f,
      repoRoot: '/repo',
      loadSource: source(f),
      sessions: sessions(async (input) => {
        assert.equal(input.role, 'assistant-project');
        assert.equal(input.config.model, 'synthetic-assistant');
        assert.ok(
          !input.toolNames.some((n) =>
            ['bash', 'read', 'write_plan', 'write_scenario', 'create_issue'].includes(n),
          ),
        );
        assert.ok(input.roleInstructionVersions.some((v) => v.id === 'code-understanding'));
        await assert.rejects(() => tool(input, 'read_project_file', { path: '.env' }));
        await assert.rejects(() => tool(input, 'read_project_file', { path: 'link' }));
        const read = await tool(input, 'read_project_file', { path: 'package.json' });
        assert.ok(!JSON.stringify(read).includes('private-source-canary'));
        await tool(input, 'propose_assistant_settings', change('runtimeMode', 'repository-only'));
      }),
    });
    services.push(service);
    const t = service.start(f.project.projectId, { requirements: 'project-A-only-canary' });
    await vi.waitFor(() => assert.equal(service.current(f.project.projectId)?.status, 'completed'));
    const task = service.current(f.project.projectId)!;
    assert.equal(task.sourceReads?.length, 1);
    assert.equal(task.sourceReads?.[0].targetCommit, f.commit);
    assert.match(task.sourceReads![0].sha256, /^[a-f0-9]{64}$/);
    assert.throws(() => service.get(b.projectId, t.id), /不存在/);
    assert.throws(() => service.saveProposal(b.projectId, t.id, task.proposal!.id), /不存在/);
    assert.equal(f.configuration.get(f.project.projectId).runtimeMode, 'managed');
    service.saveProposal(f.project.projectId, t.id, task.proposal!.id);
    assert.equal(f.configuration.get(f.project.projectId).runtimeMode, 'repository-only');
    const revision = f.configuration.revision!(f.project.projectId);
    service.saveProposal(f.project.projectId, t.id, task.proposal!.id);
    assert.equal(f.configuration.revision!(f.project.projectId), revision);
    assert.equal(
      (f.database.prepare('SELECT count(*) AS n FROM run_store_runs').get() as { n: number }).n,
      0,
    );
  } finally {
    await Promise.all(services.map((s) => s.close()));
    f.database.close();
  }
});

it('global cancellation, timeout, restart interruption and unconfigured entry never save or automatically restart', async () => {
  const f = environmentFixture();
  let calls = 0;
  const opts = {
    ...f,
    proposals: propose(f),
    cwd: '/repo',
    timeoutMs: 15,
    sessions: sessions(async (input) => {
      calls++;
      await new Promise((_, reject) =>
        input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true }),
      );
    }),
  };
  let service = createGlobalAssistantService(opts);
  try {
    const before = f.deployment.getHarness();
    const t = service.start({ requirements: 'cancel' });
    service.stop(t.id);
    await vi.waitFor(() => assert.equal(service.current()?.status, 'cancelled'));
    service.start({ requirements: 'timeout' });
    await vi.waitFor(() => assert.equal(service.current()?.status, 'failed'));
    assert.match(service.current()?.error ?? '', /超时/);
    await service.close();
    const record = service.current()!;
    record.status = 'running';
    f.database
      .prepare("UPDATE system_metadata SET value=? WHERE key='assistant.global'")
      .run(JSON.stringify(record));
    service = createGlobalAssistantService(opts);
    assert.equal(service.current()?.status, 'cancelled');
    assert.match(service.current()?.error ?? '', /重启/);
    assert.equal(calls, 1);
    assert.deepEqual(f.deployment.getHarness(), before);
    f.deployment.updateHarness({ agents: { assistant: { model: '' } } });
    assert.throws(() => service.start({ requirements: 'no model' }), /请先配置/);
    assert.equal(calls, 1);
  } finally {
    await service.close();
    f.database.close();
  }
});

it('uses scoped resources and fixed communication methods without mixing role authority', async () => {
  const global = await loadGlobalAssistantInstructions(),
    project = await loadPreparationDialogueInstructions(),
    run = await createRoleInstructionLoader().load('main-planning', false);
  assert.deepEqual(
    global.versions.map((v) => v.id),
    ['assistant-global', 'plain-conversation', 'document-writing', 'visual-explanation'],
  );
  assert.deepEqual(
    project.versions.map((v) => v.id),
    [
      'project-preparation-dialogue',
      'code-understanding',
      'plain-conversation',
      'document-writing',
      'visual-explanation',
    ],
  );
  assert.deepEqual(
    run.versions.map((v) => v.id),
    [
      'common',
      'main-planning',
      'code-understanding',
      'plain-conversation',
      'document-writing',
      'visual-explanation',
    ],
  );
  assert.match(global.content, /配置引导的覆盖与完成/);
  assert.match(global.content, /默认值.*用户已经确认/);
  assert.match(global.content, /action=local-data/);
  assert.match(global.content, /action=object-storage/);
  assert.match(global.content, /action=browser/);
  for (const v of [...global.versions, ...project.versions])
    assert.match(v.sha256, /^[a-f0-9]{64}$/);
});

it('validates field subsets and scope handoff without interpreting business meanings by keyword', () => {
  const q = {
    summary: '合成',
    questions: [
      {
        kind: 'action',
        prompt: '必要字段',
        reason: '合成',
        action: 'automation',
        fields: ['triggerOnCommit'],
      },
    ],
  };
  assert.deepEqual(normalizePreparationQuestions(q).questions[0].fields, ['triggerOnCommit']);
  assert.throws(() => normalizePreparationQuestions(q, globalScope), /范围/);
  assert.throws(
    () =>
      normalizePreparationQuestions({
        ...q,
        questions: [{ ...q.questions[0], fields: ['testPassword'] }],
      }),
    /字段/,
  );
  assert.equal(
    normalizePreparationQuestions({
      ...q,
      questions: [
        { kind: 'action', prompt: '转交全站', reason: '需要全局资源', action: 'handoff-global' },
      ],
    }).questions[0].action,
    'handoff-global',
  );
});

it('provider runtime receives the same scoped role/config snapshot and assistant thinking honors supported preference', async () => {
  const model = {
    id: 'model',
    provider: 'synthetic',
    reasoning: true,
    input: ['text'],
    thinkingLevelMap: { xhigh: 'xhigh', max: 'max' },
  } as unknown as PiModel;
  assert.equal(selectStageThinking(model, 'assistant-project', 'low'), 'low');
  assert.equal(selectStageThinking(model, 'assistant-global', 'max'), 'max');
  const resolveModel = vi.fn(async () => {
      throw new Error('synthetic-stop-before-SDK');
    }),
    getRuntime = vi.fn();
  const factory = createPiAgentSessionFactory({
    provider: {
      resolveModel,
      getRuntime,
      listModels: async () => [],
      checkConnectivity: async () => ({ status: 'ok', message: '', checkedAt: '', latencyMs: 0 }),
    },
  });
  const config = { model: 'model', providerSourceId: 'explicit', thinking: 'high' as const };
  await assert.rejects(() =>
    factory.create({
      role: 'assistant-project',
      sessionKind: 'assistant-project',
      config,
      cwd: '/repo',
      toolNames: [],
      customTools: [],
      systemPrompt: '',
      userMessage: '',
      roleInstructionVersions: [],
    }),
  );
  assert.deepEqual(resolveModel.mock.calls[0], ['assistant-project', config]);
  assert.equal(getRuntime.mock.calls.length, 0);
});

it('project form edits bind fresh owner facts without reanalyzing or weakening stale revision checks', async () => {
  const f = environmentFixture(),
    proposals = propose(f);
  let turns = 0;
  const service = createEnvironmentGenerationService({
    ...f,
    repoRoot: '/repo',
    loadSource: source(f),
    sessions: sessions(async (input) => {
      turns++;
      await tool(input, 'submit_preparation_summary', { summary: '合成项目设置' });
    }),
  });
  try {
    const task = service.start(f.project.projectId, { requirements: 'synthetic' });
    await vi.waitFor(() => assert.equal(service.current(f.project.projectId)?.status, 'completed'));
    const scope = projectScope(f.project.projectId),
      old = proposals.revision(scope);
    f.configuration.update(f.project.projectId, { language: 'en-US' });
    assert.throws(
      () => service.propose(f.project.projectId, task.id, change('language', 'zh-CN'), old),
      /设置已变化/,
    );
    const prepared = service.propose(
      f.project.projectId,
      task.id,
      change('language', 'zh-CN'),
      proposals.revision(scope),
    );
    assert.equal(prepared.proposal?.origin, 'form');
    service.saveProposal(f.project.projectId, task.id, prepared.proposal!.id);
    assert.equal(f.configuration.get(f.project.projectId).language, 'zh-CN');
    assert.equal(turns, 1);
  } finally {
    await service.close();
    f.database.close();
  }
});
it('HTTP routes authenticate, isolate IDs, bind preview revision, reject forged save payload and persist only explicit saves', async () => {
  const f = environmentFixture();
  let authenticated = true;
  const proposals = propose(f),
    global = createGlobalAssistantService({
      ...f,
      proposals,
      cwd: '/repo',
      sessions: sessions(async (input) => {
        await tool(input, 'submit_preparation_summary', { summary: '仅为合成测试' });
      }),
    }),
    generation = createEnvironmentGenerationService({
      ...f,
      repoRoot: '/repo',
      loadSource: source(f),
      sessions: sessions(async (input) => {
        await tool(input, 'submit_preparation_summary', { summary: '合成项目摘要' });
      }),
    });
  const app = Fastify();
  try {
    await app.register(cookie);
    await registerAssistantRoutes(app, {
      auth: { authenticate: () => authenticated } as never,
      global,
      generation,
      proposals,
      availability: () => assistantAvailability(f.deployment, f.secrets),
      requireProject: (id) => {
        if (!f.projects.get(id)) throw new Error('missing');
      },
    });
    authenticated = false;
    assert.equal((await app.inject('/api/assistant/status')).statusCode, 401);
    authenticated = true;
    assert.equal((await app.inject('/api/assistant/status')).json().configured, true);
    const result = await app.inject({
      method: 'POST',
      url: '/api/assistant/global',
      payload: { requirements: 'hello' },
    });
    assert.equal(result.statusCode, 202);
    await vi.waitFor(() => assert.equal(global.current()?.status, 'completed'));
    const id = global.current()!.id,
      facts = (await app.inject('/api/assistant/fields')).json();
    const created = await app.inject({
      method: 'POST',
      url: `/api/assistant/global/${id}/proposal`,
      payload: { revision: facts.revision, proposal: change('local.retentionDays', 7) },
    });
    assert.equal(created.statusCode, 200, created.body);
    const p = created.json().task.proposal;
    assert.equal(f.deployment.getHarness().local.retentionDays, 1);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `/api/assistant/global/${id}/proposals/${p.id}/save`,
          payload: { projectId: f.project.projectId },
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `/api/assistant/global/${id}/proposals/${p.id}/save`,
          payload: {},
        })
      ).statusCode,
      200,
    );
    assert.equal(f.deployment.getHarness().local.retentionDays, 7);
    assert.equal(p.origin, 'form');
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `/api/assistant/global/${id}/proposal`,
          payload: { revision: facts.revision, proposal: change('local.retentionDays', 8) },
        })
      ).statusCode,
      409,
    );
    // A second manually entered setting uses fresh facts, without buying another model turn.
    const fresh = (await app.inject('/api/assistant/fields')).json();
    const second = await app.inject({
      method: 'POST',
      url: `/api/assistant/global/${id}/proposal`,
      payload: { revision: fresh.revision, proposal: change('local.retentionDays', 8) },
    });
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(global.current()!.id, id);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `/api/assistant/global/${id}/proposals/${second.json().task.proposal.id}/save`,
          payload: {},
        })
      ).statusCode,
      200,
    );
    assert.equal(f.deployment.getHarness().local.retentionDays, 8);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/assistant/global',
          payload: { projectId: f.project.projectId, requirements: 'attack' },
        })
      ).statusCode,
      500,
    );
  } finally {
    await global.close();
    await generation.close();
    await app.close();
    f.database.close();
  }
});
