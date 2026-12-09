import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import { verifyExecutionServer } from '../src/web/pages/verify-execution-server.js';
import type { requestJson } from '../src/web/api.js';
import { environmentFixture } from './environment-fixture.js';
import { createAssistantProposalService } from '../src/server/projects/assistant-proposals.js';
import { normalizePreparationQuestions } from '../src/server/projects/preparation-dialogue.js';

const fingerprint = `SHA256:${'a'.repeat(43)}`;
const target = { id: 'synthetic-server', name: '测试服务器', hostFingerprint: null, revision: 2 };
const ready = { ...target, revision: 4, healthStatus: 'ready', remoteExecutionEnabled: true };
const request = (mock: ReturnType<typeof vi.fn>) => mock as typeof requestJson;
it('automatically trusts the first fingerprint and checks without a confirmation prompt', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce({ fingerprint, trust: 'new', revision: 2 })
    .mockResolvedValueOnce({ server: { ...target, revision: 3 } })
    .mockResolvedValueOnce({ server: ready });
  const confirm = vi.fn(async () => true),
    activity = vi.fn();
  assert.equal(
    (await verifyExecutionServer(target, confirm, activity, request(api)))?.healthStatus,
    'ready',
  );
  assert.deepEqual(
    api.mock.calls.map((call) => call[1].method),
    ['POST', 'PUT', 'POST'],
  );
  assert.equal(JSON.parse(api.mock.calls[1][1].body).revision, 2);
  assert.equal(JSON.parse(api.mock.calls[2][1].body).revision, 3);
  assert.equal(confirm.mock.calls.length, 0);
  assert.equal(JSON.parse(api.mock.calls[1][1].body).trustOnFirstUse, true);
});
it('never automatically overwrites a changed fingerprint, even with a stale unpinned UI snapshot', async () => {
  const api = vi.fn().mockResolvedValue({ fingerprint, trust: 'changed', revision: 2 });
  const confirm = vi.fn(async () => false);
  assert.equal(await verifyExecutionServer(target, confirm, () => undefined, request(api)), null);
  assert.equal(api.mock.calls.length, 1);
  assert.equal((confirm.mock.calls[0] as unknown as [{ danger: boolean }])[0].danger, true);
});
it('reuses confirmed trust without prompting and does not retry a failed check', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce({ fingerprint, trust: 'matches', revision: 2 })
    .mockRejectedValueOnce(new Error('synthetic check failure'));
  const confirm = vi.fn(async () => true);
  await assert.rejects(
    () => verifyExecutionServer(target, confirm, () => undefined, request(api)),
    /synthetic check failure/,
  );
  assert.equal(confirm.mock.calls.length, 0);
  assert.equal(api.mock.calls.length, 2);
});
it('only replaces a changed pin after explicit approval', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce({ fingerprint, trust: 'changed', revision: 2 })
    .mockResolvedValueOnce({ server: { ...target, revision: 3 } })
    .mockResolvedValueOnce({ server: ready });
  const confirm = vi.fn(async () => true);
  await verifyExecutionServer(target, confirm, () => undefined, request(api));
  assert.equal(confirm.mock.calls.length, 1);
  assert.equal(JSON.parse(api.mock.calls[1][1].body).trustOnFirstUse, false);
});
it('fails closed if the server response lacks an authoritative trust decision', async () => {
  const api = vi.fn().mockResolvedValueOnce({ fingerprint, confirmed: false, revision: 2 });
  await assert.rejects(
    () =>
      verifyExecutionServer(
        target,
        async () => true,
        () => undefined,
        request(api),
      ),
    /状态已变化或不完整/,
  );
  assert.equal(api.mock.calls.length, 1);
});
it('does not turn a non-ready owner result into verification success', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce({ fingerprint, trust: 'matches', revision: 2 })
    .mockResolvedValueOnce({
      server: { ...ready, healthStatus: 'unverified', remoteExecutionEnabled: false },
    });
  await assert.rejects(
    () =>
      verifyExecutionServer(
        target,
        async () => true,
        () => undefined,
        request(api),
      ),
    /尚未启用/,
  );
});
it('binds check results/failures to one unchanged resource and validates targeted dialogue IDs', () => {
  const f = environmentFixture();
  try {
    const created = f.resources.createExecutionServer({
      name: 'synthetic-server',
      host: 'test.invalid',
      port: 22,
      username: 'tester',
      authType: 'password',
      password: 'synthetic-server-secret',
    });
    const pinned = f.resources.confirmExecutionServerFingerprint(created.id, fingerprint, {
      revision: created.revision,
      firstUseOnly: true,
    });
    assert.throws(
      () =>
        f.resources.confirmExecutionServerFingerprint(created.id, `SHA256:${'b'.repeat(43)}`, {
          revision: pinned.revision,
          firstUseOnly: true,
        }),
      /不能自动覆盖/,
    );
    assert.equal(f.resources.list().executionServers[0].hostFingerprint, fingerprint);
    const updated = f.resources.updateExecutionServer(created.id, { name: 'updated-server' });
    assert.throws(
      () =>
        f.resources.recordExecutionServerCheck(created.id, {
          fingerprint,
          capabilities: { dockerVersion: 'test' },
          revision: pinned.revision,
        }),
      /配置已变化/,
    );
    f.resources.recordExecutionServerCheck(created.id, {
      fingerprint,
      capabilities: { dockerVersion: 'test' },
      revision: updated.revision,
    });
    f.resources.recordExecutionServerCheckFailure(created.id, pinned.revision);
    assert.equal(f.resources.list().executionServers[0].remoteExecutionEnabled, true);
    f.resources.recordExecutionServerCheckFailure(created.id, updated.revision);
    assert.equal(f.resources.list().executionServers[0].remoteExecutionEnabled, false);
    const service = createAssistantProposalService(f);
    const question = {
      summary: '验证已有服务器',
      questions: [
        {
          kind: 'action',
          action: 'servers',
          resourceId: created.id,
          prompt: '验证服务器',
          reason: '需要确认执行能力',
        },
      ],
    };
    assert.equal(
      normalizePreparationQuestions(question, { kind: 'global' }).questions[0].resourceId,
      created.id,
    );
    assert.doesNotThrow(() => service.assertResourceTarget('servers', created.id));
    assert.throws(() => service.assertResourceTarget('github', created.id), /不存在/);
    assert.throws(
      () =>
        normalizePreparationQuestions(question, {
          kind: 'project',
          projectId: f.project.projectId,
        }),
      /当前助手范围/,
    );
  } finally {
    f.database.close();
  }
});
