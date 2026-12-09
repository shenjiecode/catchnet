import { strict as assert } from 'node:assert';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, it, vi } from 'vitest';
import {
  parseVisualDiagram,
  reportNarrative,
  reportResultData,
  resultDistribution,
} from '../src/shared/visual-explanation.js';
import { MarkdownView } from '../src/web/components/MarkdownView';
import { BusyOverlay } from '../src/web/components/BusyOverlay';
import { PreparationQuestions } from '../src/web/components/PreparationQuestions';
import { ResultDistribution } from '../src/web/components/VisualExplanation';

vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const flow = 'flowchart LR\na["打开页面"]\nb{"能继续吗？"}\nc["下一步"]\na --> b\nb -->|是| c';
const sequence =
  'sequenceDiagram\nparticipant user as 用户\nparticipant app as 应用\nuser->>app: 提交请求\napp-->>user: 返回结果';
const render = (content: string) =>
  renderToStaticMarkup(React.createElement(MarkdownView, { content, label: '合成展示检查' }));

it('keeps thinking feedback indeterminate and decorative without restoring elapsed-time copy', () => {
  const html = renderToStaticMarkup(
    React.createElement(BusyOverlay, {
      assistant: true,
      title: '正在分析',
      activity: '正在核对已有设置',
      detail: '正在整理需要确认的选项',
      onStop: () => undefined,
      stopLabel: '停止分析',
    }),
  );
  assert.match(html, /正在核对已有设置/);
  assert.match(html, /busy-assistant-detail/);
  assert.match(html, /正在整理需要确认的选项/);
  assert.match(html, /busy-assistant-loading/);
  assert.equal((html.match(/<i>/g) ?? []).length, 3);
  assert.match(html, /停止分析/);
  assert.doesNotMatch(html, /已用时|处理中暂时锁定页面/);
});

it('keeps choices in one group including Other, preserving selection and omitting redundant explanations', () => {
  const html = renderToStaticMarkup(
    React.createElement(PreparationQuestions, {
      questions: [
        {
          id: 'q-choices',
          kind: 'multiple',
          prompt: '选择准备项',
          reason: '合成选择示例',
          options: ['短选项', '较长的选项内容，用于检查同组结构'],
          recommendation: '建议先补齐条件。',
        },
      ],
      disabled: false,
      stale: false,
      onAction: () => undefined,
      onChange: () => undefined,
      answers: { 'q-choices': { questionId: 'q-choices', values: ['短选项'] } },
    }),
  );
  assert.equal((html.match(/class="question-options"/g) ?? []).length, 1);
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 3);
  assert.equal((html.match(/checked=""/g) ?? []).length, 1);
  assert.match(html, /其他/);
  assert.doesNotMatch(html, /已选回答会随|未回答项不代表|可以只回答一部分|建议：建议/);
});

it('parses bounded flow and sequence data, preserving labels and branches', () => {
  const diagram = parseVisualDiagram(flow);
  assert.equal(diagram.kind, 'flow');
  if (diagram.kind === 'flow') {
    assert.equal(diagram.nodes[1].decision, true);
    assert.equal(diagram.edges[1].label, '是');
  }
  const diagram2 = parseVisualDiagram(sequence);
  assert.equal(diagram2.kind, 'sequence');
  if (diagram2.kind === 'sequence') assert.equal(diagram2.messages[1].dashed, true);
});

it('rejects directives, links, unknown syntax, invalid references and resource limits', () => {
  for (const value of [
    '%%{init:{securityLevel:"loose"}}%%\n' + flow,
    flow + '\nclick a "https://invalid.example"',
    flow + '\nstyle a fill:red',
    flow + '\na --> absent',
    flow + '\na["重复"]',
    flow + '\nconstructor["不可用标识"]',
    flow + '\n<script>alert(1)</script>',
    flow + '\u0000',
    'flowchart LR\na["x"]\n' + ' '.repeat(8193),
    'flowchart TD\n' + Array.from({ length: 13 }, (_, i) => `a${i}["节点"]`).join('\n'),
    sequence + '\nloop forever',
    'sequenceDiagram\nparticipant a as x\na->>b: 消息',
  ])
    assert.throws(() => parseVisualDiagram(value), value.slice(0, 80));
});

it('renders real table elements and owned SVG, never raw HTML or model script', () => {
  const table = render('| 操作 | 结果 |\n| --- | --- |\n| 登录 | 未完成 |');
  assert.match(table, /<table>/);
  assert.match(table, /<th>操作<\/th>/);
  for (const source of [flow, sequence]) {
    const html = render('示例，不是执行记录。\n\n```mermaid\n' + source + '\n```');
    assert.match(html, /<svg /);
    assert.match(html, /文字说明/);
    assert.doesNotMatch(html, /图表暂时无法显示/);
  }
  const literal = render('```mermaid\nflowchart TD\na["<script>alert(1)</script>"]\n```');
  assert.doesNotMatch(literal, /<script/);
  assert.match(literal, /&lt;script&gt;/);
  const unsafe = render(
    '<img src="https://invalid.example" onerror="alert(1)">\n\n![截图](https://invalid.example/image)\n\n[链接](javascript:alert(1))',
  );
  assert.doesNotMatch(unsafe, /<img |<script|href="javascript:/);
  const unsupported = render('```mermaid\nflowchart LR\nclick a "https://invalid.example"\n```');
  assert.match(unsupported, /图表暂时无法显示/);
  assert.doesNotMatch(unsupported, /<svg |<iframe|<script/);
});

it('keeps report source separate and derives counts without promoting blocked or empty data', () => {
  const report = '---\nrun_id: example\nresult: blocked\n---\n\n# 本轮未完成\n原文依据。';
  assert.equal(reportNarrative(report), '# 本轮未完成\n原文依据。');
  const data = reportResultData(
    '---\nresult: blocked\nscenario_results:\n - id: login\n   result: passed\n---\n正文',
  );
  assert.deepEqual(data, { result: 'blocked', rows: [{ result: 'passed' }] });
  assert.equal(reportResultData('---\nresult: passed\nscenario_results: missing\n---'), null);
  assert.equal(reportNarrative('# 普通文案'), '# 普通文案');
  assert.equal(reportNarrative('---\n没有结束标记'), '---\n没有结束标记');
  assert.deepEqual(
    resultDistribution([{ result: 'passed' }, { result: 'failed' }, { result: 'blocked' }]),
    { total: 3, passed: 1, failed: 1, blocked: 1 },
  );
  assert.equal(resultDistribution(undefined), null);
  assert.equal(resultDistribution([{ result: 'not_run' }]), null);
  const html = renderToStaticMarkup(
    React.createElement(ResultDistribution, { rows: [{ result: 'passed' }], result: 'blocked' }),
  );
  assert.match(html, /本轮结果：未完成/);
  const empty = renderToStaticMarkup(
    React.createElement(ResultDistribution, { rows: [], result: 'passed' }),
  );
  assert.match(empty, /本次没有执行场景/);
  assert.doesNotMatch(empty, /100%/);
});
