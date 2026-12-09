import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import { environmentFixture } from './environment-fixture.js';
import { createEnvironmentGenerationService } from '../src/server/projects/environment-generation.js';
import {
  normalizePreparationAnswers,
  normalizePreparationQuestions,
} from '../src/server/projects/preparation-dialogue.js';
import {
  loadPreparationDialogueInstructions,
  createRoleInstructionLoader,
} from '../src/server/runs/role-instructions.js';
import type { GitRepository } from '../src/server/repository/git-repository.js';
import type { AgentSessionFactory } from '../src/server/runs/types.js';

const questions = {
  summary: '合成提问，不是实际验证',
  questions: [
    { kind: 'single', prompt: '主身份？', reason: '业务选择', options: ['管理员', '访客'] },
    {
      kind: 'multiple',
      prompt: '覆盖范围？',
      reason: '业务优先级',
      options: ['登录', '订单', '权限'],
    },
    { kind: 'text', prompt: '其他约束？', reason: '代码不可得' },
    { kind: 'confirm', prompt: '使用合成数据？', reason: '需要明确选择' },
    { kind: 'action', prompt: '填写账号', reason: '使用安全组件', action: 'credentials' },
  ],
};

it('validates controlled question kinds, options, answers and never accepts execution payloads', () => {
  const { questions: qs } = normalizePreparationQuestions(questions);
  assert.equal(new Set(qs.map((q) => q.id)).size, 5);
  const answers = [
    { questionId: qs[0].id, values: ['管理员'] },
    { questionId: qs[1].id, values: ['登录', '权限'], text: '先覆盖核心' },
    { questionId: qs[2].id, text: '只使用测试数据' },
    { questionId: qs[3].id, confirmed: false },
  ];
  assert.deepEqual(normalizePreparationAnswers(qs, answers), answers);
  assert.equal(
    normalizePreparationAnswers(qs, [
      ...answers.slice(0, 3),
      { questionId: qs[3].id, text: '我想使用匿名样例数据' },
    ])[3].text,
    '我想使用匿名样例数据',
  );
  assert.throws(() =>
    normalizePreparationAnswers(qs, [...answers, { questionId: qs[4].id, confirmed: true }]),
  );
  assert.deepEqual(normalizePreparationAnswers(qs, answers.slice(1)), answers.slice(1));
  assert.deepEqual(normalizePreparationAnswers(qs, []), []);
  assert.throws(() => normalizePreparationAnswers(qs, [answers[0], answers[0]]));
  assert.throws(() => normalizePreparationAnswers(qs, [{ questionId: qs[0].id }]));
  assert.throws(() => normalizePreparationAnswers(qs, [{ ...answers[0], other: true }]));
  assert.throws(() =>
    normalizePreparationAnswers(qs, [{ ...answers[0], values: ['不存在'] }, ...answers.slice(1)]),
  );
  assert.throws(() =>
    normalizePreparationAnswers(qs, [{ ...answers[0], questionId: 'old' }, ...answers.slice(1)]),
  );
  assert.throws(() =>
    normalizePreparationAnswers(qs, [
      { ...answers[0], command: 'do anything' },
      ...answers.slice(1),
    ]),
  );
  assert.throws(() =>
    normalizePreparationQuestions({
      summary: 'x',
      questions: [{ kind: 'action', prompt: 'x', reason: 'x', action: 'shell' }],
    }),
  );
  assert.throws(() =>
    normalizePreparationQuestions({
      summary: 'x',
      questions: Array(6).fill(questions.questions[0]),
    }),
  );
});

it('preserves explicitly requested technical wording instead of adding a term filter', () => {
  const result = normalizePreparationQuestions({
    summary: '用户明确要求讨论命令，保留准确名称。',
    questions: [
      {
        kind: 'single',
        prompt: '请解释这两条命令的区别',
        reason: '用户要求技术细节',
        options: ['npm run check', 'npm run typecheck:pi'],
      },
    ],
  });
  assert.deepEqual(result.questions[0].options, ['npm run check', 'npm run typecheck:pi']);
  assert.deepEqual(
    normalizePreparationAnswers(result.questions, [
      { questionId: result.questions[0].id, values: ['npm run typecheck:pi'] },
    ])[0].values,
    ['npm run typecheck:pi'],
  );
});

it('loads a pinned preparation resource without changing ordinary role loadouts', async () => {
  const resource = await loadPreparationDialogueInstructions();
  assert.equal(resource.versions[0].id, 'project-preparation-dialogue');
  assert.match(resource.versions[0].sha256, /^[0-9a-f]{64}$/);
  assert.ok(resource.content.includes('不加载 Pi Skills'));
  for (const rule of [
    '面向非技术操作者的表达与决策',
    'summary、问题的 prompt/reason/options/recommendation',
    '不能为了凑齐两个选项',
    '不能翻译或改写机器值',
    '逐个版本真实运行',
    '选择业务答案不是保存',
  ]) {
    assert.ok(resource.content.includes(rule), `Missing communication instruction: ${rule}`);
  }
  for (const area of [
    '测试场景',
    '运行与依赖',
    '数据与身份',
    '测试规则',
    '测试触发',
    '连接与验证',
    '外部副作用',
    '其他',
    'read_preparation_attachment',
  ])
    assert.ok(resource.content.includes(area));
  const ordinary = await createRoleInstructionLoader().load('main-planning', false);
  assert.ok(!ordinary.versions.some((v) => v.id === 'project-preparation-dialogue'));
});

it('persists questions across restart, releases sessions while waiting, carries answers and rejects stale/double replies', async () => {
  const f = environmentFixture();
  const projectId = f.project.projectId;
  f.secrets.project(projectId).set('testUsername', 'private-user-canary');
  f.secrets.project(projectId).set('testPassword', 'private-password-canary');
  let created = 0,
    disposed = 0;
  const prompts: Record<string, unknown>[] = [];
  const options = {
    ...f,
    repoRoot: '/repo',
    loadSource: async () => ({
      commit: f.commit,
      repository: { directory: '/repo', listTree: async () => [] } as unknown as GitRepository,
    }),
    sessions: {
      async create(input) {
        created++;
        assert.ok(input.systemPrompt.includes('项目准备沟通'));
        assert.ok(input.systemPrompt.includes('面向非技术操作者的表达与决策'));
        assert.ok(input.systemPrompt.includes('以下技术契约供你推理和生成配置'));
        assert.ok(
          input.customTools
            .find((tool) => tool.name === 'ask_preparation_questions')
            ?.description.includes('不让用户选择内部模式或脚本'),
        );
        assert.equal(input.roleInstructionVersions[0].id, 'project-preparation-dialogue');
        return {
          async prompt(message) {
            assert.ok(!message.includes('private-user-canary'));
            assert.ok(!message.includes('private-password-canary'));
            prompts.push(JSON.parse(message));
            await input.customTools
              .find((t) => t.name === 'ask_preparation_questions')!
              .execute('ask', questions, input.signal, undefined, {} as never);
          },
          dispose() {
            disposed++;
          },
        };
      },
    } satisfies AgentSessionFactory,
  };
  let service = createEnvironmentGenerationService(options);
  try {
    const first = service.start(projectId, { requirements: '请先确认范围' });
    await vi.waitFor(() => assert.equal(service.get(projectId, first.id).status, 'needs_input'));
    assert.equal(created, disposed);
    assert.equal(service.isActive(projectId), false);
    assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM test_request_queue').get()!.n, 0);
    await service.close();
    service = createEnvironmentGenerationService(options);
    const restored = service.current(projectId)!;
    assert.equal(restored.id, first.id);
    assert.equal(restored.questions?.length, 5);
    const qs = restored.questions!;
    const answers = [
      { questionId: qs[0].id, values: ['访客'] },
      { questionId: qs[1].id, values: ['订单'] },
      { questionId: qs[2].id, text: '不发真实短信' },
      { questionId: qs[3].id, confirmed: false },
    ];
    assert.throws(() => service.reply('different-project', first.id, { answers }));
    const next = service.reply(projectId, first.id, { answers });
    assert.throws(() => service.reply(projectId, first.id, { answers }));
    await vi.waitFor(() => assert.equal(service.get(projectId, next.id).status, 'needs_input'));
    const conversation = prompts[1].conversation as Array<{
      questions: unknown[];
      answers: unknown[];
      requirements: string;
    }>;
    assert.equal(conversation[0].requirements, '请先确认范围');
    assert.deepEqual(conversation[0].answers, answers);
    f.configuration.update(projectId, { language: 'en-US' });
    assert.equal(service.current(projectId)!.stale, true);
    assert.throws(() => service.reply(projectId, next.id, { answers: [] }), /配置已变化/);
    assert.throws(() => service.start(projectId, { replyToTaskId: first.id }), /已被替代/);
    assert.equal(created, disposed);
  } finally {
    await service.close();
    f.database.close();
  }
});
