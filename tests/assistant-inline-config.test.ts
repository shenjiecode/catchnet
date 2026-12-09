import { strict as assert } from 'node:assert';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, it, vi } from 'vitest';
import { AssistantFields } from '../src/web/components/AssistantFields';
import { PreparationQuestions } from '../src/web/components/PreparationQuestions';
import { AppMessageProvider } from '../src/web/components/AppMessageProvider';
import { AppDialogProvider } from '../src/web/components/AppDialogProvider';
import {
  GLOBAL_ASSISTANT_ACTION_FIELDS,
  allowedAssistantFields,
} from '../src/shared/assistant-fields';
import type { PreparationAction } from '../src/shared/preparation-dialogue';

const testResources = vi.hoisted(() => ({
  githubCredentials: [] as unknown[],
  executionServers: [] as unknown[],
}));
vi.mock('../src/web/app/navigation', () => ({ useNavigationBlocker: () => undefined }));
vi.mock('../src/web/app/resource', () => ({
  useResource: (key: string) => ({
    value:
      key === 'connection-resources'
        ? testResources
        : key === 'system-settings'
          ? { runtime: { maxConcurrentProjects: 2 } }
          : {
              revision: 'synthetic',
              values: {
                'local.retentionDays': 1,
                'mcp.enabled': true,
                'mcp.timeoutMs': 30000,
                'oss.endpoint': '',
                'oss.region': '',
                'oss.bucket': '',
                'oss.publicBaseUrl': '',
                'oss.objectPrefix': '',
                'oss.accessMode': 'private',
              },
            },
    loading: false,
    error: '',
    reload: () => undefined,
  }),
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const render = (node: React.ReactElement) =>
  renderToStaticMarkup(
    React.createElement(
      AppMessageProvider,
      null,
      React.createElement(AppDialogProvider, null, node),
    ),
  );

it('keeps credentials, servers and routine system editing inside owned forms, not navigation links', () => {
  for (const [field, label] of [
    ['github-credentials', '保存 GitHub 凭据'],
    ['execution-servers', '保存并验证服务器'],
    ['system-settings', '保存调度设置'],
  ]) {
    const html = render(
      React.createElement(AssistantFields, {
        scope: { kind: 'global' },
        fields: [field],
        taskId: 'synthetic',
        disabled: false,
        onSaved: () => undefined,
      }),
    );
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /<a\b|独立的受控管理入口|<h2>启动配置/);
    if (field === 'github-credentials') assert.match(html, /type="password"/);
    if (field === 'execution-servers') assert.match(html, /SSH 私钥/);
  }
});
it('focuses an existing server card instead of repeating an empty registration form', () => {
  testResources.executionServers = ['a', 'b'].map((id) => ({
    id,
    name: `server-${id}`,
    host: 'test.invalid',
    port: 22,
    username: 'tester',
    authType: 'password',
    capacity: 1,
    credentialConfigured: true,
    healthStatus: 'unverified',
    remoteExecutionEnabled: false,
    hostFingerprint: null,
  }));
  try {
    const html = render(
      React.createElement(AssistantFields, {
        scope: { kind: 'global' },
        fields: ['execution-servers'],
        resourceId: 'a',
        taskId: 'synthetic',
        disabled: false,
        onSaved: () => undefined,
      }),
    );
    assert.match(html, /server-a/);
    assert.doesNotMatch(html, /server-b|主机 \/ IP|保存并验证服务器/);
    assert.match(html, /验证并启用/);
  } finally {
    testResources.executionServers = [];
  }
});
it('all global action fallbacks render full-width controlled fields without leaving the conversation', () => {
  const allowed = allowedAssistantFields({ kind: 'global' });
  assert.deepEqual(
    Object.keys(GLOBAL_ASSISTANT_ACTION_FIELDS).sort(),
    ['models', 'github', 'servers', 'browser', 'object-storage', 'local-data', 'system'].sort(),
  );
  for (const [action, expected] of Object.entries(GLOBAL_ASSISTANT_ACTION_FIELDS)) {
    assert.ok(expected.every((field) => allowed.includes(field)));
    let captured: string[] | undefined;
    const html = render(
      React.createElement(PreparationQuestions, {
        questions: [
          {
            id: 'synthetic',
            kind: 'action',
            action: action as PreparationAction,
            prompt: '当前配置',
            reason: '必要项',
          },
        ],
        disabled: false,
        stale: false,
        answers: {},
        onChange: () => undefined,
        onAction: () => {
          throw Error('Must not navigate');
        },
        renderFields: (q) => {
          captured = q.fields;
          return React.createElement('div', { 'data-owned-fields': action }, '对话内填写');
        },
      }),
    );
    assert.deepEqual(captured, expected);
    assert.match(html, /preparation-config-action-inline/);
    assert.doesNotMatch(html, /preparation-utility-mark|<a\b/);
  }
});
it('keeps retention, cloud and browser settings configurable inside the conversation even with default values', () => {
  for (const [action, labels] of [
    ['local-data', ['本地数据保留天数']],
    ['object-storage', ['对象存储 Endpoint', '对象存储 Bucket', '对象存储 Access Key Secret']],
    ['browser', ['启用浏览器工具', '浏览器工具超时（毫秒）']],
  ] as const) {
    const html = render(
      React.createElement(AssistantFields, {
        scope: { kind: 'global' },
        fields: [...GLOBAL_ASSISTANT_ACTION_FIELDS[action]],
        taskId: 'synthetic',
        disabled: false,
        onSaved: () => undefined,
      }),
    );
    for (const label of labels) assert.ok(html.includes(label), `${action}: ${label}`);
    assert.match(html, />(?:保存设置|确认当前设置)<\/button>/);
    assert.equal((html.match(/<form\b/g) ?? []).length, 1);
    assert.equal((html.match(/type="submit"/g) ?? []).length, 1);
    assert.doesNotMatch(html, /预览设置变更|待保存设置|<a\b/);
  }
});
it('keeps exact requested field subsets and project handoffs instead of guessing new scope', () => {
  let fields: string[] | undefined;
  render(
    React.createElement(PreparationQuestions, {
      questions: [
        {
          id: 'subset',
          kind: 'action',
          action: 'object-storage',
          fields: ['oss.bucket'],
          prompt: '存储桶',
          reason: '必要项',
        },
      ],
      disabled: false,
      stale: false,
      answers: {},
      onChange: () => undefined,
      onAction: () => undefined,
      renderFields: (q) => {
        fields = q.fields;
        return null;
      },
    }),
  );
  assert.deepEqual(fields, ['oss.bucket']);
  const html = render(
    React.createElement(PreparationQuestions, {
      questions: [
        {
          id: 'handoff',
          kind: 'action',
          action: 'handoff-global',
          prompt: '转交全站',
          reason: '需要全局权限',
        },
      ],
      disabled: false,
      stale: false,
      answers: {},
      onChange: () => undefined,
      onAction: () => undefined,
      renderFields: () => {
        throw Error('Project scope must not gain global forms');
      },
    }),
  );
  assert.match(html, /配置罗网/);
  assert.doesNotMatch(html, /preparation-config-action-inline/);
});
