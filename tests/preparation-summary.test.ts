import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import { environmentFixture } from './environment-fixture.js';
import { createEnvironmentGenerationService } from '../src/server/projects/environment-generation.js';
import type { GitRepository } from '../src/server/repository/git-repository.js';

it.each(['managed', 'external', 'repository-only'] as const)(
  '%s preparation may answer without asking questions, generating a draft, or changing configuration',
  async (runtimeMode) => {
    const f = environmentFixture();
    const projectId = f.project.projectId;
    f.configuration.update(projectId, { runtimeMode });
    const before = f.configuration.get(projectId);
    let disposed = 0;
    const service = createEnvironmentGenerationService({
      ...f,
      repoRoot: '/repo',
      loadSource: async () => ({
        commit: f.commit,
        repository: {
          directory: '/repo',
          listTree: async () => [],
        } as unknown as GitRepository,
      }),
      sessions: {
        async create(input) {
          assert.ok(input.systemPrompt.includes('任何运行模式都允许'));
          return {
            async prompt() {
              await input.customTools
                .find((tool) => tool.name === 'submit_preparation_summary')!
                .execute(
                  'summary',
                  { summary: '本轮只回答你的准备问题；没有执行测试或改变设置。' },
                  input.signal,
                  undefined,
                  {} as never,
                );
            },
            dispose() {
              disposed++;
            },
          };
        },
      },
    });
    try {
      const task = service.start(projectId, { requirements: '先解释现有设置，不要生成新方案' });
      await vi.waitFor(() => assert.equal(service.get(projectId, task.id).status, 'completed'));
      const result = service.get(projectId, task.id);
      assert.equal(result.summary, '本轮只回答你的准备问题；没有执行测试或改变设置。');
      assert.equal(result.draft, null);
      assert.deepEqual(result.questions, []);
      assert.throws(() => service.apply(projectId, task.id, {}), /草案不再可用/);
      assert.deepEqual(f.configuration.get(projectId), before);
      assert.equal(disposed, 1);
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
