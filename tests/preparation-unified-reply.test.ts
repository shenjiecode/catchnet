import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import { environmentFixture } from './environment-fixture.js';
import { createEnvironmentGenerationService } from '../src/server/projects/environment-generation.js';
import type { GitRepository } from '../src/server/repository/git-repository.js';
import type { PreparationExchange } from '../src/shared/preparation-dialogue.js';

it.each(['all', 'partial', 'text-only', 'attachment-only', 'answers-only'] as const)(
  'accepts a unified %s reply, preserves explicit answers in history and does not save or run tests',
  async (kind) => {
    const f = environmentFixture();
    const projectId = f.project.projectId;
    const before = f.configuration.get(projectId);
    const prompts: Array<{
      requirements: string;
      conversation: PreparationExchange[];
      attachments: Array<{ id: string }>;
      validationFailure: unknown;
    }> = [];
    const service = createEnvironmentGenerationService({
      ...f,
      repoRoot: '/repo',
      loadSource: async () => ({
        commit: f.commit,
        repository: { directory: '/repo', listTree: async () => [] } as unknown as GitRepository,
      }),
      validationFailure: () => ({ stage: 'health', message: 'synthetic validation result' }),
      sessions: {
        async create(input) {
          prompts.push(JSON.parse(input.userMessage));
          return {
            async prompt() {
              if (prompts.length === 1) {
                await input.customTools
                  .find((tool) => tool.name === 'ask_preparation_questions')!
                  .execute(
                    'ask',
                    {
                      summary: 'Synthetic choices',
                      questions: [
                        {
                          kind: 'single',
                          prompt: '身份？',
                          reason: '业务选择',
                          options: ['访客', '管理员'],
                        },
                        {
                          kind: 'multiple',
                          prompt: '范围？',
                          reason: '业务选择',
                          options: ['登录', '权限'],
                        },
                        { kind: 'confirm', prompt: '发送真实消息？', reason: '外联选择' },
                      ],
                    },
                    input.signal,
                    undefined,
                    {} as never,
                  );
              } else {
                await input.customTools
                  .find((tool) => tool.name === 'submit_preparation_summary')!
                  .execute(
                    'summary',
                    { summary: '收到显式回答和追问；未回答项不是同意。' },
                    input.signal,
                    undefined,
                    {} as never,
                  );
              }
            },
            dispose() {},
          };
        },
      },
    });
    try {
      service.start(projectId);
      await vi.waitFor(() => assert.equal(service.current(projectId)?.status, 'needs_input'));
      const task = service.current(projectId)!;
      const qs = task.questions!;
      const complete = [
        { questionId: qs[0].id, values: ['访客'] },
        { questionId: qs[1].id, values: ['登录', '权限'] },
        { questionId: qs[2].id, confirmed: false },
      ];
      assert.throws(() => service.reply(projectId, task.id, { answers: [] }), /请选择回答/);
      assert.throws(
        () =>
          service.reply(projectId, task.id, {
            answers: [complete[0]],
            useValidationFailure: 'yes',
          }),
        /验证失败选项无效/,
      );
      assert.throws(() =>
        service.reply(projectId, task.id, {
          answers: [complete[0]],
          attachments: [{ name: 'bad.md', data: 'not-base64' }],
        }),
      );
      assert.equal(prompts.length, 1);
      assert.deepEqual(service.current(projectId)!.answers, []);
      const answers =
        kind === 'all'
          ? complete
          : kind === 'partial' || kind === 'answers-only'
            ? [complete[0]]
            : [];
      const requirements =
        kind === 'answers-only' || kind === 'attachment-only' ? '' : '另外能否通过 Mock 模拟微信？';
      const attachments =
        kind === 'text-only' || kind === 'answers-only'
          ? []
          : [{ name: 'scope.md', data: Buffer.from('只使用合成数据').toString('base64') }];
      const next = service.reply(projectId, task.id, {
        answers,
        requirements,
        attachments,
        useValidationFailure: true,
      });
      await vi.waitFor(() => assert.equal(service.current(projectId)?.status, 'completed'));
      assert.equal(prompts.length, 2);
      assert.equal(prompts[1].requirements, requirements);
      assert.deepEqual(prompts[1].conversation.at(-1)?.answers, answers);
      assert.deepEqual(prompts[1].conversation.at(-1)?.questions, qs);
      assert.deepEqual(prompts[1].validationFailure, {
        stage: 'health',
        message: 'synthetic validation result',
      });
      assert.equal(prompts[1].attachments.length, attachments.length);
      if (attachments.length)
        assert.equal(
          service.attachment(projectId, prompts[1].attachments[0].id).bytes.toString('utf8'),
          '只使用合成数据',
        );
      assert.deepEqual(service.get(projectId, next.id).conversation?.at(-1)?.answers, answers);
      assert.deepEqual(f.configuration.get(projectId), before);
      assert.equal(
        (f.database.prepare('SELECT count(*) AS n FROM test_request_queue').get() as { n: number })
          .n,
        0,
      );
    } finally {
      await service.close();
      f.database.close();
    }
  },
);
