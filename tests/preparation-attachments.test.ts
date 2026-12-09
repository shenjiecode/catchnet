import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { environmentFixture } from './environment-fixture.js';
import {
  normalizePreparationAttachments,
  preparationAttachments,
} from '../src/server/projects/preparation-attachments.js';
import { createEnvironmentGenerationService } from '../src/server/projects/environment-generation.js';
import { registerProjectAdminRoutes } from '../src/server/projects/admin-routes.js';
import type { AgentSessionInput } from '../src/server/runs/types.js';
import type { GitRepository } from '../src/server/repository/git-repository.js';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNuoAAAAASUVORK5CYII=';
const document = {
  name: '目标.md',
  data: Buffer.from('只验证插件安装，不使用真实账号。').toString('base64'),
};
it('bounds and validates reference attachments without accepting active files or injected metadata', () => {
  assert.equal(normalizePreparationAttachments([document])[0].metadata.mimeType, 'text/plain');
  assert.equal(
    normalizePreparationAttachments([{ name: 'screen.png', data: png }])[0].metadata.mimeType,
    'image/png',
  );
  for (const input of [
    Array(5).fill(document),
    [{ ...document, name: '../file.md' }],
    [{ ...document, name: 'secret.env' }],
    [{ ...document, name: 'fake.png' }],
    [{ ...document, name: 'x.svg' }],
    [{ ...document, id: 'foreign' }],
    [{ ...document, data: '!invalid' }],
    [{ ...document, data: Buffer.alloc(128 * 1024 + 1, 'a').toString('base64') }],
    [{ ...document, data: Buffer.from([255]).toString('base64') }],
    [{ name: 'oversize.png', data: 'A'.repeat(3 * 1024 * 1024) }],
  ])
    assert.throws(() => normalizePreparationAttachments(input));
});

it('encrypts payloads, scopes reads, preserves metadata across restart and prunes unreferenced content', () => {
  const f = environmentFixture();
  try {
    const added = normalizePreparationAttachments([document]);
    const store = preparationAttachments(f.secrets, f.project.projectId);
    store.replace(added, []);
    const raw = JSON.stringify(f.database.prepare('SELECT * FROM secret_entries').all());
    assert.ok(!raw.includes(document.data));
    assert.ok(!raw.includes('只验证插件'));
    assert.equal(
      preparationAttachments(f.secrets, f.project.projectId)
        .get(added[0].metadata.id)
        .toString('utf8'),
      '只验证插件安装，不使用真实账号。',
    );
    const other = f.projects.createVerified({
      displayName: 'B',
      repository: { owner: 'example', name: 'b', githubRepositoryId: '222' },
    });
    assert.throws(() =>
      preparationAttachments(f.secrets, other.projectId).get(added[0].metadata.id),
    );
    store.replace([], []);
    assert.throws(() => store.get(added[0].metadata.id));
    assert.equal(
      f.secrets.resource('preparation-attachments', f.project.projectId).has('content'),
      false,
    );
  } finally {
    f.database.close();
  }
});

it('only provides requested attachments to the current model, records unsupported images, and protects the HTTP preview', async () => {
  const f = environmentFixture();
  f.configuration.update(f.project.projectId, { runtimeMode: 'repository-only' });
  const projectId = f.project.projectId;
  let sessionInput: AgentSessionInput | undefined;
  let supportsImage = false;
  const options = {
    ...f,
    repoRoot: '/repo',
    preparationContext: () => ({ project: { status: 'paused' }, readiness: null }),
    loadSource: async () => ({
      commit: f.commit,
      repository: {
        directory: '/repo',
        listTree: async () => [
          { path: 'docs/scenario-testing/scenarios/PLUGIN-001.md', type: 'blob', mode: '100644' },
        ],
      } as unknown as GitRepository,
    }),
    sessions: {
      async create(input: AgentSessionInput) {
        sessionInput = input;
        return {
          async prompt(message: string) {
            assert.ok(!message.includes(document.data));
            assert.ok(!message.includes(png));
            const context = JSON.parse(message);
            assert.equal(context.preparationContext.project.status, 'paused');
            assert.equal(context.scenarioFiles.paths.length, 1);
            const tool = input.customTools.find((t) => t.name === 'read_preparation_attachment')!;
            const metadata = context.attachments.length
              ? context.attachments
              : context.conversation[0].attachments;
            const text = await tool.execute(
              'text',
              { id: metadata[0].id },
              input.signal,
              undefined,
              { model: { input: ['text'] } } as never,
            );
            assert.ok(JSON.stringify(text.content).includes('只验证插件安装'));
            await assert.rejects(() =>
              tool.execute(
                'foreign',
                { id: 'other-project' },
                input.signal,
                undefined,
                {} as never,
              ),
            );
            if (supportsImage) {
              const image = await tool.execute(
                'image',
                { id: metadata[1].id },
                input.signal,
                undefined,
                { model: { input: ['text', 'image'] } } as never,
              );
              assert.equal(image.content[0].type, 'image');
              assert.equal((image.content[0] as { data: string }).data, png);
            } else
              await assert.rejects(
                () =>
                  tool.execute('image', { id: metadata[1].id }, input.signal, undefined, {
                    model: { input: ['text'] },
                  } as never),
                /不支持读图/,
              );
            await input.customTools
              .find((t) => t.name === 'submit_preparation_summary')!
              .execute(
                'summary',
                { summary: '仅生成准备建议，未执行测试' },
                input.signal,
                undefined,
                {} as never,
              );
          },
          dispose() {},
        };
      },
    },
  };
  let service = createEnvironmentGenerationService(options);
  const app = Fastify();
  try {
    service.start(projectId, {
      requirements: '请看附件',
      attachments: [document, { name: 'screen.png', data: png }],
    });
    await vi.waitFor(() => assert.equal(service.current(projectId)?.status, 'completed'));
    const first = service.current(projectId)!;
    assert.ok(first.attachments?.[0].providedAt);
    assert.equal(first.attachments?.[1].imageUnsupported, true);
    assert.ok(!JSON.stringify(first).includes(png));
    const state = JSON.stringify(
      f.database.prepare('SELECT * FROM project_automation_state').all(),
    );
    assert.ok(!state.includes(document.data));
    assert.ok(!state.includes(png));
    assert.ok(sessionInput?.toolNames.includes('read_preparation_attachment'));
    await service.close();
    service = createEnvironmentGenerationService(options);
    assert.equal(service.current(projectId)?.attachments?.[0].id, first.attachments![0].id);
    await app.register(cookie);
    await registerProjectAdminRoutes(app, {
      ...f,
      environmentGeneration: service,
      readiness: {} as never,
      images: {} as never,
      auth: { authenticate: (token) => token === 'valid' } as never,
    });
    const url = `/api/projects/${projectId}/preparation-attachments/${first.attachments![1].id}`;
    assert.equal((await app.inject({ url })).statusCode, 401);
    const preview = await app.inject({ url, headers: { cookie: 'catchnet_session=valid' } });
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.headers['content-type'], 'image/png');
    assert.equal(preview.headers['x-content-type-options'], 'nosniff');
    assert.equal(preview.rawPayload.toString('base64'), png);
    assert.equal(
      (
        await app.inject({
          url: `/api/projects/${projectId}/preparation-attachments/not-this-project`,
          headers: { cookie: 'catchnet_session=valid' },
        })
      ).statusCode,
      404,
    );
    supportsImage = true;
    service.start(projectId, { replyToTaskId: first.id, requirements: '继续核对' });
    await vi.waitFor(() => assert.equal(service.current(projectId)?.status, 'completed'));
    const next = service.current(projectId)!;
    assert.ok(next.conversation![0].attachments![1].providedAt);
    assert.equal(next.conversation![0].attachments![1].imageUnsupported, false);
    assert.equal(f.configuration.get(projectId).runtimeMode, 'repository-only');
    assert.equal(
      (f.database.prepare('SELECT count(*) AS n FROM test_request_queue').get() as { n: number }).n,
      0,
    );
  } finally {
    await app.close();
    await service.close();
    f.database.close();
  }
});
