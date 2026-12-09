import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { it, vi } from 'vitest';
import { TEST_PNG } from './acceptance/local-evidence.js';
import { environmentFixture } from './environment-fixture.js';
import { createProjectRunWorkspaceStore, createRunId } from '../src/server/runs/workspace.js';
import { createProjectRunStore } from '../src/server/runs/store.js';
import {
  createRunEvidenceStore,
  createReviewerEvidenceTools,
} from '../src/server/runs/evidence.js';
import {
  createProjectEvidenceAdapter,
  createProjectLocalEvidenceAdapter,
  LocalEvidenceError,
} from '../src/server/storage/local-evidence.js';
import { OssError } from '../src/server/storage/oss.js';
import { createLiveProjectReadinessAdapters } from '../src/server/projects/readiness-adapters.js';
import { registerProjectRunRoutes } from '../src/server/projects/run-routes.js';
import { SESSION_COOKIE_NAME, type AuthService } from '../src/server/security/auth.js';
import type { ProjectAutomationDispatcher } from '../src/server/automation/project-dispatcher.js';

async function fixture() {
  const f = environmentFixture(),
    root = await mkdtemp(join(tmpdir(), 'catchnet-local-evidence-'));
  const workspaces = createProjectRunWorkspaceStore(f.database, root, f.project.projectId),
    runId = createRunId(),
    workspace = await workspaces.create(runId);
  const adapter = createProjectEvidenceAdapter(
    f.database,
    f.project.projectId,
    f.deployment,
    f.secrets,
    root,
    'https://catchnet.example',
  );
  const evidence = createRunEvidenceStore(workspace, adapter, {
    reviewSecrets: () => ['synthetic-private-value'],
  });
  return {
    ...f,
    root,
    workspaces,
    runId,
    workspace,
    adapter,
    evidence,
    close: async () => {
      f.database.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
async function image(f: Awaited<ReturnType<typeof fixture>>) {
  await writeFile(join(f.workspace.evidenceDirectory, 'view.png'), TEST_PNG);
  return f.evidence.upload('view.png');
}
async function complete(
  f: Awaited<ReturnType<typeof fixture>>,
  references: Awaited<ReturnType<typeof image>>[],
) {
  for (const name of ['plan.md', 'execution.md', 'review.md', 'report.md'])
    await writeFile(join(f.workspace.runningDirectory, name), '# Synthetic local report');
  await f.workspace.finalize();
  return createProjectRunStore(f.database, f.project.projectId).importCompleted({
    runId: f.runId,
    trigger: 'manual',
    baseCommit: null,
    targetCommit: 'a'.repeat(40),
    includedCommits: [],
    result: 'passed',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T01:00:00.000Z',
    completedDirectory: f.workspace.completedDirectory,
    artifacts: { 'report.md': '# Synthetic local report' },
    scenarioResults: [],
    confirmedBugs: [],
    evidence: references,
  });
}
it('defaults to local immutable evidence and lets the reviewer read exact bytes after producer cleanup', async () => {
  const f = await fixture();
  try {
    assert.equal(f.adapter.storageKind, 'local');
    assert.equal((await f.adapter.checkConnectivity()).status, 'ok');
    const ref = await image(f);
    assert.equal(ref.storage, 'local');
    assert.ok(
      ref.url.startsWith(
        `https://catchnet.example/api/projects/${f.project.projectId}/runs/${f.runId}/evidence/`,
      ),
    );
    await writeFile(
      join(f.workspace.evidenceDirectory, 'view.png'),
      Buffer.from('changed producer'),
    );
    await f.evidence.cleanupLocal();
    assert.ok((await f.evidence.readUploaded!('view.png')).body.equals(TEST_PNG));
    const tool = createReviewerEvidenceTools(f.evidence).find(
      (t) => t.name === 'read_evidence_image',
    )!;
    const result = await tool.execute(
      'synthetic',
      { filename: 'view.png' },
      undefined,
      undefined,
      {} as never,
    );
    assert.ok(result.content.some((c) => c.type === 'image'));
    assert.equal(ref.sha256, createHash('sha256').update(TEST_PNG).digest('hex'));
  } finally {
    await f.close();
  }
});
it('uses the same evidence after running-to-completed rename and reports expiry without rewriting the result', async () => {
  const f = await fixture();
  try {
    const ref = await image(f);
    await complete(f, [ref]);
    const reopened = createProjectLocalEvidenceAdapter(f.database, f.project.projectId, f.root);
    assert.ok((await reopened.getObject(ref.objectKey)).body.equals(TEST_PNG));
    await f.workspaces.remove(f.runId, 'completed');
    await assert.rejects(
      () => reopened.getObject(ref.objectKey),
      (e) => e instanceof LocalEvidenceError && e.code === 'unavailable',
    );
    assert.equal(
      createProjectRunStore(f.database, f.project.projectId).get(f.runId)?.result,
      'passed',
    );
  } finally {
    await f.close();
  }
});
it('rejects overwrites, modified snapshots, symlinks and cross-project keys instead of reading producer fallback', async () => {
  const f = await fixture();
  try {
    const ref = await image(f);
    await f.adapter.putObject(ref.objectKey, TEST_PNG, 'image/png');
    await assert.rejects(
      () => f.adapter.putObject(ref.objectKey, Buffer.from('replacement'), 'image/png'),
      /不能覆盖/,
    );
    const b = f.projects.createVerified({
      displayName: 'B',
      repository: { githubRepositoryId: '222', owner: 'example', name: 'b' },
    });
    const other = createProjectLocalEvidenceAdapter(f.database, b.projectId, f.root);
    await assert.rejects(() => other.getObject(ref.objectKey), /当前项目/);
    assert.throws(() => f.adapter.objectKey(f.runId, '../secret.png'), /无效/);
    const published = join(f.workspace.runningDirectory, 'stored-evidence');
    const path = join(published, (await readdir(published))[0]);
    await writeFile(path, Buffer.from('corrupted stored bytes'));
    await assert.rejects(() => f.evidence.readUploaded!('view.png'), /完整性/);
    assert.ok((f.evidence.readFailureCount?.() ?? 0) > 0);
    await rm(path);
    const outside = join(f.root, 'outside');
    await writeFile(outside, TEST_PNG);
    await symlink(outside, path);
    await assert.rejects(() => f.adapter.getObject(ref.objectKey), /本机证据/);
  } finally {
    await f.close();
  }
});
it('retains existing redaction and constrained command evidence in local mode', async () => {
  const f = await fixture();
  try {
    const id = await f.evidence.captureCommand(
      'synthetic command',
      'a'.repeat(40),
      { error: 'synthetic-private-value' },
      ['synthetic-private-value'],
    );
    const saved = await f.evidence.upload(id);
    const body = (await f.evidence.readUploaded!(id)).body.toString('utf8');
    assert.equal(saved.storage, 'local');
    assert.ok(!body.includes('synthetic-private-value'));
    assert.ok((await f.evidence.readCommandEvidence(id)).length > 0);
  } finally {
    await f.close();
  }
});
it('makes missing OSS optional, but rejects unusable local storage and broken explicitly configured cloud storage', async () => {
  const f = await fixture();
  try {
    const local = vi.fn(async () => true),
      cloud = vi.fn(async () => false);
    const dependencies = createLiveProjectReadinessAdapters({
      ...f,
      repoRoot: f.root,
      checkExecution: async () => true,
      checkProvider: async () => true,
      checkBrowser: async () => true,
      checkLocalEvidence: local,
      checkOss: cloud,
    });
    assert.equal(
      (await dependencies.checkDeployment(f.project, f.configuration.get(f.project.projectId)))
        .status,
      'ok',
    );
    assert.equal(cloud.mock.calls.length, 0);
    local.mockResolvedValueOnce(false);
    assert.equal(
      (await dependencies.checkDeployment(f.project, f.configuration.get(f.project.projectId)))
        .status,
      'failed',
    );
    f.deployment.updateHarness({
      oss: { endpoint: 'https://oss.example', region: 'test-region', bucket: 'test-bucket' },
    });
    f.secrets.deployment().set('ossAccessKeyId', 'synthetic-access');
    f.secrets.deployment().set('ossAccessKeySecret', 'synthetic-secret');
    assert.equal(
      (await dependencies.checkDeployment(f.project, f.configuration.get(f.project.projectId)))
        .status,
      'failed',
    );
    assert.equal(cloud.mock.calls.length, 1);
    const selected = createProjectEvidenceAdapter(
      f.database,
      f.project.projectId,
      f.deployment,
      f.secrets,
      f.root,
    );
    assert.notEqual(selected.storageKind, 'local');
    selected.putObject = async () => {
      throw new OssError(
        'OSS_REQUEST_FAILED',
        'synthetic authentication failure',
        'authentication',
      );
    };
    const store = createRunEvidenceStore(f.workspace, selected);
    await writeFile(join(f.workspace.evidenceDirectory, 'cloud.png'), TEST_PNG);
    await assert.rejects(() => store.upload('cloud.png'), /authentication/);
  } finally {
    await f.close();
  }
});
it('allows enabling cloud after local history but retains the destination guard for cloud history', async () => {
  const f = await fixture();
  try {
    const ref = await image(f);
    await complete(f, [ref]);
    assert.doesNotThrow(() =>
      f.deployment.updateHarness({
        oss: { endpoint: 'https://oss.example', region: 'test', bucket: 'bucket-a' },
      }),
    );
    f.database
      .prepare('UPDATE run_store_runs SET evidence_json=? WHERE project_id=? AND run_id=?')
      .run(
        JSON.stringify([{ ...ref, storage: undefined, objectKey: 'prefix/cloud.png' }]),
        f.project.projectId,
        f.runId,
      );
    assert.throws(
      () => f.deployment.updateHarness({ oss: { bucket: 'bucket-b' } }),
      /不能原位修改/,
    );
  } finally {
    await f.close();
  }
});
it('serves only registered authenticated project evidence, detects damage and returns explicit unavailability after retention', async () => {
  const f = await fixture(),
    app = Fastify({ routerOptions: { maxParamLength: 2048 } });
  try {
    const ref = await image(f);
    await complete(f, [ref]);
    await app.register(cookie);
    app.setErrorHandler((error, _request, reply) => {
      const e = error as Error & { statusCode?: number; code?: string };
      reply.status(e.statusCode ?? 500).send({ error: { code: e.code, message: e.message } });
    });
    await registerProjectRunRoutes(app, {
      database: f.database,
      auth: { authenticate: (value: string) => value === 'synthetic' } as unknown as AuthService,
      projects: f.projects,
      dispatcher: { getActiveRun: async () => null } as unknown as ProjectAutomationDispatcher,
      reportRoot: f.root,
      readEvidence: async (projectId, key) =>
        createProjectLocalEvidenceAdapter(f.database, projectId, f.root).getObject(key),
    });
    const url = new URL(ref.url).pathname,
      headers = { cookie: `${SESSION_COOKIE_NAME}=synthetic` };
    assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401);
    const ok = await app.inject({ method: 'GET', url, headers });
    assert.equal(ok.statusCode, 200);
    assert.ok(ok.rawPayload.equals(TEST_PNG));
    const b = f.projects.createVerified({
      displayName: 'B',
      repository: { githubRepositoryId: '222', owner: 'example', name: 'b' },
    });
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: url.replace(f.project.projectId, b.projectId),
          headers,
        })
      ).statusCode,
      404,
    );
    const folder = join(f.workspace.completedDirectory, 'stored-evidence'),
      path = join(folder, (await readdir(folder))[0]);
    await writeFile(path, Buffer.from('corrupt'));
    assert.equal((await app.inject({ method: 'GET', url, headers })).statusCode, 409);
    await f.workspaces.remove(f.runId, 'completed');
    const gone = await app.inject({ method: 'GET', url, headers });
    assert.equal(gone.statusCode, 410);
    assert.match(gone.json().error.message, /报告和测试结论仍保留/);
  } finally {
    await app.close();
    await f.close();
  }
});
