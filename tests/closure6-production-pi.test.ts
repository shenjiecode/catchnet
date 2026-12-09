import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { localEvidenceTransport } from './acceptance/local-evidence.js';
import { RunWorkspace } from '../src/server/runs/workspace.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import pino from 'pino';
import { afterEach, describe, it, vi } from 'vitest';

import { createAutomationService } from '../src/server/automation/service.js';
import { loadConfig } from '../src/server/config.js';
import { createConfigurationStore } from '../src/server/configuration.js';
import { initializeDatabase } from '../src/server/db/migrate.js';
import { createRepositoryService } from '../src/server/repository/service.js';
import type { RepositoryService } from '../src/server/repository/service.js';
import { createRunArchiver, type RunArchiver } from '../src/server/runs/archiver.js';
import { createControlledCommandRunner } from '../src/server/runs/command-runner.js';
import { createRunOrchestrator } from '../src/server/runs/orchestrator.js';
import type { ProviderAdapter } from '../src/server/runs/provider.js';
import { createRunStore, type RunStore } from '../src/server/runs/store.js';
import { createTestDataManager } from '../src/server/runs/test-data.js';
import { createSecretStore } from '../src/server/security/secret-store.js';
import {
  startLocalModelProtocol,
  type LocalModelBehavior,
  type LocalModelProtocol,
} from './acceptance/local-model-protocol.js';

const execFileAsync = promisify(execFile);
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

describe('Closure 6 local production Pi path', () => {
  it('rejects a forged replacement and accepts corrected references in the same production Pi Session', async () => {
    const context = await createContext('review-all', 'repair-source-reference');
    const result = await context.orchestrator.run({ request: '验证引用修正', trigger: 'manual' });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.result, 'passed');
    assertSessionSequence(context.model, ['main-a', 'runner', 'reviewer', 'main-b']);
    const accounting = JSON.parse(
      await readFile(
        join(context.reportDir, 'completed', result.runId, 'agent-usage.json'),
        'utf8',
      ),
    );
    assert.equal(accounting.costBasis, 'sdk-catalog-estimate-not-provider-bill');
    assert.equal(accounting.totals.sdkEstimatedCostUsd, null);
    assert.equal('agent-usage.json' in result.artifacts, false);
    assert.equal(accounting.totals.tokens, null); // This protocol fixture sends no usage.
    assert.deepEqual(
      accounting.sessions.map((entry: { kind: string }) => entry.kind),
      ['main-planning', 'runner-execution', 'reviewer-audit', 'main-finalization'],
    );
    assert.ok(accounting.sessions.every((entry: { usage: unknown }) => entry.usage === null));
    assert.equal(result.telemetry?.sessions.length, 4);
    assert.ok(result.telemetry?.stages.every((stage) => stage.finishedAt !== null));
    assert.ok(
      [...context.model.observedToolResults].some((value) => value.includes('旧计划未修改')),
    );
    assert.doesNotMatch(result.artifacts['plan.md']!, /REJECTED-PLAN-SENTINEL|00000000-0000/);
    const metadata = JSON.parse(result.artifacts['plan.md']!.split('\n')[1]!);
    assert.equal(metadata.requiresBrowser, false);
    assert.equal(metadata.sourceReferences.length, 1);
    assert.ok(
      [...context.model.observedToolResults].some((value) => {
        try {
          const query = JSON.parse(value);
          return (
            query.planHash === metadata.planHash &&
            query.receipts[0].planCoverage === 'returned-range'
          );
        } catch {
          return false;
        }
      }),
      'Reviewer must receive the accepted plan references',
    );
  });
  it('reports terminal SDK errors instead of a missing plan without exposing model text', async () => {
    const context = await createContext('review-all', 'model-error');
    const result = await context.orchestrator.run({ request: '模型异常诊断', trigger: 'manual' });
    assert.equal(result.status, 'failed');
    assert.equal(result.result, null);
    assert.equal(result.errorMessage, 'Agent Session 未正常完成（error）；原始模型错误未公开。');
    assert.doesNotMatch(JSON.stringify(result), /private-model-error-sentinel/);
    assert.equal(context.model.sessions.length, 1);
    assert.equal(context.model.sessions[0]?.disposed, true);
    assert.equal(result.artifacts['plan.md'], undefined);
    const accounting = JSON.parse(
      await readFile(join(context.reportDir, 'running', result.runId, 'agent-usage.json'), 'utf8'),
    );
    assert.deepEqual(
      accounting.sessions.map((entry: { kind: string }) => entry.kind),
      ['main-planning'],
    );
  });

  it('keeps missing-plan diagnostics when the model ends normally without writing', async () => {
    const context = await createContext('review-all', 'missing-plan');
    const result = await context.orchestrator.run({
      request: '正常结束但漏写计划',
      trigger: 'manual',
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.result, null);
    assert.match(result.errorMessage ?? '', /plan\.md/);
    assert.doesNotMatch(result.errorMessage ?? '', /Session 未正常完成/);
  });
  it('runs an ordinary four-session Run through createAgentSession and custom tool loops', async () => {
    const context = await createContext('review-all', 'normal');
    const result = await context.orchestrator.run({
      request: '验证固定 target 的生产 Pi Session 工件交接',
      trigger: 'manual',
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.result, 'passed');
    assert.deepEqual(Object.keys(result.artifacts).sort(), [
      'execution.md',
      'plan.md',
      'report.md',
      'review.md',
    ]);
    assertSessionSequence(context.model, ['main-a', 'runner', 'reviewer', 'main-b']);
    assert.deepEqual(
      context.model.sessions.map((session) => session.tools.includes('query_source_reads')),
      [true, false, true, false],
    );
    const sourceReads = JSON.parse(
      await readFile(
        join(context.reportDir, 'completed', result.runId, 'source-reads.json'),
        'utf8',
      ),
    );
    assert.equal(sourceReads.runId, result.runId);
    assert.ok(
      sourceReads.receipts.some(
        (receipt: { tool: string; category: string; stage: string; targetCommit: string }) =>
          receipt.tool === 'list_target_files' &&
          receipt.category === 'paths' &&
          receipt.stage === 'main-planning' &&
          receipt.targetCommit === result.targetCommit,
      ),
    );
    assert.equal(Object.keys(result.artifacts).includes('source-reads.json'), false);
    const sourceMetadata = JSON.parse(result.artifacts['plan.md']!.split('\n')[1]!);
    assert.ok(
      sourceMetadata.sourceReferences.length > 0,
      'production Pi must submit a returned receipt ID',
    );
    assert.ok(
      sourceReads.receipts.some(
        (receipt: { id: string }) => receipt.id === sourceMetadata.sourceReferences[0].receiptId,
      ),
    );
    assert.ok(![...context.evidence.objects.keys()].some((key) => key.includes('source-reads')));
    assert.deepEqual(
      context.model.sessions.map((session) => session.thinking),
      ['off', 'off', 'off', 'off'],
    );
    assert.ok(context.model.requestCount > context.model.sessions.length);
    const commandKey = `${result.runId}/command-1.json`;
    assert.ok(
      context.evidence.reads.includes(commandKey),
      'production Pi Reviewer must read the captured command object',
    );
    const command = JSON.parse(context.evidence.objects.get(commandKey)!.toString());
    assert.equal(command.runId, result.runId);
    assert.equal(command.targetCommit, result.targetCommit);
    assert.equal(command.command, 'node --version');
    assert.equal(command.result.exitCode, 0);
    assert.match(command.result.stdout, /^v\d+\.\d+\.\d+/);
    assert.ok(context.model.sessions[2]?.tools.includes('read_command_evidence'));
    assert.ok(!context.model.sessions[2]?.tools.includes('run_fixture_command'));
    assert.equal(context.model.sessions[0]?.model, context.model.sessions[3]?.model);
    assert.notDeepEqual(context.model.sessions[0]?.tools, context.model.sessions[3]?.tools);
    assert.match(result.artifacts['report.md'] ?? '', /Reviewer 已独立确认/);
    const reviewerPrompt =
      context.model.sessions.find((session) => session.role === 'reviewer')?.systemPrompt ?? '';
    const sourceIndex = reviewerPrompt.indexOf('先读动态上下文 `selectedScenarioSnapshot`');
    const planIndex = reviewerPrompt.indexOf('再对照 `plan.md`');
    const evidenceIndex = reviewerPrompt.indexOf('接着通过 `list_evidence_files`');
    const executionIndex = reviewerPrompt.indexOf('再打开 `execution.md`');
    assert.ok(sourceIndex >= 0, 'Reviewer must receive the frozen-original reading rule');
    assert.ok(planIndex > sourceIndex, 'Reviewer must compare the plan with frozen originals');
    assert.ok(evidenceIndex > planIndex, 'Reviewer must read raw evidence after the plan');
    assert.ok(executionIndex > evidenceIndex, 'Reviewer must read execution drafts last');
    // Prove complete, single delivery per role, not semantic quality from slogan matching.
    const resources = ['main-planning', 'runner-execution', 'reviewer-audit', 'main-finalization'];
    const common = (await readFile('resources/agent-roles/common.md', 'utf8')).trim();
    const method = (await readFile('resources/agent-roles/code-understanding.md', 'utf8')).trim();
    for (const [index, resource] of resources.entries()) {
      const prompt = context.model.sessions[index]?.systemPrompt ?? '';
      const content = (await readFile(`resources/agent-roles/${resource}.md`, 'utf8')).trim();
      assert.equal(prompt.split(common).length - 1, 1);
      assert.equal(prompt.split(content).length - 1, 1);
      assert.equal(prompt.split(method).length - 1, index === 0 ? 1 : 0);
      for (const other of resources.filter((id) => id !== resource)) {
        assert.ok(!prompt.includes(`catchnet-role-id: ${other};`));
      }
      assert.ok(!prompt.includes('catchnet-role-id: scenario-initialization;'));
    }
  });

  it('retains a real parser rejection for the isolated Reviewer without executing inline code', async () => {
    const context = await createContext('review-all', 'rejected-command');
    const result = await context.orchestrator.run({
      request: '验证受控命令诊断交接',
      trigger: 'manual',
    });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    const body = context.evidence.objects.get(`${result.runId}/command-1.json`);
    assert.ok(body);
    const captured = JSON.parse(body.toString());
    assert.match(captured.result.error, /COMMAND_NOT_ALLOWED/);
    assert.doesNotMatch(captured.result.error, /未生成可信最终结论/);
    assert.equal(captured.result.exitCode, undefined);
    assert.ok(context.evidence.reads.includes(`${result.runId}/command-1.json`));
    assert.ok(!context.model.sessions[1]?.tools.includes('capture_test_data_cleanup_query'));
  });

  it.each(['capture', 'upload'] as const)(
    'keeps command evidence %s failures blocked through production Pi',
    async (failure) => {
      const context = await createContext('review-all', 'normal');
      const writeEvidence = RunWorkspace.prototype.writeHarnessEvidence;
      const capture =
        failure === 'capture'
          ? vi.spyOn(RunWorkspace.prototype, 'writeHarnessEvidence').mockImplementation(function (
              this: RunWorkspace,
              name,
              content,
            ) {
              if (name.startsWith('command-'))
                return Promise.reject(new Error('fixture write failure'));
              return writeEvidence.call(this, name, content);
            })
          : undefined;
      if (failure === 'upload')
        context.evidence.oss.putObject = async () => {
          throw new Error('fixture upload failure');
        };
      try {
        const result = await context.orchestrator.run({
          request: '验证命令证据失败不能被草稿通过掩盖',
          trigger: 'manual',
        });
        assert.equal(result.status, 'completed', JSON.stringify(result));
        assert.equal(result.result, 'blocked');
        assert.match(
          result.artifacts['report.md'] ?? '',
          failure === 'capture' ? /受控命令结果保存失败/ : /证据上传失败/,
        );
      } finally {
        capture?.mockRestore();
      }
    },
  );

  it('creates the first scenario branch through FIFO before one six-Session production Pi initialization Run', async () => {
    const context = await createContext('autonomous', 'normal', false);
    let releasePreparation: () => void = () => undefined;
    const preparationGate = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    let markPreparationStarted: () => void = () => undefined;
    const preparationStarted = new Promise<void>((resolve) => {
      markPreparationStarted = resolve;
    });
    const repository = new Proxy(context.repository, {
      get(target, property, receiver) {
        if (property === 'prepareMergeRequest') {
          return async (...args: Parameters<RepositoryService['prepareMergeRequest']>) => {
            markPreparationStarted();
            await preparationGate;
            return target.prepareMergeRequest(...args);
          };
        }
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as RepositoryService;
    const automation = createAutomationService({
      database: context.database.sqlite,
      configuration: context.configuration,
      repository,
      runs: context.orchestrator,
      archiver: noopArchiver(),
      runStore: context.runStore,
      reportDir: context.reportDir,
      logger: pino({ level: 'silent' }),
    });

    const submission = await automation.submitTestRequest({
      request: '从 main 首次创建场景分支并初始化',
      trigger: 'manual',
      requestKind: 'manual-merge-source',
      sourceRef: 'main',
      confirmed: true,
      initialization: true,
    });
    assert.equal(submission.queue.status, 'queued');
    assert.equal(submission.run, null);
    await preparationStarted;
    assert.equal(
      await (await context.repository.getRepository()).remoteBranchHead('scenario-testing'),
      null,
    );

    releasePreparation();
    await waitFor(() => automation.getQueue(submission.queue.queueId)?.runId !== null);
    const running = automation.getQueue(submission.queue.queueId);
    assert.ok(running?.runId);
    assert.equal(running?.initialization, true);
    assert.equal(running?.preparedMergeMode, 'initial-create');
    assert.equal(running?.preparedMergeCommit, running?.resolvedTargetCommit);
    const result = await context.orchestrator.wait(running?.runId as string);
    assert.equal(result?.status, 'completed', JSON.stringify(result));
    assert.equal(result?.result, 'passed');
    assert.equal(result?.targetCommit, running?.resolvedTargetCommit);
    assertSessionSequence(context.model, [
      'main-a',
      'runner',
      'main-a',
      'runner',
      'reviewer',
      'main-b',
    ]);
    await waitForAsync(
      async () =>
        automation.getQueue(submission.queue.queueId)?.status === 'completed' &&
        (await repository.readMergeRequestRef(submission.queue.queueId)) === null,
    );
  });

  it('runs unfamiliar-project direct initialization through six isolated production Pi Sessions', async () => {
    const context = await createContext('autonomous', 'normal');
    const result = await context.orchestrator.run({
      request: '初始化陌生项目并整理场景测试集',
      trigger: 'manual',
      initialization: true,
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.result, 'passed');
    assertSessionSequence(context.model, [
      'main-a',
      'runner',
      'main-a',
      'runner',
      'reviewer',
      'main-b',
    ]);
    assert.equal(new Set(context.model.sessions.map((session) => session.id)).size, 6);
    assert.deepEqual(
      context.model.sessions.map((session) => session.thinking),
      Array(6).fill('high'),
    );
    assert.deepEqual(
      result.telemetry?.sessions.map((session) => session.thinking),
      Array(6).fill('high'),
    );
    for (const session of context.model.sessions) {
      assert.ok(session.prompts.some((prompt) => prompt.includes('fixture-project-mock-only')));
      assert.ok(session.prompts.some((prompt) => prompt.includes('fixture-login-check')));
      assert.match(session.systemPrompt, /已知问题与继续执行/);
      assert.match(session.systemPrompt, /不能证明注册/);
    }
    const metadata = JSON.parse(result.artifacts['plan.md']!.split('\n')[1]!);
    const reads = JSON.parse(
      await readFile(
        join(context.reportDir, 'completed', result.runId, 'source-reads.json'),
        'utf8',
      ),
    );
    assert.ok(metadata.sourceReferences.length > 0);
    for (const reference of metadata.sourceReferences) {
      assert.equal(
        reads.receipts.find((receipt: { id: string }) => receipt.id === reference.receiptId)?.stage,
        'initialization-static',
      );
    }
    // Check the actual dynamic task as well as the loaded role resources.
    const candidateTask = context.model.sessions[2]?.prompts[0] ?? '';
    assert.match(candidateTask, /尽可能全面地整理项目所需的候选场景并更新验证计划，不追求绝对穷尽/);
    assert.doesNotMatch(candidateTask, /少量高价值/);
    assert.deepEqual(Object.keys(result.artifacts).sort(), [
      'execution.md',
      'plan.md',
      'report.md',
      'review.md',
      'scenario-changes.patch',
    ]);
    assert.match(result.artifacts['scenario-changes.patch'] ?? '', /ONBOARD-SMOKE-001/);
    assert.equal(context.model.sessions.filter((session) => session.role === 'main-a').length, 2);
    assert.equal(context.model.sessions.filter((session) => session.role === 'runner').length, 2);
  });

  it('rejects initialization when an approved patch candidate is omitted from the plan', async () => {
    const context = await createContext('autonomous', 'omit-approved');
    const result = await context.orchestrator.run({
      request: '不能跳过新增 approved 场景',
      trigger: 'manual',
      initialization: true,
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.result, null);
    assert.match(result.errorMessage ?? '', /approved 场景未纳入执行清单：ONBOARD-OMITTED-002/);
    assertSessionSequence(context.model, ['main-a', 'runner', 'main-a'], [1, 1, 3]);
  });

  it('rejects initialization when a modified approved scene is omitted', async () => {
    const context = await createContext('autonomous', 'omit-modified');
    const result = await context.orchestrator.run({
      request: '修改 approved 也必须执行',
      trigger: 'manual',
      initialization: true,
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.result, null);
    assert.match(result.errorMessage ?? '', /approved 场景未纳入执行清单：CORE-STATE-001/);
    assertSessionSequence(context.model, ['main-a', 'runner', 'main-a'], [1, 1, 3]);
  });

  it('allows unselected draft candidates without treating them as passed', async () => {
    const context = await createContext('autonomous', 'unselected-draft');
    const result = await context.orchestrator.run({
      request: 'draft 只记录缺口',
      trigger: 'manual',
      initialization: true,
    });
    assert.equal(result.result, 'passed', JSON.stringify(result));
    assert.match(result.artifacts['scenario-changes.patch'] ?? '', /status: draft/);
    assert.doesNotMatch(result.artifacts['report.md'] ?? '', /ONBOARD-OMITTED-002/);
    assert.deepEqual(result.scenarioProgress, { completed: 1, total: 1 });
  });

  it('reuses an existing approved scenario without manufacturing a patch', async () => {
    const context = await createContext('autonomous', 'reuse-existing');
    const result = await context.orchestrator.run({
      request: '初始化时复用 target 中已有的高价值场景',
      trigger: 'manual',
      initialization: true,
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.result, 'passed', JSON.stringify(result));
    assert.equal(result.artifacts['scenario-changes.patch'], undefined);
    assert.match(result.artifacts['plan.md'] ?? '', /CORE-STATE-001/);
    assert.deepEqual(result.scenarioProgress, { completed: 1, total: 1 });
    assertSessionSequence(context.model, [
      'main-a',
      'runner',
      'main-a',
      'runner',
      'reviewer',
      'main-b',
    ]);
  });

  it('runs a justified empty initialization plan through formal 0/0 review', async () => {
    const context = await createContext('autonomous', 'empty-initialization');
    const result = await context.orchestrator.run({
      request: '初始化时记录没有可信场景的依据',
      trigger: 'manual',
      initialization: true,
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.result, 'passed');
    assert.equal(result.scenarioProgress?.completed, 0);
    assert.equal(result.scenarioProgress?.total, 0);
    assert.match(result.artifacts['plan.md'] ?? '', /无需场景测试/);
    assert.equal(result.artifacts['scenario-changes.patch'], undefined);
    assertSessionSequence(context.model, [
      'main-a',
      'runner',
      'main-a',
      'runner',
      'reviewer',
      'main-b',
    ]);
  });

  it('stops review-required initialization after three Sessions and selectively finalizes two artifacts', async () => {
    const context = await createContext('review-all', 'special-cleanup');
    const result = await context.orchestrator.run({
      request: '初始化陌生项目但场景变更必须人工审核',
      trigger: 'manual',
      initialization: true,
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.result, 'blocked');
    assertSessionSequence(context.model, ['main-a', 'runner', 'main-a']);
    const accounting = JSON.parse(
      await readFile(
        join(context.reportDir, 'completed', result.runId, 'agent-usage.json'),
        'utf8',
      ),
    );
    assert.equal(accounting.sessions.length, 3);
    assert.deepEqual(Object.keys(result.artifacts).sort(), ['report.md', 'scenario-changes.patch']);
    assert.match(result.artifacts['report.md'] ?? '', /等待场景变更人工审核/);
    assert.match(result.artifacts['report.md'] ?? '', /候选范围：核心入口验证/);
    assert.match(result.artifacts['report.md'] ?? '', /退款权限风险尚未覆盖/);
    assert.match(result.artifacts['report.md'] ?? '', /ONBOARD-SMOKE-001/);
    assert.doesNotMatch(
      result.artifacts['report.md'] ?? '',
      /local-synthetic-password|https:\/\/example.test/,
    );
    assert.equal(
      context.model.sessions.some((session) => session.role === 'reviewer'),
      false,
    );
    assert.equal(
      context.model.sessions.some((session) => session.role === 'main-b'),
      false,
    );
    assert.equal(context.specialCleanupCalls(), 1);
    assert.match(result.artifacts['report.md'] ?? '', /测试数据：测试数据清理完成/);
    assert.match(result.artifacts['report.md'] ?? '', /特殊归档仅保留/);
    assert.doesNotMatch(result.artifacts['report.md'] ?? '', /测试数据残留|清理失败/);

    const publicationModes: string[] = [];
    const archiveRepository = {
      validateScenarioPatch: (target: string, patch: string) =>
        context.repository.validateScenarioPatch!(target, patch),
      publishScenarioChanges: async (
        _runId: string,
        _patch: string,
        mode: 'direct' | 'pull-request',
      ) => {
        publicationModes.push(mode);
        return {
          status: 'pull_request' as const,
          commitSha: 'f'.repeat(40),
          scenarioBranchHead: result.targetCommit,
          scenarioPrUrl: 'https://github.com/example/target/pull/17',
        };
      },
    } as unknown as RepositoryService;
    const archiver = createRunArchiver({
      database: context.database.sqlite,
      reportDir: context.reportDir,
      repository: archiveRepository,
      runStore: context.runStore,
      logger: pino({ level: 'silent' }),
    });
    const archived = await archiver.archive(result.runId);
    assert.equal(archived.status, 'completed', JSON.stringify(archived));
    assert.equal(archived.scenarioStatus, 'pull_request');
    assert.equal(archived.scenarioPrUrl, 'https://github.com/example/target/pull/17');
    assert.deepEqual(publicationModes, ['pull-request']);
  });

  it('keeps finalization revisions blocked when no new Runner Session re-executes them', async () => {
    const context = await createContext('autonomous', 'revise-final-patch');
    const result = await context.orchestrator.run({
      request: '初始化后按 Reviewer 意见修订候选场景但不重跑',
      trigger: 'manual',
      initialization: true,
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.result, 'blocked');
    assertSessionSequence(context.model, [
      'main-a',
      'runner',
      'main-a',
      'runner',
      'reviewer',
      'main-b',
    ]);
    assert.match(result.artifacts['scenario-changes.patch'] ?? '', /ONBOARD-REVISED-001/);
    assert.match(result.artifacts['report.md'] ?? '', /修订内容未重新执行/);
    assert.equal(context.model.sessions.filter((session) => session.role === 'runner').length, 2);
  });

  it('fails closed when the local model requests a tool outside the production allowlist', async () => {
    const context = await createContext('review-all', 'invalid-tool');
    const result = await context.orchestrator.run({
      request: '模型越权工具调用必须失败',
      trigger: 'manual',
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.result, null);
    assert.deepEqual(result.artifacts, {});
    assert.equal(context.model.sessions.length, 1);
    assert.equal(context.model.sessions[0]?.disposed, true);
  });
});

interface ProductionContext {
  orchestrator: ReturnType<typeof createRunOrchestrator>;
  model: LocalModelProtocol;
  database: ReturnType<typeof initializeDatabase>;
  reportDir: string;
  repository: ReturnType<typeof createRepositoryService>;
  configuration: ReturnType<typeof createConfigurationStore>;
  runStore: RunStore;
  specialCleanupCalls(): number;
  evidence: ReturnType<typeof localEvidenceTransport>;
}

async function createContext(
  scenarioMode: 'autonomous' | 'review-all',
  behavior: LocalModelBehavior,
  withScenarioBranch = true,
): Promise<ProductionContext> {
  const root = await mkdtemp(join(tmpdir(), 'catchnet-closure6-'));
  cleanup.push(async () => rm(root, { recursive: true, force: true }));
  const remote = join(root, 'remote.git');
  const source = join(root, 'source');
  const clone = join(root, 'clone');
  const dataDir = join(root, 'data');
  const reportDir = join(dataDir, 'report');
  await mkdir(source, { recursive: true });
  await git(['init', '--bare', remote], root);
  await git(['init', '--initial-branch=main'], source);
  await git(['config', 'user.name', 'Catchnet Closure 6'], source);
  await git(['config', 'user.email', 'catchnet-closure6@example.test'], source);
  await writeFile(join(source, 'README.md'), '# Local Pi target\n', 'utf8');
  if (behavior === 'reuse-existing' || behavior === 'omit-modified') {
    const scenarioDirectory = join(source, 'docs', 'scenario-testing', 'scenarios');
    await mkdir(scenarioDirectory, { recursive: true });
    await writeFile(
      join(scenarioDirectory, 'CORE-STATE-001.md'),
      `---
id: CORE-STATE-001
name: 状态保持
description: 验证状态保持的业务结果
status: approved
tags:
  - core
---

## 目的

验证状态保持。

## 期望

操作后仍保持状态。
`,
      'utf8',
    );
  }
  await git(['add', '-A'], source);
  await git(['commit', '-m', 'fixture: initialize target'], source);
  await git(['remote', 'add', 'origin', remote], source);
  await git(['push', '-u', 'origin', 'main'], source);
  if (withScenarioBranch) {
    await git(['checkout', '-b', 'scenario-testing'], source);
    await git(['push', '-u', 'origin', 'scenario-testing'], source);
  }

  const config = loadConfig({
    NODE_ENV: 'test',
    CATCHNET_DATA_DIR: dataDir,
    CATCHNET_REPO_DIR: clone,
    CATCHNET_REPORT_DIR: reportDir,
    CATCHNET_ADMIN_PASSWORD: 'closure6-local-admin-password!',
    CATCHNET_MASTER_KEY: 'closure6-local-master-key',
  });
  const database = initializeDatabase(config);
  cleanup.push(async () => database.close());
  const configuration = createConfigurationStore(database.sqlite, {
    repoDir: config.repoDir,
    reportDir: config.reportDir,
  });
  configuration.updateRepository({
    repository: remote,
    scenarioBranch: 'scenario-testing',
    scenarioMode,
    baseUrl: 'http://127.0.0.1:4173',
  });
  configuration.updateHarness({
    provider: 'catchnet-local',
    agents: {
      main: { model: 'deterministic-tool-model', thinking: 'off' },
      runner: { model: 'deterministic-tool-model', thinking: 'off' },
      reviewer: { model: 'deterministic-tool-model', thinking: 'off' },
    },
    mcp: { enabled: false },
  });
  const secretStore = createSecretStore(database.sqlite, config.masterKey);
  secretStore.set('testUsername', 'local-synthetic-user');
  secretStore.set('testPassword', 'local-synthetic-password');
  const repository = createRepositoryService(database.sqlite, configuration, secretStore, {
    repoDir: config.repoDir,
    allowLocalRepository: true,
  });
  const runStore = createRunStore(database.sqlite);
  const model = await startLocalModelProtocol(behavior);
  cleanup.push(() => model.close());
  const evidence = localEvidenceTransport();
  let specialCleanupCalls = 0;
  const testData = createTestDataManager({
    cleanupAdapter: {
      id: 'closure6-special-cleanup',
      cleanupAndVerify: async () => {
        specialCleanupCalls += 1;
        return { absent: true, content: 'not found', statusCode: 404 };
      },
    },
  });
  const orchestrator = createRunOrchestrator({
    testPreparation: {
      sourceCommit: 'a'.repeat(40),
      plan: {
        scope: 'fixture-project-mock-only',
        data: 'synthetic data',
        account: { mode: 'provided', description: 'fixture user' },
        externalServices: 'project mock only; no real payments',
        decisions: [],
        evidence: ['fixture source'],
      },
    },
    runtimeEnvironmentFactory: async () => ({
      baseUrl: null,
      browserAvailable: false,
      preparationResults: [{ kind: 'account', label: 'fixture-login-check', exitCode: 0 }],
      async close() {},
    }),
    configuration,
    repository,
    reportDir,
    secretStore,
    provider: {} as ProviderAdapter,
    sessions: model.sessionFactory,
    commandRunner: createControlledCommandRunner(process.env),
    oss: evidence.oss,
    testData,
    runStore,
    logger: pino({ level: 'silent' }),
    browser: disabledBrowser(),
  });
  return {
    orchestrator,
    model,
    database,
    reportDir,
    repository,
    configuration,
    runStore,
    specialCleanupCalls: () => specialCleanupCalls,
    evidence,
  };
}

function assertSessionSequence(
  model: LocalModelProtocol,
  expected: string[],
  promptCounts = expected.map(() => 1),
): void {
  assert.deepEqual(
    model.sessions.map((session) => session.role),
    expected,
  );
  assert.equal(
    model.sessions.every((session) => session.disposed),
    true,
  );
  assert.deepEqual(
    model.sessions.map((session) => session.prompts.length),
    promptCounts,
  );
  assert.equal(new Set(model.sessions.map((session) => session.id)).size, expected.length);
  if (model.sessions.some((session) => session.roleInstructionVersions.length > 0)) {
    const roleIds: Record<string, string> = {
      'main-planning': 'main-planning',
      'runner-execution': 'runner-execution',
      'reviewer-audit': 'reviewer-audit',
      'main-finalization': 'main-finalization',
    };
    for (const session of model.sessions) {
      assert.ok(session.sessionKind, 'integrated production Session must expose its session kind');
      const ids = session.roleInstructionVersions.map((version) => version.id);
      const initialization = session.prompts.some((prompt) =>
        /"initialization"\s*:\s*true/.test(prompt),
      );
      const expectsInitialization =
        initialization &&
        (session.sessionKind === 'main-planning' || session.sessionKind === 'main-finalization');
      const expectedIds = [
        'common',
        roleIds[session.sessionKind as string] as string,
        ...(session.sessionKind === 'main-planning' ? ['code-understanding'] : []),
        'plain-conversation',
        'document-writing',
        'visual-explanation',
        ...(expectsInitialization ? ['scenario-initialization'] : []),
      ];
      assert.deepEqual(ids, expectedIds);
      assert.doesNotMatch(session.systemPrompt, /"initialization"\s*:/);
      assert.equal(
        session.roleInstructionVersions.every(
          (version) =>
            version.formatVersion !== '' &&
            version.applicationVersion !== '' &&
            /^[0-9a-f]{64}$/.test(version.sha256),
        ),
        true,
      );
      for (const roleId of [
        'common',
        'main-planning',
        'runner-execution',
        'reviewer-audit',
        'main-finalization',
        'scenario-initialization',
        'code-understanding',
      ]) {
        assert.equal(
          session.systemPrompt.includes(`catchnet-role-id: ${roleId};`),
          expectedIds.includes(roleId),
          `${session.sessionKind} system prompt role marker mismatch: ${roleId}`,
        );
      }
    }
  }
}

function noopArchiver(): RunArchiver {
  return {
    archive: async (runId) => ({
      runId,
      status: 'completed',
      reportStatus: 'published',
      reportCommitSha: null,
      issues: [],
      progressed: true,
      archiveStatus: 'completed',
      errorMessage: null,
      indexerTriggered: false,
    }),
    scan: async () => [],
    retry: async (runId) => noopArchiver().archive(runId),
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  return waitForAsync(async () => predicate());
}

async function waitForAsync(predicate: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition was not reached');
}

function disabledBrowser() {
  return {
    isEnabled: () => false,
    serverDefinition: () => ({
      command: 'node',
      args: [],
      env: {},
      lifecycle: 'lazy' as const,
      directTools: false as const,
      excludeTools: [],
      requestTimeoutMs: 30_000,
    }),
    extension: () => ({ name: 'disabled-browser', hidden: true, factory: async () => undefined }),
    checkConnectivity: async () => ({
      status: 'not_configured' as const,
      message: '本地验收不需要浏览器',
      checkedAt: null,
      latencyMs: null,
    }),
  };
}

function git(args: string[], cwd: string) {
  return execFileAsync('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}
