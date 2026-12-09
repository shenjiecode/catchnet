import { strict as assert } from 'node:assert';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, it, vi } from 'vitest';
import { environmentFixture } from './environment-fixture.js';
import { createAssistantProposalService } from '../src/server/projects/assistant-proposals.js';
import { proposalTool } from '../src/server/projects/assistant-tools.js';
import { AssistantProposal } from '../src/web/components/AssistantProposal.js';
import { AppMessageProvider } from '../src/web/components/AppMessageProvider.js';
import { AppDialogProvider } from '../src/web/components/AppDialogProvider.js';

vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const scope = { kind: 'global' } as const;
function setup() {
  const f = environmentFixture();
  const base = f.deployment.getHarness().modelProviders[0];
  const model = (id: string, input: string[]) => ({
    provider: base.provider,
    id,
    name: id,
    input,
    reasoning: true,
    thinkingLevels: ['high' as const],
    available: true,
  });
  f.deployment.updateHarness({
    modelProviders: [
      { ...base, id: 'text-source', name: '文本服务', models: [model('text-model', ['text'])] },
      {
        ...base,
        id: 'vision-source',
        name: '视觉服务',
        models: [model('vision-model', ['text', 'image']), model('text-model', ['text'])],
      },
    ],
  });
  return { ...f, service: createAssistantProposalService(f) };
}
const selection = (role: string, source: string, model: string) => [
  { field: `agents.${role}.providerSourceId`, value: source },
  { field: `agents.${role}.model`, value: model },
];
it('chooses members independently and rejects text-only review before proposing or saving, without writes', () => {
  const f = setup();
  try {
    const before = f.deployment.getHarness();
    assert.throws(
      () =>
        f.service.create(scope, {
          reason: '配置审核员',
          changes: selection('reviewer', 'text-source', 'text-model'),
        }),
      /支持图像输入/,
    );
    assert.throws(
      () =>
        f.service.create(scope, {
          reason: '选择组长模型',
          changes: [{ field: 'agents.main.model', value: 'text-model' }],
        }),
      /明确选择模型服务/,
    );
    assert.deepEqual(f.deployment.getHarness(), before);
    const p = f.service.create(scope, {
      reason: '按职责选择模型',
      changes: [
        ...selection('main', 'text-source', 'text-model'),
        ...selection('runner', 'vision-source', 'text-model'),
        ...selection('reviewer', 'vision-source', 'vision-model'),
      ],
    });
    assert.equal(p.impact, '');
    assert.ok(!p.warnings?.join('').includes('账户实际用量'));
    const staleFormat = {
      ...p,
      changes: p.changes.map((c) =>
        c.field === 'agents.reviewer.model' ? { ...c, value: 'text-model' } : c,
      ),
    };
    assert.throws(() => f.service.save(scope, staleFormat), /支持图像输入/);
    assert.deepEqual(f.deployment.getHarness(), before);
    f.service.save(scope, p);
    const after = f.deployment.getHarness();
    assert.equal(after.agents.main.providerSourceId, 'text-source');
    assert.equal(after.agents.runner.providerSourceId, 'vision-source');
    assert.equal(after.agents.reviewer.model, 'vision-model');
    assert.deepEqual(after.agents.assistant, before.agents.assistant);
  } finally {
    f.database.close();
  }
});
it('allows concise proposals without boilerplate impact, but preserves actual automatic-test warnings', () => {
  const f = setup();
  try {
    const p = f.service.create(scope, {
      reason: '延长保留期',
      changes: [{ field: 'local.retentionDays', value: 7 }],
    });
    assert.equal(p.impact, '');
    assert.deepEqual(p.warnings, []);
    const tool = proposalTool(scope, f.service, () => undefined);
    const schema = tool.parameters as unknown as {
      properties: Record<string, unknown>;
      required: string[];
    };
    assert.ok(schema.properties.warnings);
    assert.ok(!schema.properties.impact);
    assert.ok(!schema.required.includes('warnings'));
    const projectScope = { kind: 'project' as const, projectId: f.project.projectId };
    const automatic = f.service.create(projectScope, {
      reason: '启用提交触发',
      changes: [{ field: 'triggerOnCommit', value: true }],
    });
    assert.match(automatic.warnings?.join('') ?? '', /安排测试.*费用/);
  } finally {
    f.database.close();
  }
});
it('confirms current values without changing revisions, rechecking dependencies or warning about nonexistent changes', () => {
  const f = setup(),
    invalidated: string[][] = [];
  const service = createAssistantProposalService({
    ...f,
    onDeploymentChanged: (checks) => invalidated.push(checks),
  });
  try {
    const before = f.deployment.getHarness(),
      revision = service.revision(scope);
    const p = service.create(scope, {
      reason: '沿用当前设置',
      changes: [
        { field: 'local.retentionDays', value: before.local.retentionDays },
        { field: 'mcp.enabled', value: before.mcp.enabled },
      ],
    });
    assert.deepEqual(p.warnings, []);
    const saved = service.save(scope, p);
    assert.equal(saved.status, 'saved');
    service.deploymentChanged(saved.changes);
    assert.deepEqual(invalidated, []);
    assert.equal(service.revision(scope), revision);
    assert.deepEqual(f.deployment.getHarness(), before);
    const retained = service.save(
      scope,
      service.create(scope, {
        reason: '延长留存',
        changes: [{ field: 'local.retentionDays', value: 7 }],
      }),
    );
    service.deploymentChanged(retained.changes);
    assert.deepEqual(invalidated, []);
    const browser = service.save(
      scope,
      service.create(scope, {
        reason: '调整浏览器等待',
        changes: [{ field: 'mcp.timeoutMs', value: 60000 }],
      }),
    );
    service.deploymentChanged(browser.changes);
    assert.deepEqual(invalidated, [['playwright-mcp']]);
    const project = { kind: 'project' as const, projectId: f.project.projectId },
      current = f.configuration.get(f.project.projectId),
      rev = f.configuration.revision!(f.project.projectId);
    service.save(
      project,
      service.create(project, {
        reason: '沿用报告语言',
        changes: [{ field: 'language', value: current.language }],
      }),
    );
    assert.equal(f.configuration.revision!(f.project.projectId), rev);
  } finally {
    f.database.close();
  }
});
it('keeps reanalysis on the current card and saved adjustment available, but history read-only', () => {
  const f = setup();
  try {
    const p = f.service.create(scope, {
      reason: '选择审核模型',
      changes: selection('reviewer', 'vision-source', 'vision-model'),
    });
    for (const [saved, readOnly, label] of [
      [false, false, '重新分析'],
      [true, false, '调整配置'],
      [false, true, null],
      [true, true, null],
    ] as const) {
      const html = renderToStaticMarkup(
        createElement(
          AppMessageProvider,
          null,
          createElement(
            AppDialogProvider,
            null,
            createElement(AssistantProposal, {
              proposal: { ...p, status: saved ? 'saved' : 'pending' },
              stale: true,
              readOnly,
              endpoint: '/synthetic',
              onReanalyze: () => undefined,
              onContinue: () => undefined,
            }),
          ),
        ),
      );
      if (label) assert.match(html, new RegExp(`>${label}</button>`));
      else assert.doesNotMatch(html, />重新分析<\/button>|>调整配置<\/button>/);
      assert.doesNotMatch(html, />保存设置<\/button>/);
      if (saved && !readOnly) {
        assert.match(html, /button-primary[^>]*>继续配置<\/button>/);
        assert.ok(html.indexOf('>继续配置</button>') < html.indexOf('>调整配置</button>'));
      } else assert.doesNotMatch(html, />继续配置<\/button>/);
    }
  } finally {
    f.database.close();
  }
});

it('puts the decision and save before optional explanation, without losing original details', () => {
  const f = setup();
  try {
    const p = f.service.create(scope, {
      reason: '按职责选择模型',
      impact: '原始补充说明保留，默认不展开。',
      changes: selection('reviewer', 'vision-source', 'vision-model'),
    });
    const html = renderToStaticMarkup(
      createElement(
        AppMessageProvider,
        null,
        createElement(
          AppDialogProvider,
          null,
          createElement(AssistantProposal, {
            proposal: p,
            endpoint: '/synthetic',
            precedingText: p.reason,
          }),
        ),
      ),
    );
    assert.ok(html.indexOf('保存设置</button>') > 0);
    assert.ok(html.indexOf('保存设置</button>') < html.indexOf('<details'));
    assert.match(html, /<summary>说明与技术信息<\/summary>/);
    assert.match(html, /原始补充说明保留/);
    assert.equal((html.match(/按职责选择模型/g) ?? []).length, 0);
    assert.ok(!html.includes('未设置 · 思考'));
  } finally {
    f.database.close();
  }
});
