import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { environmentFixture } from './environment-fixture.js';
import { loadConfig } from '../src/server/config.js';
import { createProjectApp } from '../src/server/projects/app.js';
import type { DatabaseContext } from '../src/server/db/client.js';
import { migrateLegacyIndexOwnership } from '../src/server/db/migrations/0010-project-index-ownership.js';
import { migrateLegacySecretOwnership } from '../src/server/db/migrations/0013-project-secret-ownership.js';
import { migrateProjectRunImage } from '../src/server/db/migrations/0016-project-run-image.js';
import { migrateProjectReportIndexIdentity } from '../src/server/db/migrations/0017-project-report-index-identity.js';
import { migrateConnectionResources } from '../src/server/db/migrations/0021-connection-resources.js';

it('reads an authenticated source-bound SDK catalog without writes or inference, then probes only an explicitly selected model', async () => {
  const f = environmentFixture();
  f.secrets.deployment().delete('providerApiKey');
  migrateLegacyIndexOwnership(f.database, null);
  migrateLegacySecretOwnership(f.database, 'synthetic-test-key', null);
  migrateProjectRunImage(f.database);
  migrateProjectReportIndexIdentity(f.database);
  migrateConnectionResources(f.database);
  f.database
    .prepare('INSERT INTO system_metadata(key,value,created_at,updated_at) VALUES(?,?,?,?)')
    .run('v061_empty_cutover', 'complete', '2026-01-01', '2026-01-01');
  f.secrets.deployment().set('providerApiKey', 'synthetic-model-key');
  f.deployment.updateHarness({ provider: 'openai' });
  const complete = vi
    .spyOn(ModelRuntime.prototype, 'completeSimple')
    .mockResolvedValue({ stopReason: 'stop' } as never);
  let app: Awaited<ReturnType<typeof createProjectApp>> | undefined;
  try {
    const config = loadConfig({
      NODE_ENV: 'test',
      CATCHNET_DATABASE_PATH: ':memory:',
      CATCHNET_DATA_DIR: '/tmp/catchnet-provider-source-fixture',
      CATCHNET_MASTER_KEY: 'environment-key',
      CATCHNET_ADMIN_PASSWORD: 'synthetic-login-password',
    });
    app = await createProjectApp({
      config,
      database: { sqlite: f.database, close: () => f.database.close() } as DatabaseContext,
      secrets: f.secrets,
      backgroundTasks: false,
    });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'synthetic-login-password' },
    });
    assert.equal(login.statusCode, 200);
    const cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      headers = { cookie };
    const sourceId = f.deployment.getHarness().modelProviders[0].id;
    const catalogUrl = `/api/provider/sources/${sourceId}/catalog`,
      verifyUrl = `/api/provider/sources/${sourceId}/verify`;
    assert.equal((await app.inject({ url: catalogUrl })).statusCode, 401);
    const before = f.database.prepare('SELECT * FROM app_config ORDER BY key').all();
    const catalog = await app.inject({ url: catalogUrl, headers });
    assert.equal(catalog.statusCode, 200);
    assert.equal(catalog.json().provenance, 'sdk-catalog');
    assert.equal(catalog.json().modelInvoked, false);
    assert.ok(catalog.json().models.some((m: { id: string }) => m.id === 'gpt-4'));
    assert.equal(complete.mock.calls.length, 0);
    assert.deepEqual(f.database.prepare('SELECT * FROM app_config ORDER BY key').all(), before);
    assert.equal(f.deployment.getHarness().modelProviders[0].verifiedAt, null);
    for (const payload of [
      {},
      { modelId: 'not-in-sdk' },
      { modelId: 'gpt-4', projectId: f.project.projectId },
    ]) {
      assert.equal(
        (await app.inject({ method: 'POST', url: verifyUrl, headers, payload })).statusCode,
        400,
      );
      assert.equal(complete.mock.calls.length, 0);
    }
    const blocked = await app.inject({
      method: 'POST',
      url: verifyUrl,
      headers: { ...headers, origin: 'https://untrusted.example.test' },
      payload: { modelId: 'gpt-4' },
    });
    assert.equal(blocked.statusCode, 403);
    assert.equal(complete.mock.calls.length, 0);
    const roles = f.deployment.getHarness().agents;
    const success = await app.inject({
      method: 'POST',
      url: verifyUrl,
      headers,
      payload: { modelId: 'gpt-4' },
    });
    assert.equal(success.statusCode, 200);
    assert.equal(success.json().modelId, 'gpt-4');
    assert.equal(complete.mock.calls.length, 1);
    assert.equal(complete.mock.calls[0][0].id, 'gpt-4');
    assert.equal(complete.mock.calls[0][2]?.maxRetries, 0);
    assert.equal(complete.mock.calls[0][2]?.timeoutMs, 15000);
    assert.deepEqual(f.deployment.getHarness().agents, roles);
    assert.ok(f.deployment.getHarness().modelProviders[0].verifiedAt);
    const noProbeRead = await app.inject({ url: catalogUrl, headers });
    assert.equal(noProbeRead.statusCode, 200);
    assert.equal(complete.mock.calls.length, 1);
  } finally {
    if (app) await app.close();
    else f.database.close();
    complete.mockRestore();
  }
});

it('surfaces only upstream protocol status/code, redacts no private body, and does not misclassify every incomplete probe as authentication', async () => {
  const f = environmentFixture();
  f.deployment.updateHarness({ provider: 'openai' });
  const { createProviderAdapter, ProviderError } = await import('../src/server/runs/provider.js');
  const { createDeploymentRuntimeSecretStore } =
    await import('../src/server/projects/runtime-access.js');
  const adapter = createProviderAdapter(
    f.deployment,
    createDeploymentRuntimeSecretStore(f.secrets),
  );
  const runtime = await adapter.getRuntime();
  const complete = vi.spyOn(runtime, 'completeSimple');
  try {
    complete.mockResolvedValue({
      stopReason: 'error',
      errorMessage:
        '401: {"code":"1000","message":"private-provider-body synthetic-provider-key","api_key":"synthetic-provider-key"}',
    } as never);
    await assert.rejects(adapter.verifySource!('default', 'gpt-4'), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, 'AUTHENTICATION_FAILED');
      assert.match(error.message, /HTTP 401/);
      assert.match(error.message, /1000/);
      assert.doesNotMatch(error.message, /private-provider-body|synthetic-provider-key/);
      return true;
    });
    complete.mockResolvedValue({ stopReason: 'length' } as never);
    await assert.rejects(adapter.verifySource!('default', 'gpt-4'), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, 'MODEL_PROBE_FAILED');
      assert.match(error.message, /length/);
      return true;
    });
    complete.mockResolvedValue({
      stopReason: 'error',
      errorMessage: '503: {"error":{"code":"unavailable","message":"private-provider-body"}}',
    } as never);
    await assert.rejects(adapter.verifySource!('default', 'gpt-4'), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, 'MODEL_PROBE_FAILED');
      assert.match(error.message, /HTTP 503/);
      assert.doesNotMatch(error.message, /private-provider-body/);
      return true;
    });
    complete.mockRejectedValue({ name: 'TimeoutError', message: 'private-provider-body' });
    await assert.rejects(adapter.verifySource!('default', 'gpt-4'), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, 'MODEL_PROBE_TIMEOUT');
      assert.doesNotMatch(error.message, /private-provider-body/);
      return true;
    });
  } finally {
    complete.mockRestore();
    f.database.close();
  }
});
