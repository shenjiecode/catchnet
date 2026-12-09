import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import {
  saveAssistantFields,
  saveAssistantOssCredentials,
  type PreparedAssistantFieldSave,
} from '../src/web/components/save-assistant-fields';
import type { AssistantProposal } from '../src/shared/assistant-fields';
import type { requestJson } from '../src/web/api';
const endpoint = '/api/assistant/global/task',
  changes = [{ field: 'local.retentionDays', value: 7 }];
const proposal = (warnings: string[] = []): AssistantProposal => ({
  id: 'prepared',
  scope: { kind: 'global' },
  revision: 'r1',
  reason: '合成保存',
  impact: '',
  warnings,
  changes: [{ ...changes[0], label: '保留天数', current: 1 }],
  status: 'pending',
  createdAt: 'synthetic',
});
it('commits a normal form save in one user action without asking for preview or confirmation', async () => {
  const p = proposal(),
    confirm = vi.fn(async () => true),
    onPrepared = vi.fn(),
    calls: string[] = [];
  const request = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url.endsWith('/proposal')) {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.proposal.changes, changes);
      assert.equal(body.revision, 'r1');
      assert.ok(!body.proposal.impact);
      return { task: { proposal: p } };
    }
    return { task: { proposal: { ...p, status: 'saved' } } };
  }) as typeof requestJson;
  const result = await saveAssistantFields(endpoint, 'r1', changes, confirm, {
    onPrepared,
    request,
  });
  assert.equal(result?.status, 'saved');
  assert.deepEqual(calls, [`${endpoint}/proposal`, `${endpoint}/proposals/prepared/save`]);
  assert.equal(confirm.mock.calls.length, 0);
  assert.equal(onPrepared.mock.calls.length, 1);
});
it('asks only about authoritative risks and cancelling does not commit or discard the draft', async () => {
  const p = proposal(['本机保留期缩短，超期证据可能清理。']),
    calls: string[] = [],
    confirm = vi.fn(async () => false);
  let pending: PreparedAssistantFieldSave | undefined;
  const request = (async (url: string) => {
    calls.push(url);
    return { task: { proposal: p } };
  }) as typeof requestJson;
  assert.equal(
    await saveAssistantFields(endpoint, 'r1', changes, confirm, {
      onPrepared: (v) => (pending = v),
      request,
    }),
    null,
  );
  assert.equal(calls.length, 1);
  assert.equal(confirm.mock.calls.length, 1);
  assert.ok(pending);
  assert.deepEqual(pending.changes, changes);
  assert.deepEqual(changes, [{ field: 'local.retentionDays', value: 7 }]);
});
it('retains the prepared id for idempotent retry after a lost commit response', async () => {
  const p = proposal(),
    confirm = vi.fn(async () => true),
    calls: string[] = [];
  let pending: PreparedAssistantFieldSave | undefined,
    fail = true;
  const request = (async (url: string) => {
    calls.push(url);
    if (url.endsWith('/proposal')) return { task: { proposal: p } };
    if (fail) {
      fail = false;
      throw new Error('synthetic lost response');
    }
    return { task: { proposal: { ...p, status: 'saved' } } };
  }) as typeof requestJson;
  const onPrepared = (v: PreparedAssistantFieldSave) => {
    pending = v;
  };
  await assert.rejects(
    () => saveAssistantFields(endpoint, 'r1', changes, confirm, { onPrepared, request }),
    /lost response/,
  );
  assert.equal(
    (await saveAssistantFields(endpoint, 'r1', changes, confirm, { pending, onPrepared, request }))
      ?.status,
    'saved',
  );
  assert.deepEqual(calls, [
    `${endpoint}/proposal`,
    `${endpoint}/proposals/prepared/save`,
    `${endpoint}/proposals/prepared/save`,
  ]);
});
it.each(['endpoint', 'revision', 'changes'] as const)(
  'never reuses a prepared write after %s changes',
  async (changed) => {
    const p = proposal(),
      confirm = vi.fn(async () => true),
      calls: string[] = [];
    const pending = { endpoint, revision: 'r1', changes, proposal: p };
    const nextEndpoint =
      changed === 'endpoint' ? '/api/projects/p/environment-generation/task2' : endpoint;
    const nextRevision = changed === 'revision' ? 'r2' : 'r1',
      nextChanges = changed === 'changes' ? [{ field: 'local.retentionDays', value: 8 }] : changes;
    const request = (async (url: string) => {
      calls.push(url);
      return {
        task: { proposal: { ...p, status: url.endsWith('/proposal') ? 'pending' : 'saved' } },
      };
    }) as typeof requestJson;
    await saveAssistantFields(nextEndpoint, nextRevision, nextChanges, confirm, {
      pending,
      onPrepared: () => undefined,
      request,
    });
    assert.equal(calls[0], `${nextEndpoint}/proposal`);
  },
);
it('saves paired OSS credentials using only fixed Secret Store owners, preserving the failed remainder for retry', async () => {
  const values: Record<string, string> = {
    ossAccessKeyId: 'synthetic-id',
    ossAccessKeySecret: 'synthetic-secret',
    providerApiKey: 'must-not-send',
  };
  const saved: string[] = [],
    calls: Array<{ url: string; body: unknown }> = [];
  let fail = true;
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    if (url.endsWith('ossAccessKeySecret') && fail) {
      fail = false;
      throw new Error('synthetic secret failure');
    }
    return {};
  }) as typeof requestJson;
  const onSaved = (key: string) => {
    saved.push(key);
    delete values[key];
  };
  await assert.rejects(
    () => saveAssistantOssCredentials(values, onSaved, request),
    /secret failure/,
  );
  assert.deepEqual(saved, ['ossAccessKeyId']);
  assert.equal(values.ossAccessKeySecret, 'synthetic-secret');
  await saveAssistantOssCredentials(values, onSaved, request);
  assert.deepEqual(saved, ['ossAccessKeyId', 'ossAccessKeySecret']);
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      '/api/deployment/secrets/ossAccessKeyId',
      '/api/deployment/secrets/ossAccessKeySecret',
      '/api/deployment/secrets/ossAccessKeySecret',
    ],
  );
  assert.ok(!JSON.stringify(calls).includes('must-not-send'));
});
it('does not turn an invalid or stale response into save success', async () => {
  const p = proposal(),
    confirm = vi.fn(async () => true);
  const request = (async () => ({ task: { proposal: p } })) as typeof requestJson;
  await assert.rejects(
    () =>
      saveAssistantFields(endpoint, 'r1', changes, confirm, {
        onPrepared: () => undefined,
        request,
      }),
    /无法确认保存结果/,
  );
});
