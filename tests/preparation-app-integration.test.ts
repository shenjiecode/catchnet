import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { it, vi } from 'vitest';
import { loadConfig } from '../src/server/config.js';
import { openDatabase } from '../src/server/db/client.js';
import { runMigrations, ensureSystemMetadata } from '../src/server/db/migrate.js';
import { projectIdentityMigration } from '../src/server/db/migrations/0009-project-identity.js';
import { migrateLegacyIndexOwnership } from '../src/server/db/migrations/0010-project-index-ownership.js';
import { migrateLegacyRunOwnership } from '../src/server/db/migrations/0011-project-run-ownership.js';
import { migrateLegacyConfigurationOwnership } from '../src/server/db/migrations/0012-project-configuration-ownership.js';
import { migrateLegacySecretOwnership } from '../src/server/db/migrations/0013-project-secret-ownership.js';
import { migrateProjectQueueContext } from '../src/server/db/migrations/0014-project-queue-context.js';
import { migrateProjectImageState } from '../src/server/db/migrations/0015-project-image-state.js';
import { migrateProjectRunImage } from '../src/server/db/migrations/0016-project-run-image.js';
import { migrateProjectReportIndexIdentity } from '../src/server/db/migrations/0017-project-report-index-identity.js';
import { migrateConnectionResources } from '../src/server/db/migrations/0021-connection-resources.js';
import { migrateExecutionRuntime } from '../src/server/db/migrations/0022-execution-runtime.js';
import { createProjectApp } from '../src/server/projects/app.js';
import { createProjectStore } from '../src/server/projects/store.js';
import { createProjectConfigurationStore } from '../src/server/projects/configuration.js';
import { createDeploymentConfigurationStore } from '../src/server/projects/deployment-configuration.js';
import { GitRepository } from '../src/server/repository/git-repository.js';
import { GitHubClient } from '../src/server/repository/github.js';
import * as agentSession from '../src/server/runs/agent-session.js';
import type { AgentSessionFactory } from '../src/server/runs/types.js';
import { createScopedSecretStore } from '../src/server/security/scoped-secret-store.js';

it('starts preparation through the real project app without accessing legacy repository settings or running connectivity checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'catchnet-preparation-app-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    CATCHNET_DATA_DIR: root,
    CATCHNET_DATABASE_PATH: ':memory:',
    CATCHNET_ADMIN_PASSWORD: 'synthetic-password-123',
    CATCHNET_MASTER_KEY: 'synthetic-key',
  });
  const database = openDatabase(config);
  const db = database.sqlite;
  let app: Awaited<ReturnType<typeof createProjectApp>> | undefined;
  try {
    runMigrations(db);
    ensureSystemMetadata(db, { appVersion: 'fixture' });
    runMigrations(db, [projectIdentityMigration]);
    migrateLegacyIndexOwnership(db, null);
    migrateLegacyRunOwnership(db, null);
    migrateLegacyConfigurationOwnership(db, null);
    migrateLegacySecretOwnership(db, config.masterKey, null);
    migrateProjectQueueContext(db);
    migrateProjectImageState(db);
    migrateProjectRunImage(db);
    migrateProjectReportIndexIdentity(db);
    migrateConnectionResources(db);
    migrateExecutionRuntime(db);
    db.prepare(
      'INSERT INTO system_metadata (key,value,created_at,updated_at) VALUES (?,?,?,?)',
    ).run('v061_empty_cutover', 'complete', '2026-01-01', '2026-01-01');
    const project = createProjectStore(db).createVerified({
      displayName: 'Synthetic preparation',
      repository: { githubRepositoryId: '777', owner: 'example', name: 'preparation' },
    });
    const before = createProjectConfigurationStore(db).get(project.projectId);
    assert.throws(() => createDeploymentConfigurationStore(db, config).getRepository(), /项目入口/);
    createDeploymentConfigurationStore(db, config).updateHarness({
      provider: 'synthetic',
      agents: { assistant: { model: 'synthetic-assistant', thinking: 'max' } },
    });
    createScopedSecretStore(db, 'synthetic-key')
      .deployment()
      .set('providerApiKey', 'synthetic-provider-key');
    const checkedAt = '2026-01-02T00:00:00.000Z';
    db.prepare(
      'INSERT INTO connectivity_check_results(check_id,status,message,checked_at,latency_ms) VALUES (?,?,?,?,?)',
    ).run('provider-model', 'ok', 'private-check-detail-canary', checkedAt, 1);
    db.prepare(
      'INSERT INTO connectivity_check_results(check_id,status,message,checked_at,latency_ms) VALUES (?,?,?,?,?)',
    ).run('test-environment-url', 'ok', 'legacy-check-canary', checkedAt, 1);
    const checksBefore = db
      .prepare('SELECT * FROM connectivity_check_results ORDER BY check_id')
      .all();
    const directory = join(config.repoDir, 'projects', project.projectId, 'repo');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'package.json'), '{"scripts":{"test":"node --test"}}');
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
    git('init', '-b', 'main');
    git('add', 'package.json');
    git(
      '-c',
      'user.name=Synthetic',
      '-c',
      'user.email=synthetic@example.test',
      'commit',
      '-m',
      'fixture',
    );
    const commit = git('rev-parse', 'HEAD');
    // Only external transport and the model are substituted; app assembly, config boundaries,
    // source-tree/file reading, context construction, HTTP routes and persistence are real.
    vi.spyOn(GitRepository.prototype, 'fetch').mockResolvedValue();
    vi.spyOn(GitRepository.prototype, 'remoteBranchHead').mockImplementation(async (branch) =>
      branch === 'main' ? commit : null,
    );
    vi.spyOn(GitHubClient.prototype, 'readRepository').mockResolvedValue({
      fullName: 'example/preparation',
      defaultBranch: 'main',
      private: false,
      hasIssues: true,
      oauthScopes: [],
      permissions: { pull: true },
    });
    const create = vi.fn<AgentSessionFactory['create']>(async (input) => {
      const context = JSON.parse(input.userMessage);
      assert.equal(context.targetCommit, commit);
      assert.equal(context.preparationContext.project.name, project.displayName);
      assert.deepEqual(context.preparationContext.sharedChecks, [
        { id: 'provider-model', status: 'ok', checkedAt },
        { id: 'playwright-mcp', status: 'not_checked', checkedAt: null },
        { id: 'oss', status: 'not_checked', checkedAt: null },
      ]);
      assert.ok(!input.userMessage.includes('private-check-detail-canary'));
      assert.ok(!input.userMessage.includes('legacy-check-canary'));
      return {
        async prompt() {
          const read = await input.customTools
            .find((tool) => tool.name === 'read_project_file')!
            .execute('source', { path: 'package.json' }, input.signal, undefined, {} as never);
          assert.ok(JSON.stringify(read.content).includes('node --test'));
          await input.customTools
            .find((tool) => tool.name === 'submit_preparation_summary')!
            .execute(
              'summary',
              { summary: '已读取项目测试入口；没有运行测试（合成回复）。' },
              input.signal,
              undefined,
              {} as never,
            );
        },
        dispose() {},
      };
    });
    vi.spyOn(agentSession, 'createPiAgentSessionFactory').mockReturnValue({ create });
    app = await createProjectApp({
      config,
      database,
      logger: pino({ level: 'silent' }),
      backgroundTasks: false,
    });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'synthetic-password-123' },
    });
    assert.equal(login.statusCode, 200);
    const cookie = login.headers['set-cookie']!.toString().split(';')[0];
    const base = `/api/projects/${project.projectId}/environment-generation`;
    const setup = createDeploymentConfigurationStore(db, config);
    setup.updateHarness({ agents: { assistant: { model: '' } } });
    const blocked = await app.inject({
      method: 'POST',
      url: base,
      headers: { cookie },
      payload: { requirements: 'must not start' },
    });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error.code, 'ASSISTANT_NOT_CONFIGURED');
    assert.equal(create.mock.calls.length, 0);
    setup.updateHarness({ agents: { assistant: { model: 'synthetic-assistant' } } });
    const started = await app.inject({
      method: 'POST',
      url: base,
      headers: { cookie },
      payload: { requirements: '了解项目并给出准备建议' },
    });
    assert.equal(started.statusCode, 202);
    const taskId = started.json().task.id;
    await vi.waitFor(async () => {
      const response = await app!.inject({
        method: 'GET',
        url: `${base}/${taskId}`,
        headers: { cookie },
      });
      assert.equal(response.statusCode, 200);
      const task = response.json().task;
      assert.equal(task.status, 'completed', task.error);
      assert.equal(task.targetCommit, commit);
      assert.equal(task.filesRead, 1);
      assert.equal(task.draft, null);
    });
    assert.equal(create.mock.calls.length, 1);
    assert.deepEqual(createProjectConfigurationStore(db).get(project.projectId), before);
    assert.deepEqual(
      db.prepare('SELECT * FROM connectivity_check_results ORDER BY check_id').all(),
      checksBefore,
    );
    assert.equal(
      (db.prepare('SELECT count(*) AS n FROM test_request_queue').get() as { n: number }).n,
      0,
    );
  } finally {
    await app?.close();
    database.close();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
});
