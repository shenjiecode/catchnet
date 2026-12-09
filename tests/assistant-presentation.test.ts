import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { normalizePreparationQuestions } from '../src/server/projects/preparation-dialogue.js';
import {
  displayUserTerms,
  groupAssistantChanges,
  userTermAliases,
} from '../src/shared/assistant-presentation.js';

it('keeps Markdown paragraph and list breaks from the model intact', () => {
  const summary = '当前有待补条件。\n\n- 先补服务器\n- 再补存储';
  assert.equal(
    normalizePreparationQuestions({
      summary,
      questions: [{ kind: 'text', prompt: '补充目标', reason: '需要确认范围' }],
    }).summary,
    summary,
  );
});

it('groups service, model and thinking into one row per member without losing changes', () => {
  const changes = ['main', 'runner', 'reviewer'].flatMap((role) => [
    { field: `agents.${role}.providerSourceId`, value: 'source-id', current: null, label: '来源' },
    { field: `agents.${role}.model`, value: 'exact-model', current: '', label: '模型' },
    { field: `agents.${role}.thinking`, value: 'high', current: 'low', label: '思考' },
  ]);
  const before = JSON.stringify(changes);
  const groups = groupAssistantChanges(changes);
  assert.deepEqual(
    groups.map((group) => group.label),
    ['测试组长', '测试工程师', '质量审核员'],
  );
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups.map((group) => group.changes.length),
    [3, 3, 3],
  );
  assert.equal(JSON.stringify(changes), before);
  assert.equal(
    groupAssistantChanges([
      {
        field: 'runtime.startCommand',
        value: ['npm', 'run', 'start'],
        current: [],
        label: '启动命令',
      },
    ])[0].role,
    undefined,
  );
});

it('maps exact public aliases without touching branches, IDs, commands or URLs', () => {
  assert.equal(
    displayUserTerms('Main/Runner/Reviewer 负责本次 Run。'),
    '测试组长/测试工程师/质量审核员 负责本次测试。',
  );
  const value =
    '分支 main，模型 Team-Main，标识 Run_id，路径 /Main/file，命令 `npm run Main`，原话“Main”，https://example.com/Main';
  assert.equal(displayUserTerms(value), value);
  assert.equal(displayUserTerms('Main', true), '测试组长');
});

it('preserves inline code, code fences, quotes and link targets in original Markdown trees', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: '本次 Main 和 Run。' },
          { type: 'inlineCode', value: 'Run main' },
        ],
      },
      { type: 'blockquote', children: [{ type: 'text', value: '原话 Main 与 Run' }] },
      { type: 'code', value: 'Main Runner Run' },
      {
        type: 'link',
        url: 'https://example.com/Run',
        children: [{ type: 'text', value: '当前 Run' }],
      },
    ],
  };
  userTermAliases()(tree);
  assert.equal(tree.children[0].children?.[0].value, '本次 测试组长 和 测试记录。');
  assert.equal(tree.children[0].children?.[1].value, 'Run main');
  assert.equal(tree.children[1].children?.[0].value, '原话 Main 与 Run');
  assert.equal(tree.children[2].value, 'Main Runner Run');
  assert.equal(tree.children[3].url, 'https://example.com/Run');
});
