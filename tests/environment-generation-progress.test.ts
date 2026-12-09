import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import { environmentFixture, preparationFixture } from './environment-fixture.js';
import { createEnvironmentGenerationService } from '../src/server/projects/environment-generation.js';
import type { GitRepository } from '../src/server/repository/git-repository.js';

it('reads bounded source ranges, records invalid submissions and completes immediately after a valid tool submission', async () => {
  const f = environmentFixture();
  let stoppedModel = false;
  const service = createEnvironmentGenerationService({
    ...f,
    repoRoot: '/repo',
    generationTimeoutMs: 2000,
    loadSource: async () => ({
      commit: f.commit,
      repository: {
        directory: '/repo',
        listTree: async () => [{ path: 'entry.ts', type: 'blob', mode: '100644' }],
        readTextFileAtCommit: async () => ({ content: 'a'.repeat(20000) }),
      } as unknown as GitRepository,
    }),
    sessions: {
      async create(input) {
        let releaseStream: (() => void) | undefined;
        return {
          async prompt() {
            const read = input.customTools.find((tool) => tool.name === 'read_project_file')!;
            const first = await read.execute(
              'r1',
              { path: 'entry.ts' },
              input.signal,
              undefined,
              {} as never,
            );
            assert.equal(service.current(f.project.projectId)?.progressStage, 'understanding');
            assert.equal((first.details as { nextOffset: number }).nextOffset, 12000);
            assert.ok((first.content[0] as { text: string }).text.length < 12500);
            const rest = await read.execute(
              'r2',
              { path: 'entry.ts', offset: 12000 },
              input.signal,
              undefined,
              {} as never,
            );
            assert.equal((rest.details as { nextOffset: null }).nextOffset, null);
            const submit = input.customTools.find(
              (tool) => tool.name === 'submit_environment_definition',
            )!;
            await assert.rejects(
              () =>
                submit.execute('bad', { definition: '{}' }, input.signal, undefined, {} as never),
              /结构化对象/,
            );
            assert.match(service.current(f.project.projectId)?.lastToolError ?? '', /结构化对象/);
            await assert.rejects(
              () =>
                submit.execute(
                  'wrong-entry',
                  {
                    definition: {
                      summary: 'wrong service port',
                      preparation: preparationFixture,
                      files: [
                        {
                          path: '.catchnet-generated/compose.yml',
                          content:
                            'services:\n  app:\n    expose: [5173]\n  tools:\n    image: fixture',
                        },
                      ],
                      runtime: f.configuration.get(f.project.projectId).runtime,
                    },
                  },
                  input.signal,
                  undefined,
                  {} as never,
                ),
              /不匹配/,
            );
            await submit.execute(
              'good',
              {
                definition: {
                  summary: 'fixture',
                  preparation: preparationFixture,
                  files: [{ path: '.catchnet-generated/compose.yml', content: 'services: {}' }],
                  runtime: f.configuration.get(f.project.projectId).runtime,
                },
              },
              input.signal,
              undefined,
              {} as never,
            );
            await new Promise<void>((resolve) => {
              releaseStream = resolve;
              const stopped = () => {
                stoppedModel = true;
              };
              if (input.signal!.aborted) stopped();
              else input.signal!.addEventListener('abort', stopped, { once: true });
            });
            throw new Error('private provider error after accepted result');
          },
          dispose() {
            releaseStream?.();
          },
        };
      },
    },
  });
  try {
    service.start(f.project.projectId);
    await vi.waitFor(() => assert.equal(service.current(f.project.projectId)?.status, 'completed'));
    const task = service.current(f.project.projectId)!;
    assert.equal(task.progressStage, 'summarizing');
    const persisted = JSON.parse(
      (
        f.database
          .prepare(
            "SELECT value FROM project_automation_state WHERE project_id=? AND key='environment.generation'",
          )
          .get(f.project.projectId) as { value: string }
      ).value,
    );
    assert.equal(persisted.progressStage, 'summarizing');
    assert.equal(task.filesRead, 1);
    assert.equal(task.definitionAttempts, 3);
    assert.equal(task.lastToolError, null);
    assert.ok(task.startedAt && task.lastActivityAt);
    assert.ok(stoppedModel);
    assert.ok(!JSON.stringify(task).includes('private provider'));
  } finally {
    await service.close();
    f.database.close();
  }
});

it('times out with last safe progress instead of losing the diagnostic context', async () => {
  const f = environmentFixture();
  const service = createEnvironmentGenerationService({
    ...f,
    repoRoot: '/repo',
    generationTimeoutMs: 50,
    loadSource: async () => ({
      commit: f.commit,
      repository: { directory: '/repo', listTree: async () => [] } as unknown as GitRepository,
    }),
    sessions: {
      async create(input) {
        return {
          async prompt() {
            await new Promise<void>((_resolve, reject) => {
              if (input.signal!.aborted) reject(new Error('private provider failure'));
              else
                input.signal!.addEventListener(
                  'abort',
                  () => reject(new Error('private provider failure')),
                  { once: true },
                );
            });
          },
          dispose() {},
        };
      },
    },
  });
  try {
    service.start(f.project.projectId);
    await vi.waitFor(() => assert.equal(service.current(f.project.projectId)?.status, 'failed'));
    const task = service.current(f.project.projectId)!;
    assert.match(task.error!, /配置生成超时：已读取 0 个文件，尝试提交 0 次/);
    assert.match(task.error!, /等待罗网助手响应/);
    assert.ok(!task.error!.includes('private provider'));
  } finally {
    await service.close();
    f.database.close();
  }
});

it.each(['source', 'context', 'model'] as const)(
  'reports a %s failure at its actual stage without leaking the exception',
  async (failureStage) => {
    const f = environmentFixture();
    const privateError = 'private-exception-canary';
    const create = vi.fn(async () => {
      throw new Error(privateError);
    });
    const warn = vi.fn();
    const service = createEnvironmentGenerationService({
      ...f,
      repoRoot: '/repo',
      logger: { warn },
      loadSource: async () => {
        if (failureStage === 'source') throw new Error(privateError);
        return {
          commit: f.commit,
          repository: { directory: '/repo', listTree: async () => [] } as unknown as GitRepository,
        };
      },
      preparationContext: () => {
        if (failureStage === 'context') throw new Error(privateError);
        return {};
      },
      sessions: { create },
    });
    try {
      service.start(f.project.projectId);
      await vi.waitFor(() => assert.equal(service.current(f.project.projectId)?.status, 'failed'));
      const task = service.current(f.project.projectId)!;
      assert.equal(task.failureStage, failureStage);
      assert.equal(task.targetCommit, failureStage === 'source' ? null : f.commit);
      const expected = {
        source: '无法读取项目源码，请检查仓库连接',
        context: '读取项目准备状态失败，尚未调用 AI；请重试，若持续失败请联系管理员',
        model: '启动配置生成失败，请检查罗网助手模型配置',
      };
      assert.equal(task.error, expected[failureStage]);
      assert.equal(create.mock.calls.length, failureStage === 'model' ? 1 : 0);
      assert.equal(warn.mock.calls[0][0].stage, failureStage);
      assert.ok(!JSON.stringify(task).includes(privateError));
      assert.ok(!JSON.stringify(warn.mock.calls).includes(privateError));
      const next = service.start(f.project.projectId);
      assert.equal(next.conversation?.at(-1)?.summaryRole, 'system');
    } finally {
      await service.close();
      f.database.close();
    }
  },
);
