import { randomBytes, randomUUID } from 'node:crypto';
import { appendScreenshotLabels } from './screenshot-inspection.js';
import type { Logger } from 'pino';
import { Type } from 'typebox';
import type { InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent';

import type {
  AgentConfig,
  RepositoryIssue,
  RepositoryConfig,
  RunActivity,
  RunDetail,
  RunPhase,
  RunResult,
  RunSummary,
} from '../../shared/types.js';
import {
  MarkdownValidationError,
  parseReportMarkdown,
  parseScenarioMarkdown,
  type ParsedReport,
} from '../repository/markdown.js';
import type { GitChangedFile, GitRepository } from '../repository/git-repository.js';
import { GitCommandError, RepositoryError } from '../repository/errors.js';
import type { RepositoryIndexer } from '../repository/indexer.js';
import type { RepositoryService } from '../repository/service.js';
import type { ConfigurationStore } from '../configuration.js';
import { SECRET_KEYS, type SecretStore } from '../security/secret-store.js';
import {
  createPlaywrightMcpAdapter,
  supportsVision,
  type BrowserMcpAdapter,
} from '../browser/playwright-mcp.js';
import { contentTypeFor, createOssAdapter, type OssAdapter } from '../storage/oss.js';
import {
  buildSessionInput,
  AgentSessionTerminationError,
  createArtifactWriterTool,
  createPlanWriterTool,
  createPiAgentSessionFactory,
  createReadArtifactTool,
  createRunnerCommandTool,
  createTargetContextTools,
  createTextResult,
  createWorkingScenarioTools,
} from './agent-session.js';
import {
  commandFailureMessage,
  createControlledCommandRunner,
  type ControlledCommandRunner,
  type ControlledCommandSession,
} from './command-runner.js';
import {
  createReviewerEvidenceTools,
  createRunEvidenceStore,
  redactCommandText,
  createRunnerEvidenceTools,
  type RunEvidenceStore,
} from './evidence.js';
import { createProviderAdapter, ProviderError, type ProviderAdapter } from './provider.js';
import { createIssueCandidateController, createRunHistoryTool } from './run-history.js';
import { createScenarioProgressController, type ProgressScenario } from './scenario-progress.js';
import { scenarioReviewSummary } from './scenario-review-summary.js';
import { snapshotSelectedScenarios, type SelectedScenarioSource } from './selected-scenarios.js';
import { createReviewReadOrder } from './review-order.js';
import { createBrowserObservationExtension } from './browser-observation.js';
import {
  assertScenarioResultsMatchPlan,
  ExecutionPlanError,
  parseExecutionScenarioPlan,
  validateExecutionScenarioPlan,
  type ExecutionScenarioCandidate,
} from './execution-plan.js';
import type { TargetChangeDescriptor } from './change-evidence.js';
import { SourceReadStore, sourceHash, type SourceStage } from './source-reads.js';
import type { TargetSearchResult } from './change-evidence.js';
import { createTestDataManager, createTestDataTools, type TestDataManager } from './test-data.js';
import { createControlledHttpTools } from './controlled-http.js';
import {
  collectRunCapabilities,
  type EnvironmentObservation,
  type RunCapabilities,
} from './capabilities.js';
import {
  createRoleInstructionLoader,
  RoleInstructionError,
  type RoleInstructionLoader,
} from './role-instructions.js';
import type { RunStore } from './store.js';
import type { RunRecoveryStore } from '../automation/recovery.js';
import { createRunId, RunWorkspace, RunWorkspaceError, RunWorkspaceStore } from './workspace.js';
import {
  ScenarioPatchError,
  validateScenarioPatchText,
  type ScenarioPatchValidation,
} from '../repository/scenario-patch.js';
import type {
  AgentRole,
  AgentSession,
  AgentSessionFactory,
  AgentSessionKind,
  RunArtifactName,
  RunContext,
  RunInput,
  RunSnapshot,
  RunState,
} from './types.js';

const TEST_ASSET_PREFIXES = [
  'docs/scenario-testing/scenarios/',
  'docs/scenario-testing/reports/',
] as const;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
import { SENSITIVE_SOURCE_PATH as SENSITIVE_PATH } from './source-reads.js';

export interface RunOrchestratorOptions {
  environmentRecommendation?: {
    sourceCommit: string;
    summary: string;
    record: (value: { runId: string; targetCommit: string; reason: string }) => void;
  };
  browserAllowedOrigins?: readonly string[];
  capabilityConfiguration?: RunCapabilities['configuration'];
  checkEnvironment?: (baseUrl: string, signal?: AbortSignal) => Promise<EnvironmentObservation>;
  configuration: ConfigurationStore;
  repository: RepositoryService;
  indexer?: RepositoryIndexer;
  reportDir: string;
  secretStore?: SecretStore;
  provider?: ProviderAdapter;
  sessions?: AgentSessionFactory;
  commandRunner?: ControlledCommandRunner;
  commandSessionFactory?: RunCommandSessionFactory;
  runtimeEnvironmentFactory?: RunRuntimeEnvironmentFactory;
  testPreparation?: RunContext['testPreparation'];
  browser?: BrowserMcpAdapter;
  oss?: OssAdapter;
  testData?: TestDataManager;
  testDataCleanupUrl?: string;
  runStore?: RunStore;
  recoveryStore?: RunRecoveryStore;
  now?: () => Date;
  id?: () => string;
  logger?: Logger;
  roleInstructions?: RoleInstructionLoader;
}

export type RunRuntimeEnvironmentOwner = {
  baseUrl: string | null;
  browserAvailable: boolean;
  sensitiveValues?: readonly string[];
  preparationResults?: RunContext['preparationResults'];
  close(): Promise<void>;
};
export type RunRuntimeEnvironmentFactory = (input: {
  repository: GitRepository;
  runId: string;
  targetCommit: string;
  scenarioPatch?: string;
  signal?: AbortSignal;
  onExitUnconfirmed?: () => void;
}) => Promise<RunRuntimeEnvironmentOwner>;

export type RunCommandSessionFactory = (input: {
  signal?: AbortSignal;
  onExitUnconfirmed?: () => void;
  repository: GitRepository;
  runId: string;
  targetCommit: string;
  scenarioPatch?: string;
}) => Promise<ControlledCommandSession>;

export interface RunOrchestrator {
  canStop(runId: string): boolean;
  requestStop(runId: string, requestedAt?: string): boolean;
  start(input: RunInput): Promise<RunSummary>;
  run(input: RunInput): Promise<RunDetail>;
  wait(runId: string): Promise<RunDetail | null>;
  current(): Promise<RunSummary | null>;
  list(): Promise<RunSummary[]>;
  get(runId: string): Promise<RunDetail | null>;
  recover(): Promise<void>;
}

export class RunOrchestratorError extends Error {
  readonly code:
    | 'RUN_ALREADY_ACTIVE'
    | 'RUN_REQUEST_INVALID'
    | 'RUN_TARGET_INVALID'
    | 'RUN_ARTIFACT_INVALID'
    | 'RUN_NOT_FOUND';

  constructor(code: RunOrchestratorError['code'], message: string) {
    super(message);
    this.name = 'RunOrchestratorError';
    this.code = code;
  }
}

export function createRunOrchestrator(options: RunOrchestratorOptions): RunOrchestrator {
  const secretStore = options.secretStore;
  const provider =
    options.provider ??
    createProviderAdapter(options.configuration, requireSecretStore(options.secretStore));
  const sessions = options.sessions ?? createPiAgentSessionFactory({ provider });
  const commandRunner = options.commandRunner ?? createControlledCommandRunner();
  const browser = options.browser ?? createPlaywrightMcpAdapter(options.configuration);
  const oss =
    options.oss ?? (secretStore ? createOssAdapter(options.configuration, secretStore) : undefined);
  const testData = options.testData ?? createTestDataManager();
  return new DefaultRunOrchestrator(
    { ...options, provider, browser, oss, testData },
    sessions,
    commandRunner,
    options.roleInstructions ?? createRoleInstructionLoader(),
  );
}

function requireSecretStore(secretStore: SecretStore | undefined): SecretStore {
  if (!secretStore) throw new Error('Run Orchestrator 缺少 Secret Store');
  return secretStore;
}

class DefaultRunOrchestrator implements RunOrchestrator {
  private readonly workspaceStore: RunWorkspaceStore;
  private readonly runs = new Map<string, RunState>();
  private readonly sourceReadStores = new WeakMap<RunContext, SourceReadStore>();
  private activeRun: RunState | undefined;
  private startInProgress = false;
  private progressedTarget: string | null = null;
  private readonly now: () => Date;
  private readonly id: () => string;

  canStop(runId: string): boolean {
    const state = this.runs.get(runId);
    return (
      !state ||
      (!state.completionCommitted && !['completed', 'failed', 'interrupted'].includes(state.status))
    );
  }

  requestStop(runId: string, requestedAt = this.now().toISOString()): boolean {
    const state = this.runs.get(runId);
    if (!state || !this.canStop(runId)) return false;
    if (!state.stopRequestedAt) {
      state.stopRequestedAt = requestedAt;
      state.stopReason = 'user_requested';
      this.setPhase(
        state,
        state.phase,
        '管理员请求停止；等待执行资源退出及 Harness 收尾',
        'warning',
      );
      state.stopController?.abort();
    }
    return true;
  }

  private assertNotStopped(): void {
    if (this.activeRun?.stopController?.signal.aborted) throw new Error('管理员已请求停止本次测试');
  }

  private async closeStoppedResource(close: () => Promise<void>): Promise<void> {
    // Retain the Run/queue slot until the owner confirms exit. Never treat a timeout
    // or a rejected Docker/extension shutdown as confirmation that work has stopped.
    for (;;) {
      const state = this.activeRun;
      const timer = setTimeout(() => {
        if (state)
          this.setPhase(
            state,
            state.phase,
            '停止收尾尚未确认资源退出，继续保留执行名额',
            'warning',
          );
      }, 30_000);
      try {
        await close();
        return;
      } catch {
        if (state)
          this.setPhase(
            state,
            state.phase,
            '资源退出核对失败；保留名额并重试所属资源收尾',
            'warning',
          );
      } finally {
        clearTimeout(timer);
      }
      await new Promise((resolve) => setTimeout(resolve, 30_000));
    }
  }

  constructor(
    private readonly options: RunOrchestratorOptions,
    private readonly sessions: AgentSessionFactory,
    private readonly commandRunner: ControlledCommandRunner,
    private readonly roleInstructions: RoleInstructionLoader,
  ) {
    this.workspaceStore = new RunWorkspaceStore(options.reportDir);
    this.now = options.now ?? (() => new Date());
    this.id = options.id ?? (() => createRunId(this.now().getTime(), randomBytes(10)));
  }

  async start(input: RunInput): Promise<RunSummary> {
    assertRunInput(input);
    if (this.activeRun || this.startInProgress) {
      throw new RunOrchestratorError('RUN_ALREADY_ACTIVE', '已有一个 Run 正在执行');
    }

    this.startInProgress = true;
    try {
      const runId = input.runId ?? this.id();
      const startedAt = this.now().toISOString();
      const workspace = await this.workspaceStore.create(runId);
      const state: RunState = {
        runId,
        status: 'queued',
        phase: 'preparing',
        result: null,
        trigger: input.trigger,
        request: input.request.trim(),
        baseCommit: null,
        targetCommit: null,
        includedCommits: [],
        startedAt,
        finishedAt: null,
        errorMessage: null,
        artifactNames: [],
        completedDirectory: null,
        runningDirectory: workspace.runningDirectory,
        evidence: [],
        scenarioMode: this.options.configuration.getRepository().scenarioMode,
        initialization: input.initialization === true,
        currentScenario: null,
        scenarioProgress: { completed: 0, total: 0 },
        activities: [{ at: startedAt, message: 'Run 已创建，等待准备', kind: 'phase' }],
        telemetry: { stages: [{ phase: 'preparing', startedAt, finishedAt: null }], sessions: [] },
        blockingReasons: [],
        updatedAt: startedAt,
        stopController: new AbortController(),
      };
      this.runs.set(runId, state);
      this.activeRun = state;
      this.startInProgress = false;
      state.completion = this.execute(state, workspace, input).catch((error: unknown) => {
        this.markExecutionFailure(state, error);
      });
      return toSummary(state);
    } catch (error) {
      this.startInProgress = false;
      throw error;
    }
  }

  async run(input: RunInput): Promise<RunDetail> {
    const summary = await this.start(input);
    const detail = await this.wait(summary.runId);
    if (!detail) throw new RunOrchestratorError('RUN_NOT_FOUND', 'Run 执行结果不存在');
    return detail;
  }

  async wait(runId: string): Promise<RunDetail | null> {
    const state = this.runs.get(runId);
    if (state?.completion) await state.completion;
    return this.get(runId);
  }

  async current(): Promise<RunSummary | null> {
    return this.activeRun ? toSummary(this.activeRun) : null;
  }

  async list(): Promise<RunSummary[]> {
    const seen = new Set<string>();
    const result: RunSummary[] = [];
    for (const state of this.runs.values()) {
      seen.add(state.runId);
      result.push(toSummary(state));
    }
    for (const runId of await this.workspaceStore.list('completed')) {
      if (seen.has(runId)) continue;
      const state = await this.readFilesystemRun(runId, 'completed');
      if (state) result.push(toSummary(state));
    }
    for (const runId of await this.workspaceStore.list('running')) {
      if (seen.has(runId)) continue;
      const state = await this.readFilesystemRun(runId, 'running');
      if (state) result.push(toSummary(state));
    }
    for (const recovered of this.options.recoveryStore?.list() ?? []) {
      if (!seen.has(recovered.runId)) result.push(recovered);
    }
    return result.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  }

  async get(runId: string): Promise<RunDetail | null> {
    const state = this.runs.get(runId);
    if (state) return this.readStateDetail(state);
    if ((await this.workspaceStore.list('completed')).includes(runId)) {
      const recovered = await this.readFilesystemRun(runId, 'completed');
      return recovered ? this.readStateDetail(recovered) : null;
    }
    if ((await this.workspaceStore.list('running')).includes(runId)) {
      const recovered = await this.readFilesystemRun(runId, 'running');
      return recovered ? this.readStateDetail(recovered) : null;
    }
    const interrupted = this.options.recoveryStore?.get(runId);
    return interrupted ? { ...interrupted, artifacts: {} } : null;
  }

  async recover(): Promise<void> {
    for (const runId of await this.workspaceStore.list('running')) {
      if (this.runs.has(runId)) continue;
      const workspace = this.workspaceStore.open(runId, 'running');
      const artifacts = await workspace.list();
      const timestamp = this.now().toISOString();
      const saved = this.options.recoveryStore?.get(runId);
      const checkpoint = this.options.recoveryStore?.readCheckpoint?.(runId);
      const state: RunState = {
        ...checkpoint,
        runId,
        status: 'interrupted',
        phase: 'interrupted',
        result: null,
        trigger: checkpoint?.trigger ?? 'manual',
        request: checkpoint?.request ?? '',
        baseCommit: checkpoint?.baseCommit ?? null,
        targetCommit: checkpoint?.targetCommit ?? null,
        includedCommits: checkpoint?.includedCommits ?? [],
        startedAt: checkpoint?.startedAt ?? timestamp,
        finishedAt: timestamp,
        errorMessage: '进程重启时 Run 尚在 running 目录，未恢复 Agent 会话',
        artifactNames: Object.keys(artifacts),
        completedDirectory: null,
        runningDirectory: workspace.runningDirectory,
        evidence: checkpoint?.evidence ?? [],
        ...(saved ?? {}),
      };
      this.runs.set(runId, state);
      if (!saved) {
        this.options.recoveryStore?.record(toSummary(state), {
          interruptedAt: timestamp,
          runningDirectory: workspace.runningDirectory,
        });
      }
    }
  }

  private async execute(state: RunState, workspace: RunWorkspace, input: RunInput): Promise<void> {
    let cleanupDone = false;
    let runtimeOwner: RunRuntimeEnvironmentOwner | undefined;
    const finishCleanup = async () => {
      if (cleanupDone) return;
      cleanupDone = true;
      return this.finishTestData(state, workspace);
    };
    try {
      state.status = 'running';
      this.setPhase(state, 'preparing', '正在固定 base、target 和提交范围');
      const prepared = await this.prepareRun(state, input);
      this.assertNotStopped();
      const history = await this.readHistoryIssues(state.runId);
      const context: RunContext = {
        runId: state.runId,
        request: state.request,
        trigger: state.trigger,
        baseCommit: state.baseCommit,
        targetCommit: prepared.targetCommit,
        includedCommits: state.includedCommits,
        startedAt: state.startedAt,
        reportFinishedAt: null,
        repositoryDirectory: prepared.repository.directory,
        runDirectory: workspace.runningDirectory,
        historyIssues: history.issues,
        historyIssuesAvailable: history.available,
        evidence: [],
        blockingReasons: [],
        runtimeBaseUrl: null,
        testPreparation: this.options.testPreparation
          ? structuredClone(this.options.testPreparation)
          : undefined,
        browserRequired: false,
        scenarioMode: this.options.configuration.getRepository().scenarioMode,
        initialization: input.initialization === true,
      };
      const evidenceStore = createRunEvidenceStore(workspace, this.options.oss, {
        reviewSecrets: () =>
          SECRET_KEYS.map((key) => this.options.secretStore?.get(key)).filter(
            (value): value is string => Boolean(value),
          ),
      });

      const registerRuntimeSecrets = (owner: RunRuntimeEnvironmentOwner | undefined) => {
        context.preparationResults = structuredClone(owner?.preparationResults ?? []);
        for (const value of owner?.sensitiveValues ?? []) {
          evidenceStore.registerSensitiveValue?.(value);
        }
      };

      runtimeOwner = this.options.runtimeEnvironmentFactory
        ? await this.options.runtimeEnvironmentFactory({
            repository: prepared.repository,
            runId: context.runId,
            targetCommit: context.targetCommit,
            signal: state.stopController?.signal,
            onExitUnconfirmed: () =>
              this.setPhase(
                state,
                state.phase,
                '应用运行资源尚未确认退出；继续保留名额并核对',
                'warning',
              ),
          })
        : undefined;
      registerRuntimeSecrets(runtimeOwner);

      context.runtimeBaseUrl =
        runtimeOwner?.baseUrl ??
        (this.options.configuration.getRepository().baseUrl.trim() || null);

      context.capabilities = await collectRunCapabilities({
        runId: context.runId,
        baseUrl: runtimeOwner?.baseUrl ?? this.options.configuration.getRepository().baseUrl,
        browserConfigured:
          (runtimeOwner?.browserAvailable ?? true) && (this.options.browser?.isEnabled() ?? false),
        testData: this.options.testData ?? createTestDataManager(),
        configuration: this.options.capabilityConfiguration,
        checkEnvironment: this.options.checkEnvironment,
        signal: state.stopController?.signal,
        now: this.now,
      });
      this.assertNotStopped();

      if (context.initialization)
        await this.assessInitializationPreflight(context, prepared.repository);
      await this.runMainA(state, workspace, prepared.repository, context);
      await this.assessBrowserRequirements(context);
      let scenarioDecision: ScenarioPatchDecision = 'none';
      if (context.initialization) {
        await this.runRunner(
          state,
          workspace,
          prepared.repository,
          context,
          evidenceStore,
          'initialization-reconnaissance',
        );
        await this.runInitializationCandidateMain(state, workspace, prepared.repository, context);
        await this.assessBrowserRequirements(context, true);
      }
      scenarioDecision = await this.prepareScenarioPatch(workspace, prepared.repository, context);
      if (scenarioDecision === 'review') {
        const closure = await this.finishScenarioReviewRunner(
          state,
          workspace,
          context,
          evidenceStore,
        );
        closure.testDataMessage = (await finishCleanup()) ?? closure.testDataMessage;
        await this.finishScenarioReviewRun(state, workspace, context, closure);
        return;
      }
      const scenarioPatch = await readOptionalScenarioPatch(workspace);
      if (scenarioPatch !== undefined && this.options.runtimeEnvironmentFactory) {
        // The planning environment uses only the immutable target. Recreate it from
        // the validated Run source before execution so the scenario patch never
        // enters the reusable image while the tested application and command
        // session observe the same source tree.
        if (runtimeOwner) await runtimeOwner.close();
        runtimeOwner = undefined;
        runtimeOwner = await this.options.runtimeEnvironmentFactory({
          repository: prepared.repository,
          runId: context.runId,
          targetCommit: context.targetCommit,
          scenarioPatch,
          signal: state.stopController?.signal,
          onExitUnconfirmed: () =>
            this.setPhase(
              state,
              state.phase,
              '应用运行资源尚未确认退出；继续保留名额并核对',
              'warning',
            ),
        });
        registerRuntimeSecrets(runtimeOwner);
        context.runtimeBaseUrl =
          runtimeOwner.baseUrl ??
          (this.options.configuration.getRepository().baseUrl.trim() || null);
        context.capabilities = await collectRunCapabilities({
          runId: context.runId,
          baseUrl: runtimeOwner.baseUrl ?? this.options.configuration.getRepository().baseUrl,
          browserConfigured:
            runtimeOwner.browserAvailable && (this.options.browser?.isEnabled() ?? false),
          testData: this.options.testData ?? createTestDataManager(),
          configuration: this.options.capabilityConfiguration,
          checkEnvironment: this.options.checkEnvironment,
          signal: state.stopController?.signal,
          now: this.now,
        });
        this.assertNotStopped();
      }
      try {
        if (context.initialization) {
          await this.runRunner(
            state,
            workspace,
            prepared.repository,
            context,
            evidenceStore,
            'initialization-validation',
          );
        } else if (!context.initialization) {
          await this.runRunner(
            state,
            workspace,
            prepared.repository,
            context,
            evidenceStore,
            'standard',
          );
        }
      } finally {
        try {
          await this.finishRunner(state, workspace, context, evidenceStore);
        } catch (error) {
          this.addBlockingReason(context, `Runner 收尾失败：${safeMessage(error)}`);
          await this.appendExecutionNotes(workspace, [
            `Runner 收尾失败，Run 已阻塞：${safeMessage(error)}`,
          ]).catch(() => undefined);
        }
      }
      await this.validateScenarioPatchForReview(workspace, prepared.repository, context);
      await this.runReviewer(state, workspace, context, evidenceStore);
      if ((evidenceStore?.readFailureCount?.() ?? 0) > 0) {
        this.addBlockingReason(context, 'Reviewer 无法读取一项或多项 evidence');
        await this.appendExecutionNotes(workspace, ['Reviewer 无法读取一项或多项 evidence。']);
      }
      if (
        context.browserRequired &&
        context.evidence.some((reference) => reference.contentType.startsWith('image/')) &&
        evidenceStore?.reviewReadCount &&
        evidenceStore.reviewReadCount() === 0
      ) {
        this.addBlockingReason(context, 'Reviewer 未读取截图 evidence，无法完成独立视觉审核');
        await this.appendExecutionNotes(workspace, [
          'Reviewer 未读取截图 evidence，无法完成独立视觉审核。',
        ]);
      }
      const patchBeforeFinalMain = await readOptionalScenarioPatch(workspace);
      await this.runMainB(state, workspace, context);
      await this.validateInitializationFinalPatch(
        workspace,
        prepared.repository,
        context,
        patchBeforeFinalMain,
      );
      state.blockingReasons = [...context.blockingReasons];
      state.updatedAt = this.now().toISOString();
      await this.forceInfrastructureBlockedReport(workspace, context);

      this.setPhase(state, 'finalizing', '正在校验最终报告并准备归档');
      await finishCleanup();
      const report = await this.validateFinalReport(state, workspace, context);
      this.assertNotStopped();
      state.completionCommitted = true;
      await workspace.finalize();
      state.result = report.result;
      state.status = 'completed';
      this.setPhase(state, 'completed', `Run 已完成：${report.result}`);
      state.finishedAt = this.now().toISOString();
      state.completedDirectory = workspace.completedDirectory;
      state.runningDirectory = null;
      state.artifactNames = Object.keys(
        await this.workspaceStore.open(state.runId, 'completed').list(),
      );
      await this.persistCompletedRun(state, report, {
        specialRun: false,
        scenarioMode: context.scenarioMode,
        initialization: context.initialization,
      });
      this.options.recoveryStore?.remove(state.runId);
      if (report.result === 'passed' && !this.options.runStore) {
        // Phase 5 moves progression to the SQLite-backed Archiver. Keep the
        // in-memory fallback for callers that intentionally use the Phase 3
        // orchestrator without an Archiver.
        this.progressedTarget = report.targetCommit;
      }
    } catch (error) {
      this.markExecutionFailure(state, error);
    } finally {
      await finishCleanup();
      if (runtimeOwner) {
        try {
          await runtimeOwner.close();
        } catch {
          state.errorMessage = [state.errorMessage, '应用运行资源清理失败或状态未知']
            .filter(Boolean)
            .join('；');
        }
      }
      await this.options.repository.cleanWorkspace().catch(() => undefined);
      if (state.stopRequestedAt && !state.completionCommitted) {
        state.status = 'interrupted';
        state.result = null;
        state.errorMessage = '管理员已停止测试；已执行操作保留，清理状态以实际回执为准';
        this.setPhase(state, 'interrupted', state.errorMessage, 'warning');
        state.finishedAt = this.now().toISOString();
        state.artifactNames = Object.keys(await workspace.list());
        this.options.recoveryStore?.record(toSummary(state), {
          runningDirectory: workspace.runningDirectory,
        });
      }
      if (this.activeRun === state) this.activeRun = undefined;
    }
  }

  private async prepareRun(
    state: RunState,
    input: RunInput,
  ): Promise<{ repository: GitRepository; targetCommit: string }> {
    const repository = await this.options.repository.getRepository();
    await repository.fetch();
    const targetCommit = input.targetCommit
      ? await repository.resolveCommit(input.targetCommit.trim())
      : await repository.remoteBranchHead(this.options.repository.getScenarioBranch());
    if (!targetCommit) {
      throw new RunOrchestratorError(
        'RUN_TARGET_INVALID',
        '无法固定目标 SHA：场景测试分支不存在或目标 ref 无效',
      );
    }
    const baseCommit = this.options.runStore?.getLastCompletedTarget() ?? this.progressedTarget;
    if (baseCommit) await this.options.repository.assertScenarioHistory(baseCommit, targetCommit);
    state.baseCommit = baseCommit;
    state.targetCommit = targetCommit;
    state.includedCommits = baseCommit
      ? await this.includedCommits(repository, baseCommit, targetCommit)
      : [];
    const checkedOut = await this.options.repository.checkoutTarget(targetCommit);
    if (checkedOut !== targetCommit) {
      throw new RunOrchestratorError(
        'RUN_TARGET_INVALID',
        '工作树 checkout 的 SHA 与目标 SHA 不一致',
      );
    }
    return { repository, targetCommit };
  }

  private async includedCommits(
    repository: GitRepository,
    baseCommit: string,
    targetCommit: string,
  ): Promise<string[]> {
    const commits = await repository.commitsBetween(baseCommit, targetCommit);
    return commits
      .filter(({ paths }) => paths.length === 0 || paths.some((path) => !isTestAssetPath(path)))
      .map(({ sha }) => sha);
  }

  private async readHistoryIssues(
    runId: string,
  ): Promise<{ issues: RepositoryIssue[]; available: boolean }> {
    try {
      return { issues: await this.options.repository.listIssues(), available: true };
    } catch (error) {
      this.options.logger?.warn(
        { runId, errorName: error instanceof Error ? error.name : 'UnknownError' },
        'run history issues unavailable',
      );
      return { issues: [], available: false };
    }
  }

  private async runMainA(
    state: RunState,
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
  ): Promise<void> {
    this.setPhase(state, 'main-a', 'Main · 规划正在分析变更并选择场景');
    const tools = [
      ...this.environmentRecommendationTools(context),
      ...createTargetContextTools(
        this.targetToolOptions(
          repository,
          context,
          'main-planning',
          workspace,
          context.initialization ? 'initialization-static' : 'main-planning',
        ),
      ),
      this.sourceReads(context, workspace).queryTool((text) => this.sanitizeSource(text)),
      createRunHistoryTool({
        runStore: this.options.runStore,
        recoveryStore: this.options.recoveryStore,
      }),
      createPlanWriterTool(
        '写入测试计划',
        '写入本次 Run 唯一的 plan.md。必须写完整 Markdown，不得写其他文件。',
        async (content, requiresBrowser, sourceReferences) => {
          await this.sourceReads(context, workspace).writePlan(
            content,
            requiresBrowser,
            sourceReferences,
            [context.initialization ? 'initialization-static' : 'main-planning'],
            (value) => workspace.writer('main-a').writePlan(value),
          );
          context.browserRequired = requiresBrowser;
        },
      ),
      ...(context.initialization
        ? []
        : [
            createArtifactWriterTool(
              'write_scenario_patch',
              '写入场景变更 patch',
              '只写入 docs/scenario-testing/scenarios/** 范围内的标准 git unified patch；不能直接修改目标仓库或其他目录。',
              async (content) => {
                await repository.validateScenarioPatch(context.targetCommit, content);
                await workspace.writer('main-a').writeScenarioPatch(content);
              },
            ),
          ]),
    ];
    await this.invoke(
      workspace,
      'main-planning',
      'main-a',
      this.options.configuration.getHarness().agents.main,
      context.repositoryDirectory,
      tools,
      mainAUserMessage(context),
      mainAOutputContract(context),
      context.initialization,
      [],
      context.initialization
        ? undefined
        : () => this.validatePlanningOutput(workspace, repository, context),
    );
    await assertArtifact(workspace, 'plan.md');
    if (!context.initialization) await parseExecutionScenarioPlan(await workspace.read('plan.md'));
  }

  private async assessInitializationPreflight(
    context: RunContext,
    repository: GitRepository,
  ): Promise<void> {
    if (!context.runtimeBaseUrl || !isValidTestEnvironmentUrl(context.runtimeBaseUrl)) {
      this.addBlockingReason(context, '初始化所需的非生产测试环境基础 URL 未配置或无效');
    }
    try {
      if (
        !this.options.secretStore?.has('testUsername') ||
        !this.options.secretStore.has('testPassword')
      ) {
        this.addBlockingReason(context, '初始化所需的测试账号未配置');
      }
    } catch {
      this.addBlockingReason(context, '初始化所需的测试账号不可读取');
    }
    try {
      await repository.listTree(context.targetCommit);
    } catch {
      this.addBlockingReason(context, '初始化无法读取固定 target 的仓库树');
    }
  }

  private async runInitializationCandidateMain(
    state: RunState,
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
  ): Promise<void> {
    this.setPhase(state, 'main-a', 'Main · 规划正在整理初始化候选场景');
    let planWriteSucceeded = false;
    let patchWriteAttempted = false;
    let patchWriteSucceeded = false;
    const tools = [
      ...this.environmentRecommendationTools(context),
      ...createTargetContextTools(
        this.targetToolOptions(
          repository,
          context,
          'main-planning',
          workspace,
          'initialization-candidate',
        ),
      ),
      this.sourceReads(context, workspace).queryTool((text) => this.sanitizeSource(text)),
      createRunHistoryTool({
        runStore: this.options.runStore,
        recoveryStore: this.options.recoveryStore,
      }),
      createReadArtifactTool((name) =>
        readAllowedArtifact(workspace, name, ['plan.md', 'execution.md']),
      ),
      createPlanWriterTool(
        '更新候选测试计划',
        '更新本次 Run 同一个 plan.md；必须保留静态依据和侦察事实，只能写计划 Markdown。',
        async (content, requiresBrowser, sourceReferences) => {
          await this.sourceReads(context, workspace).writePlan(
            content,
            requiresBrowser,
            sourceReferences,
            ['initialization-static', 'initialization-candidate'],
            (value) => workspace.writer('main-a').writePlan(value),
          );
          context.browserRequired = requiresBrowser;
          planWriteSucceeded = true;
        },
      ),
      createArtifactWriterTool(
        'write_scenario_patch',
        '写入候选场景 patch',
        '只写入 docs/scenario-testing/scenarios/** 范围内的标准 git unified patch；不能直接修改目标仓库或创建 suite、catalog、journey 或能力图文件。',
        async (content) => {
          patchWriteAttempted = true;
          patchWriteSucceeded = false;
          try {
            await repository.validateScenarioPatch(context.targetCommit, content);
          } catch (error) {
            throw new RunOrchestratorError(
              'RUN_ARTIFACT_INVALID',
              `候选场景 patch 无效，请修正后重新调用 write_scenario_patch：${safeMessage(error)}`,
            );
          }
          await workspace.writer('main-a').writeScenarioPatch(content);
          patchWriteSucceeded = true;
        },
      ),
    ];
    await this.invoke(
      workspace,
      'main-planning',
      'main-a',
      this.options.configuration.getHarness().agents.main,
      context.repositoryDirectory,
      tools,
      initializationCandidateUserMessage(context),
      initializationCandidateOutputContract(),
      true,
      [],
      async () => {
        if (!planWriteSucceeded)
          throw new ExecutionPlanError('候选 Main 未成功更新 plan.md，不能使用旧静态计划');
        if (patchWriteAttempted && !patchWriteSucceeded)
          throw new ExecutionPlanError('最后一次候选 patch 未成功写入，必须修正后重新提交');
        await this.validatePlanningOutput(workspace, repository, context);
      },
    );
    if (!planWriteSucceeded) {
      throw new RunOrchestratorError(
        'RUN_ARTIFACT_INVALID',
        '初始化候选 Main 未成功更新 plan.md，不能使用旧计划继续验证',
      );
    }
    if (patchWriteAttempted && !patchWriteSucceeded) {
      throw new RunOrchestratorError(
        'RUN_ARTIFACT_INVALID',
        '初始化候选场景 patch 未成功写入，不能使用旧计划或缺失 patch 继续验证',
      );
    }
    await assertArtifact(workspace, 'plan.md');
    parseExecutionScenarioPlan(await workspace.read('plan.md'));
  }

  private async validatePlanningOutput(
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
  ): Promise<void> {
    const patch = await readOptionalScenarioPatch(workspace);
    try {
      await repository.checkoutTarget(context.targetCommit);
      const scenarioChanges =
        patch === undefined
          ? undefined
          : await repository.applyScenarioPatch(context.targetCommit, patch);
      await this.progressScenarios(workspace, repository, { ...context, scenarioChanges });
    } finally {
      await repository.cleanWorkspace();
    }
  }

  private async prepareScenarioPatch(
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
  ): Promise<ScenarioPatchDecision> {
    const patch = await readOptionalScenarioPatch(workspace);
    if (patch === undefined) {
      if (context.initialization) {
        const executionPlan = parseExecutionScenarioPlan(await workspace.read('plan.md'));
        const targetScenes = (await repository.listTree(context.targetCommit)).filter(
          (entry) =>
            entry.type === 'blob' &&
            entry.path.startsWith('docs/scenario-testing/scenarios/') &&
            entry.path.endsWith('.md'),
        );
        if (targetScenes.length === 0 && !executionPlan.noScenarioTesting) {
          this.addBlockingReason(context, '初始化未生成候选场景 patch，无法建立可信场景基线');
        }
      }
      return 'none';
    }

    let metadata: ScenarioPatchValidation;
    try {
      metadata = validateScenarioPatchText(patch);
    } catch (error) {
      this.addBlockingReason(context, `场景 patch 校验失败：${safeMessage(error)}`);
      return 'review';
    }
    context.scenarioChanges = metadata;

    const requiresReview =
      context.scenarioMode === 'review-all' ||
      (context.scenarioMode === 'add-only' && !metadata.onlyAdds);
    try {
      if (requiresReview) {
        context.scenarioChanges = await repository.validateScenarioPatch(
          context.targetCommit,
          patch,
        );
      } else {
        context.scenarioChanges = await repository.applyScenarioPatch(context.targetCommit, patch);
      }
    } catch (error) {
      this.addBlockingReason(context, `场景 patch 校验失败：${safeMessage(error)}`);
      return 'review';
    }

    if (requiresReview) {
      this.addBlockingReason(
        context,
        context.scenarioMode === 'review-all'
          ? '当前场景模式 review-all 要求人工审核场景变更'
          : 'add-only 只允许直接发布纯新增 patch，本次 patch 含修改或 rename，需要人工审核',
      );
      return 'review';
    }
    return 'applied';
  }

  private async finishScenarioReviewRunner(
    state: RunState,
    workspace: RunWorkspace,
    context: RunContext,
    evidenceStore: RunEvidenceStore | undefined,
  ): Promise<ScenarioReviewClosure> {
    try {
      await this.finishRunner(state, workspace, context, evidenceStore);
    } catch (error) {
      this.addBlockingReason(context, `Runner 收尾失败：${safeMessage(error)}`);
      await this.appendExecutionNotes(workspace, [
        `Runner 收尾失败，特殊场景审核 Run 已阻塞：${safeMessage(error)}`,
      ]).catch(() => undefined);
    }
    const testData = { message: '测试数据由 Harness 统一收尾' };
    if (!evidenceStore) {
      return { testDataMessage: testData.message, evidenceDeleted: 0, evidenceDeleteFailures: 0 };
    }

    const cleanup = await evidenceStore.cleanupUploaded();
    if (cleanup.deleted.length > 0) {
      await this.appendExecutionNotes(workspace, [
        `特殊场景审核不保留执行 evidence；已删除 ${cleanup.deleted.length} 个已保存证据对象。`,
      ]);
    }
    for (const failure of cleanup.failures) {
      this.addBlockingReason(context, `特殊场景审核 evidence 删除失败：${failure.filename}`);
    }
    if (cleanup.failures.length > 0) {
      await this.appendExecutionNotes(
        workspace,
        cleanup.failures.map(
          (failure) => `特殊场景审核 evidence 删除失败：${failure.filename}（${failure.message}）`,
        ),
      );
    }
    context.evidence = [];
    state.evidence = [];
    return {
      testDataMessage: testData.message,
      evidenceDeleted: cleanup.deleted.length,
      evidenceDeleteFailures: cleanup.failures.length,
    };
  }

  private async finishScenarioReviewRun(
    state: RunState,
    workspace: RunWorkspace,
    context: RunContext,
    closure: ScenarioReviewClosure,
  ): Promise<void> {
    this.addBlockingReason(context, 'Run 等待场景变更人工审核，不等待 PR 合并');
    const finishedAt = this.now().toISOString();
    const secrets: string[] = [];
    for (const key of [
      'providerApiKey',
      'gitToken',
      'testUsername',
      'testPassword',
      'testDataCleanupToken',
      'ossAccessKeyId',
      'ossAccessKeySecret',
    ] as const) {
      // Fail closed if the Secret Store cannot supply the redaction values.
      const value = this.options.secretStore?.get(key);
      if (value) secrets.push(value);
    }
    const summary = scenarioReviewSummary(await workspace.read('plan.md'), secrets);
    const reportContent = buildScenarioReviewReport(state, context, finishedAt, closure, summary);
    assertSafeReportContent(reportContent, workspace, this.options.secretStore);
    await workspace.writer('main-b').writeReport(reportContent);
    const report = parseReportMarkdown(
      reportContent,
      `${workspace.runningDirectory}/report.md`,
      state.runId,
    );
    state.blockingReasons = [...context.blockingReasons];
    state.updatedAt = this.now().toISOString();
    this.assertNotStopped();
    state.completionCommitted = true;
    await workspace.finalize({ specialScenarioReview: true });
    state.result = report.result;
    state.status = 'completed';
    this.setPhase(state, 'completed', `场景审核 Run 已完成：${report.result}`);
    state.finishedAt = finishedAt;
    state.completedDirectory = workspace.completedDirectory;
    state.runningDirectory = null;
    state.artifactNames = Object.keys(
      await this.workspaceStore.open(state.runId, 'completed').list(),
    );
    await this.persistCompletedRun(state, report, {
      specialRun: true,
      scenarioMode: context.scenarioMode,
      initialization: context.initialization,
    });
    this.options.recoveryStore?.remove(state.runId);
  }

  private async validateInitializationFinalPatch(
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
    before: string | undefined,
  ): Promise<void> {
    if (!context.initialization) return;
    const after = await readOptionalScenarioPatch(workspace);
    if (after === before) return;
    if (after === undefined) {
      this.addBlockingReason(context, '初始化最终修订移除了候选场景 patch，未形成可发布基线');
      return;
    }
    try {
      context.scenarioChanges = await repository.validateScenarioPatch(context.targetCommit, after);
      this.addBlockingReason(context, '初始化最终 Main 修改了场景 patch，修订内容未重新执行');
    } catch (error) {
      this.addBlockingReason(context, `初始化最终场景 patch 校验失败：${safeMessage(error)}`);
    }
  }

  private async runRunner(
    state: RunState,
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
    evidenceStore: RunEvidenceStore | undefined,
    purpose: 'standard' | 'initialization-reconnaissance' | 'initialization-validation',
  ): Promise<void> {
    this.setPhase(
      state,
      'runner',
      purpose === 'initialization-reconnaissance'
        ? 'Runner 正在执行初始化运行时侦察'
        : 'Runner 正在执行场景并收集证据',
    );
    const progress =
      purpose === 'initialization-reconnaissance'
        ? undefined
        : createScenarioProgressController({
            state,
            allowedScenarios: await this.progressScenarios(workspace, repository, context, true),
            now: this.now,
          });
    let commandRunner = this.commandRunner;
    const operationContext = () =>
      progress?.operationContext() ?? { scope: 'initialization-reconnaissance', scenarioId: null };
    const progressTools = (progress?.tools ?? []).map((tool): ToolDefinition => ({
      ...tool,
      execute: async (...args) => {
        const result = await tool.execute(...args);
        if (
          !(result.details as Record<string, unknown> | undefined)?.error &&
          (state.scenarioProgress?.total ?? 0) > 0 &&
          evidenceStore?.captureObservation
        ) {
          try {
            await evidenceStore.captureObservation(context.targetCommit, {
              source: 'scenario-progress',
              event: tool.name,
              ...((result.details as Record<string, unknown>).progressEvent as Record<
                string,
                unknown
              >),
            });
          } catch {
            this.addBlockingReason(context, '场景进度证据保存失败');
          }
        }
        return result;
      },
    }));
    const tools = [
      ...createTargetContextTools(
        this.targetToolOptions(
          repository,
          context,
          'runner',
          workspace,
          purpose === 'standard' ? 'runner-execution' : purpose,
        ),
      ),
      ...createWorkingScenarioTools({
        list: () => repository.listWorkingScenarioFiles(),
        read: (path) => repository.readWorkingScenarioFile(path),
      }),
      createReadArtifactTool((name) => readAllowedArtifact(workspace, name, ['plan.md'])),
      createRunnerCommandTool(async (command, signal) => {
        const execution = {
          ...(progress?.recordOperation('command') ?? operationContext()),
          startedAt: this.now().toISOString(),
        };
        // Obtain redaction values before execution; failure must not persist raw output.
        let secrets: string[];
        try {
          if (!evidenceStore) throw new Error('evidence store unavailable');
          secrets = SECRET_KEYS.map((key) => this.options.secretStore?.get(key)).filter(
            (value): value is string => Boolean(value),
          );
        } catch {
          this.addBlockingReason(context, '受控命令证据存储或脱敏条件不可用');
          throw new Error('受控命令证据存储或脱敏条件不可用，未执行命令');
        }
        const capture = async (result: Parameters<RunEvidenceStore['captureCommand']>[2]) => {
          try {
            return await evidenceStore.captureCommand(
              command,
              context.targetCommit,
              result,
              secrets,
              { ...execution, finishedAt: this.now().toISOString() },
            );
          } catch {
            this.addBlockingReason(context, '受控命令结果保存失败，不能确认执行结果');
            throw new Error('受控命令结果保存失败，不能确认执行结果');
          }
        };
        let result;
        try {
          result = await commandRunner.run(command, {
            cwd: context.repositoryDirectory,
            runId: context.runId,
            targetCommit: context.targetCommit,
            signal,
          });
        } catch (error) {
          const diagnostic = redactCommandText(commandFailureMessage(error), secrets);
          const evidenceId = await capture({ error: diagnostic });
          throw new Error(`${diagnostic}（命令证据 ${evidenceId}）`);
        }
        const evidenceId = await capture(result);
        return { ...result, evidenceId };
      }),
      createRunnerEnvironmentTool(
        {
          ...this.options.configuration.getRepository(),
          baseUrl: context.runtimeBaseUrl ?? '',
        },
        this.options.secretStore,
      ),
      ...createTestDataTools(
        this.options.testData ?? createTestDataManager(),
        context.runId,
        undefined,
        async (observation) => {
          if (!evidenceStore?.captureObservation) throw new Error('证据存储不可用');
          return evidenceStore.captureObservation(context.targetCommit, {
            source: 'controlled-test-account-storage',
            ...observation,
          });
        },
        context.capabilities?.accountStorage,
      ),
      ...(evidenceStore && context.runtimeBaseUrl
        ? createControlledHttpTools({
            signal: state.stopController?.signal,
            baseUrl: context.runtimeBaseUrl,
            cleanupUrl: this.options.testDataCleanupUrl,
            runId: context.runId,
            getTestPassword: () => this.options.secretStore?.get('testPassword'),
            getCleanupToken: () => this.options.secretStore?.get('testDataCleanupToken'),
            registerSensitiveValue: (value) => evidenceStore.registerSensitiveValue?.(value),
            redact: (value) => evidenceStore.redactText?.(value) ?? value,
            capture: async (record) => {
              if (!evidenceStore.captureObservation) throw new Error('证据存储不可用');
              try {
                return await evidenceStore.captureObservation(context.targetCommit, {
                  ...record,
                  ...(progress?.recordOperation('http') ?? operationContext()),
                  at: this.now().toISOString(),
                });
              } catch {
                this.addBlockingReason(context, '受控 HTTP 证据保存失败');
                throw new Error('受控 HTTP 证据保存失败');
              }
            },
          })
        : []),
      ...progressTools,
      ...(evidenceStore ? createRunnerEvidenceTools(evidenceStore) : []),
      createArtifactWriterTool(
        'write_execution',
        '写入执行记录',
        '交付完整 execution.md 前逐项核对原计划必要验证与实际证据；有能力的遗漏须在本 Session 补做，缺资源保留 blocked 和已确认失败。记录观察、证据、偏差与未完成项。',
        (content) => {
          const progressError = progress?.completionError();
          if (progressError) throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', progressError);
          // Never persist raw output when the Secret Store is unavailable.
          let clean: string;
          try {
            if (evidenceStore?.redactText) clean = evidenceStore.redactText(content);
            else {
              const secrets = SECRET_KEYS.map((key) => this.options.secretStore?.get(key)).filter(
                (value): value is string => Boolean(value),
              );
              clean = redactCommandText(content, secrets, Number.MAX_SAFE_INTEGER);
            }
          } catch {
            throw new Error('执行记录脱敏不可用，未写入工件');
          }
          return workspace.writer('runner').writeExecution(clean);
        },
      ),
    ];
    const browserExtension =
      context.browserRequired && this.options.browser?.isEnabled()
        ? this.options.browser.extension(
            workspace.evidenceDirectory,
            context.runtimeBaseUrl,
            this.options.browserAllowedOrigins,
          )
        : undefined;
    if (browserExtension) evidenceStore?.allowBrowserRecords?.();
    const commandSession = this.options.commandSessionFactory
      ? await this.options.commandSessionFactory({
          signal: state.stopController?.signal,
          onExitUnconfirmed: () =>
            this.setPhase(
              state,
              state.phase,
              '准备中的执行资源尚未确认退出；继续保留名额并核对',
              'warning',
            ),
          repository,
          runId: context.runId,
          targetCommit: context.targetCommit,
          scenarioPatch:
            purpose === 'initialization-reconnaissance'
              ? undefined
              : await readOptionalScenarioPatch(workspace),
        })
      : undefined;
    commandRunner = commandSession ?? this.commandRunner;
    let forceClose: ReturnType<typeof setTimeout> | undefined;
    const forceStop = () => {
      if (commandSession)
        forceClose = setTimeout(() => {
          void commandSession.close().catch(() => undefined);
        }, 30_000);
    };
    state.stopController?.signal.addEventListener('abort', forceStop, { once: true });
    try {
      this.assertNotStopped();
      await this.invoke(
        workspace,
        'runner-execution',
        'runner',
        this.options.configuration.getHarness().agents.runner,
        context.repositoryDirectory,
        tools,
        runnerUserMessage(context, purpose),
        runnerOutputContract(),
        false,
        browserExtension && evidenceStore
          ? [
              browserExtension,
              createBrowserObservationExtension({
                store: evidenceStore,
                targetCommit: context.targetCommit,
                now: this.now,
                operationContext: () => progress?.recordOperation('browser') ?? operationContext(),
                onEvidenceFailure: (reason) => {
                  this.addBlockingReason(context, 'MCP 操作证据捕获失败');
                  this.options.logger?.warn(
                    { runId: context.runId, reason: reason ?? 'unknown' },
                    'browser evidence capture failed',
                  );
                },
              }),
            ]
          : browserExtension
            ? [browserExtension]
            : [],
      );
      const progressError = progress?.completionError();
      if (progressError) {
        throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', progressError);
      }
      await assertArtifact(workspace, 'execution.md');
    } finally {
      state.stopController?.signal.removeEventListener('abort', forceStop);
      if (forceClose) clearTimeout(forceClose);
      if (commandSession) {
        try {
          if (state.stopRequestedAt) await this.closeStoppedResource(() => commandSession.close());
          else await commandSession.close();
        } catch {
          if (state.stopRequestedAt) await this.closeStoppedResource(() => commandSession.close());
          this.addBlockingReason(context, '项目执行容器清理失败');
        }
      }
    }
  }

  private async progressScenarios(
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
    freezeForReview = false,
  ): Promise<ProgressScenario[]> {
    const plan = await workspace.read('plan.md');
    const executionPlan = parseExecutionScenarioPlan(plan);
    const candidates: ExecutionScenarioCandidate[] = [];
    const sources = new Map<string, SelectedScenarioSource>();
    const changes = new Map(
      context.scenarioChanges?.changes.map((change) => [change.newPath, change]),
    );
    const requiredIds: string[] = [];
    for (const path of await repository.listWorkingScenarioFiles()) {
      const content = await repository.readWorkingScenarioFile(path);
      const parsed = parseScenarioMarkdown(content, path);
      candidates.push({ id: parsed.id, name: parsed.name, status: parsed.status });
      if (freezeForReview && executionPlan.scenarioIds.includes(parsed.id)) {
        sources.set(parsed.id, { id: parsed.id, path, content });
      }
      const change = changes.get(path);
      if (context.initialization && change && parsed.status === 'approved') {
        // A byte-identical rename is asset maintenance, not a new assertion.
        const unchangedRename =
          change.kind === 'rename' &&
          change.oldPath !== null &&
          (await repository.readFile(context.targetCommit, change.oldPath)) === content;
        if (!unchangedRename) requiredIds.push(parsed.id);
      }
    }
    validateExecutionScenarioPlan(executionPlan, candidates);
    for (const id of requiredIds) {
      if (!executionPlan.scenarioIds.includes(id)) {
        throw new ExecutionPlanError(`初始化变更的 approved 场景未纳入执行清单：${id}`);
      }
    }
    // Freeze the validated, effective definitions before Runner can execute. Later
    // patch validation cleans the worktree, so Reviewer must not reread it then.
    if (freezeForReview) {
      delete context.selectedScenarioSnapshot;
      try {
        const selected = executionPlan.scenarioIds.map((id) => {
          const source = sources.get(id);
          if (!source) throw new Error('选定场景原文缺失');
          return source;
        });
        const secrets = selected.length
          ? SECRET_KEYS.map((key) => this.options.secretStore?.get(key)).filter(
              (value): value is string => Boolean(value),
            )
          : [];
        context.selectedScenarioSnapshot = snapshotSelectedScenarios(
          context.targetCommit,
          await readOptionalScenarioPatch(workspace),
          selected,
          secrets,
        );
      } catch {
        this.addBlockingReason(context, '选定场景原文无法完整、安全地提供给 Reviewer');
      }
    }
    const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    return executionPlan.scenarioIds.map((id) => {
      const scenario = byId.get(id);
      if (!scenario) throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', `场景不存在：${id}`);
      return { id: scenario.id, name: scenario.name };
    });
  }

  private async assessBrowserRequirements(
    context: RunContext,
    resetExisting = false,
  ): Promise<void> {
    if (resetExisting) {
      context.blockingReasons = context.blockingReasons.filter(
        (reason) =>
          !reason.startsWith('计划包含 UI 场景') && !reason.startsWith('Playwright MCP 连通性检查'),
      );
    }
    if (!context.browserRequired) return;

    const browser = this.options.browser;
    if (!browser?.isEnabled()) {
      this.addBlockingReason(context, '计划包含 UI 场景，但 Playwright MCP 未启用');
    }
    const baseUrl = context.runtimeBaseUrl?.trim() ?? '';
    if (baseUrl === '') {
      this.addBlockingReason(context, '计划包含 UI 场景，但测试环境基础 URL 未配置');
    } else if (!isValidTestEnvironmentUrl(baseUrl)) {
      this.addBlockingReason(context, '计划包含 UI 场景，但测试环境基础 URL 无效');
    }
    if (browser?.isEnabled()) {
      try {
        const connectivity = await browser.checkConnectivity();
        if (context.capabilities)
          context.capabilities.browser.verification =
            connectivity.status === 'ok' ? 'available' : 'unavailable';
        if (connectivity.status !== 'ok') {
          this.addBlockingReason(
            context,
            `Playwright MCP 连通性检查未通过：${connectivity.status}`,
          );
        }
      } catch {
        if (context.capabilities) context.capabilities.browser.verification = 'unavailable';
        this.addBlockingReason(context, 'Playwright MCP 连通性检查失败');
      }
    }
  }

  private async finishRunner(
    state: RunState,
    workspace: RunWorkspace,
    context: RunContext,
    evidenceStore: RunEvidenceStore | undefined,
  ): Promise<{ uploaded: boolean; uploadFailed: boolean }> {
    const notes: string[] = [];
    let files;
    let uploaded = false;
    let uploadFailed = false;
    try {
      files = await workspace.listEvidence();
    } catch (error) {
      uploadFailed = true;
      this.addBlockingReason(context, `读取 evidence 失败：${safeMessage(error)}`);
      notes.push(`读取 evidence 失败，未能上传证据：${safeMessage(error)}`);
      files = [];
    }

    if (files.length > 0 || (evidenceStore?.commandEvidenceIds().length ?? 0) > 0) {
      if (!evidenceStore) {
        uploadFailed = true;
        this.addBlockingReason(context, 'Run 产生了证据文件，但证据存储不可用');
        notes.push('Run 产生了证据文件，但证据存储不可用，已保留本地 evidence。');
      } else {
        try {
          const result = await evidenceStore.uploadAll();
          const references = result.references;
          context.evidence = references;
          state.evidence = references;
          this.checkpoint(state);
          uploaded = references.length > 0;
          notes.push(
            ...result.receipts.map(
              (receipt) =>
                `evidence 存证收据：${receipt.filename} · attempt ${receipt.attempt}/${receipt.maxAttempts} · ${receipt.status}${receipt.failureKind ? ` · ${receipt.failureKind}` : ''}${receipt.retryScheduled ? ' · 将重试' : ''}`,
            ),
          );
          if (result.failures.length > 0) {
            uploadFailed = true;
            for (const failure of result.failures) {
              this.addBlockingReason(context, `证据上传失败：${failure.filename}`);
              notes.push(`证据上传失败：${failure.filename}（${failure.message}）`);
            }
          } else {
            notes.push(
              this.options.oss?.storageKind === 'local'
                ? `已在本机固化 ${references.length} 个 evidence 文件；按本机保留期管理。`
                : `已上传 ${references.length} 个 evidence 文件。`,
            );
            notes.push(
              ...references.map((reference) => `evidence ${reference.filename}: ${reference.url}`),
            );
          }
          if (
            context.browserRequired &&
            !references.some((reference) => reference.contentType.startsWith('image/'))
          ) {
            this.addBlockingReason(context, 'UI 场景没有可供 Reviewer 查看 的截图 evidence');
            notes.push('UI 场景没有可供 Reviewer 查看 的截图 evidence。');
          }
        } catch (error) {
          uploadFailed = true;
          this.addBlockingReason(context, `证据上传失败：${safeMessage(error)}`);
          notes.push(`证据上传失败，已保留本地 evidence：${safeMessage(error)}`);
        }
      }
    }
    if (context.browserRequired && files.length > 0 && !evidenceStore) {
      this.addBlockingReason(context, 'UI 场景没有可供 Reviewer 查看 的截图 evidence');
    }
    if (context.browserRequired && files.length === 0) {
      this.addBlockingReason(context, 'UI 场景没有产生可审核的 evidence');
      notes.push('UI 场景没有产生可审核的 evidence。');
    }

    if (context.blockingReasons.length > 0) {
      notes.push(...context.blockingReasons.map((reason) => `Harness 阻塞：${reason}`));
    }
    await this.appendExecutionNotes(workspace, notes);
    return { uploaded, uploadFailed };
  }

  private async finishTestData(state: RunState, workspace: RunWorkspace): Promise<string> {
    const manager = this.options.testData ?? createTestDataManager();
    let ok = false;
    let hasData = false;
    let detail = '清理或独立核验异常，未确认完成；需要人工处理。';
    try {
      hasData = manager.pending(state.runId).length > 0;
      const cleanup = await manager.cleanup(state.runId);
      const final = manager.finalize(state.runId);
      ok = cleanup.ok && final.ok;
      detail = [
        cleanup.message,
        final.message,
        ...final.pending.map(
          (entry) =>
            `待处理：${entry.id}（${entry.status}${entry.rejectionReason ? `：${entry.rejectionReason}` : ''}）`,
        ),
        ...cleanup.receipts.map(
          (receipt) =>
            `独立核验：${receipt.dataId} · ${receipt.sourceId} · ${receipt.queriedAt} · absent=${receipt.absent} · sha256 ${receipt.sha256}`,
        ),
      ].join('\n\n');
    } catch {
      // Do not let a teardown exception replace the execution error or result.
    }
    try {
      const secrets = SECRET_KEYS.map((key) => this.options.secretStore?.get(key)).filter(
        (value): value is string => Boolean(value),
      );
      detail = redactCommandText(detail, secrets);
    } catch {
      detail = '清理详情的脱敏条件不可用，未展示原始信息；请检查 Harness。';
    }
    const message = `测试数据清理${ok ? '完成' : '未完成，需要处理'}；不改变本次功能验证结果。`;
    this.setPhase(
      state,
      state.phase,
      message,
      ok ? 'info' : 'warning',
      ok ? 'test_data_cleanup_completed' : 'test_data_cleanup_failed',
    );
    const section = `\n\n## Harness 清理收尾\n\n${message}\n\n${detail}\n`;
    try {
      if (await workspace.exists('report.md')) {
        const report = await workspace.read('report.md');
        await workspace
          .writer('main-b')
          .writeReport(
            report.trimEnd() + section.replace(/\n/g, report.includes('\r\n') ? '\r\n' : '\n'),
          );
      } else if (await workspace.exists('execution.md')) {
        await this.appendExecutionNotes(workspace, [message, detail]);
      } else if (hasData || !ok) {
        await workspace.writer('runner').writeExecution(`# Harness 异常收尾记录${section}`);
      }
    } catch {
      this.setPhase(
        state,
        state.phase,
        '清理收尾记录保存失败，请检查 Harness；不改变功能验证结论',
        'warning',
        'test_data_cleanup_record_failed',
      );
    }
    return `${message}\n\n${detail}`;
  }

  private async appendExecutionNotes(
    workspace: RunWorkspace,
    notes: readonly string[],
  ): Promise<void> {
    if (notes.length === 0) return;
    if (!(await workspace.exists('execution.md'))) return;
    const current = await workspace.read('execution.md');
    const uniqueNotes = [...new Set(notes.filter((note) => note.trim() !== ''))];
    if (uniqueNotes.length === 0) return;
    const appendix = `\n\n## Harness 收尾记录\n\n${uniqueNotes
      .map((note) => `- ${note}`)
      .join('\n')}\n`;
    await workspace.writer('runner').writeExecution(`${current.trimEnd()}${appendix}`);
  }

  private addBlockingReason(context: RunContext, reason: string): void {
    const normalized = reason.trim();
    if (normalized !== '' && !context.blockingReasons.includes(normalized)) {
      context.blockingReasons.push(normalized);
    }
  }

  private async runReviewer(
    state: RunState,
    workspace: RunWorkspace,
    context: RunContext,
    evidenceStore: RunEvidenceStore | undefined,
  ): Promise<void> {
    this.setPhase(state, 'reviewer', 'Reviewer 正在独立审核执行结果');
    if (!context.selectedScenarioSnapshot) {
      this.addBlockingReason(context, '选定场景原文快照不可用，不能仅依据 Main 摘要确认通过');
    }
    const readOrder = createReviewReadOrder(
      (name) =>
        readAllowedArtifact(workspace, name, ['plan.md', 'execution.md', 'scenario-changes.patch']),
      context.evidence
        .filter((item) => contentTypeFor(item.filename).startsWith('image/'))
        .map((item) => item.filename),
      () => this.addBlockingReason(context, 'Reviewer 原始图片读取失败，不能确认通过'),
      await workspace.exists('scenario-changes.patch'),
      () => this.addBlockingReason(context, 'Reviewer 无法读取受控命令证据，不能确认相关结果'),
      () => this.addBlockingReason(context, 'Reviewer 无法读取浏览器原始记录，不能确认相关结果'),
    );
    const tools = [
      createReadArtifactTool(readOrder.readArtifact),
      this.sourceReads(context, workspace).queryTool((text) => this.sanitizeSource(text)),
      ...(evidenceStore
        ? createReviewerEvidenceTools(
            evidenceStore,
            async () => {
              let visionAvailable = false;
              try {
                const model = await this.options.provider?.resolveModel('reviewer');
                visionAvailable = model ? supportsVision(model) : false;
              } catch {
                /* Unknown capability is not permission to deliver images. */
              }
              if (!visionAvailable) {
                this.addBlockingReason(
                  context,
                  'Reviewer 模型不支持或无法确认图像输入，不能审核图片证据',
                );
              }
              return visionAvailable;
            },
            ({ filename, kind, durationMs }) => {
              this.setPhase(
                state,
                state.phase,
                `证据读取失败：${filename}；类别=${kind}；耗时=${durationMs}ms`,
                'warning',
              );
            },
          ).map(readOrder.wrap)
        : []),
      createArtifactWriterTool(
        'write_review',
        '写入独立审核',
        '写入本次 Run 的完整 review.md。必须独立核对执行证据，并通过 read_run_artifact 成功读取 execution.md 后再提交；仅当 execution_scenarios 为空时审核零执行场景的理由。',
        (content) => {
          readOrder.assertReviewReady();
          return workspace.writer('reviewer').writeReview(content);
        },
      ),
    ];
    await this.invoke(
      workspace,
      'reviewer-audit',
      'reviewer',
      this.options.configuration.getHarness().agents.reviewer,
      context.runDirectory,
      tools,
      reviewerUserMessage(context),
      reviewerOutputContract(),
      false,
    );
    await assertArtifact(workspace, 'review.md');
  }

  private async validateScenarioPatchForReview(
    workspace: RunWorkspace,
    repository: GitRepository,
    context: RunContext,
  ): Promise<void> {
    const patch = await readOptionalScenarioPatch(workspace);
    if (patch === undefined) return;
    try {
      context.scenarioChanges = await repository.validateScenarioPatch(context.targetCommit, patch);
    } catch (error) {
      this.addBlockingReason(context, `Reviewer 前场景 patch 校验失败：${safeMessage(error)}`);
      await this.appendExecutionNotes(workspace, [
        `Reviewer 前场景 patch 校验失败：${safeMessage(error)}`,
      ]).catch(() => undefined);
    }
  }

  private async runMainB(
    state: RunState,
    workspace: RunWorkspace,
    context: RunContext,
  ): Promise<void> {
    this.setPhase(state, 'main-b', 'Main · 最终汇总正在汇总最终报告');
    context.reportFinishedAt = this.now().toISOString();
    const artifactsRead = new Set<string>();
    const issueCandidates = createIssueCandidateController(
      { runStore: this.options.runStore, repository: this.options.repository },
      () => artifactsRead.has('plan.md') && artifactsRead.has('review.md'),
    );
    const tools = [
      createReadArtifactTool(async (name) => {
        const content = await readAllowedArtifact(workspace, name, [
          'plan.md',
          'review.md',
          ...(context.initialization ? ['scenario-changes.patch' as const] : []),
        ]);
        artifactsRead.add(name);
        return content;
      }),
      issueCandidates.tool,
      createArtifactWriterTool(
        'write_report',
        '写入最终报告',
        '写入本次 Run 唯一的 report.md。必须使用指定最小 frontmatter，不得写其他文件。',
        async (content) => {
          if (/^## Harness 清理收尾\s*$/m.test(content)) {
            throw new RunOrchestratorError(
              'RUN_ARTIFACT_INVALID',
              'Harness 清理收尾由系统在 Session 结束后写入',
            );
          }
          const normalized = normalizeFinalReportFrontmatter(content);
          try {
            parseReportMarkdown(normalized, 'report.md', state.runId);
          } catch (error) {
            throw new RunOrchestratorError(
              'RUN_ARTIFACT_INVALID',
              `最终报告格式无效，请修正后重新调用 write_report：${safeMessage(error)}`,
            );
          }
          await workspace
            .writer('main-b')
            .writeReport(appendScreenshotLabels(normalized, context.evidence));
        },
      ),
      ...(context.initialization
        ? [
            createArtifactWriterTool(
              'write_scenario_patch',
              '修订候选场景 patch',
              '初始化最终修订只能继续写入 docs/scenario-testing/scenarios/** 范围内的标准 git unified patch；不能修改其他目录。',
              (content) => workspace.writer('main-b').writeScenarioPatch(content),
            ),
          ]
        : []),
    ];
    await this.invoke(
      workspace,
      'main-finalization',
      'main-b',
      this.options.configuration.getHarness().agents.main,
      context.runDirectory,
      tools,
      mainBUserMessage(context),
      mainBOutputContract(),
      context.initialization,
    );
    await assertArtifact(workspace, 'report.md');
    const reportContent = await workspace.read('report.md');
    const report = parseReportMarkdown(
      reportContent,
      `${workspace.runningDirectory}/report.md`,
      state.runId,
    );
    for (const bug of report.confirmedBugs) {
      const coverage = issueCandidates.coverageForBug(bug.key, bug.title);
      if (coverage === 'none') {
        throw new RunOrchestratorError(
          'RUN_ARTIFACT_INVALID',
          'Main · 最终汇总必须为每个 confirmed Bug 先查询对应的相似 Issue 候选',
        );
      }
      if (coverage === 'gap' && !hasIssueCoverageGap(reportContent, bug.key)) {
        throw new RunOrchestratorError(
          'RUN_ARTIFACT_INVALID',
          'Issue 候选查询 unavailable 或预算耗尽时必须在报告记录覆盖缺口',
        );
      }
    }
  }

  private async invoke(
    workspace: RunWorkspace,
    sessionKind: AgentSessionKind,
    role: AgentRole,
    config: AgentConfig,
    cwd: string,
    tools: ReturnType<typeof createTargetContextTools>,
    userMessage: string,
    outputContract: string,
    initialization: boolean,
    extensionFactories: InlineExtension[] = [],
    validateOutput?: () => Promise<void>,
  ): Promise<void> {
    let session: AgentSession | undefined;
    let stage = 'role-instructions';
    let disposeFailure: unknown;
    const sessionRecord: import('../../shared/types.js').SessionUsageRecord = {
      sessionId: randomUUID(),
      kind: sessionKind,
      startedAt: this.now().toISOString(),
      finishedAt: null,
      usage: null,
    };
    try {
      this.assertNotStopped();
      const instructions = await this.roleInstructions.load(sessionKind, initialization);
      const systemPrompt = buildSystemPrompt(sessionKind, instructions.content, outputContract);
      stage = 'session-input';
      const input = buildSessionInput(
        role,
        sessionKind,
        config,
        cwd,
        tools,
        systemPrompt,
        userMessage,
        instructions.versions,
        extensionFactories,
      );
      input.signal = this.activeRun?.stopController?.signal;
      // The argument controls role-resource loading (Runner/Reviewer pass false),
      // while the Run flag governs the thinking policy for every initialization role.
      if (this.activeRun?.initialization || initialization) input.thinkingPolicy = 'highest';
      input.onThinkingResolved = (thinking) => {
        sessionRecord.thinking = thinking;
      };
      stage = 'session-create';
      session = await this.sessions.create(input);
      if (this.activeRun?.telemetry) {
        this.activeRun.telemetry.sessions.push(sessionRecord);
        this.checkpoint(this.activeRun);
      }

      stage = 'session-prompt';
      await session.prompt(input.userMessage);
      this.assertNotStopped();
      if (validateOutput) {
        stage = 'output-validation';
        // Keep correction in the same isolated Session; never launch extra roles or loop unboundedly.
        for (let attempt = 0; ; attempt += 1) {
          try {
            await validateOutput();
            break;
          } catch (error) {
            if (attempt >= 2) throw error;
            stage = 'correction-prompt';
            await session.prompt(
              `规划工件联合校验失败：${safeMessage(error)}\n请在当前 Session 修正完整 plan.md/场景 patch 后结束。execution_scenarios 只能引用应用后实际存在的 approved 场景；draft/deprecated 不可执行。不要通过删去必需覆盖来掩盖问题，也不要重复发送未修正工件。`,
            );
            this.assertNotStopped();
            stage = 'output-validation';
          }
        }
      }
    } catch (error) {
      this.options.logger?.error(
        {
          sessionKind,
          stage,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorCode:
            error instanceof Error &&
            'code' in error &&
            typeof error.code === 'string' &&
            /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
              ? error.code
              : undefined,
        },
        'agent session failed',
      );
      throw error;
    } finally {
      sessionRecord.finishedAt = this.now().toISOString();
      if (session) {
        try {
          const usage = session.usage?.();
          sessionRecord.usage = usage ?? null;
        } catch (error) {
          this.options.logger?.warn(
            { sessionKind, errorName: error instanceof Error ? error.name : 'UnknownError' },
            'agent session usage unavailable',
          );
        }
        try {
          if (session)
            await workspace.recordAgentUsage(sessionKind, sessionRecord.usage, {
              ...sessionRecord,
              finishedAt: sessionRecord.finishedAt!,
            });
        } catch {
          this.options.logger?.warn(
            { sessionKind },
            'agent session accounting could not be persisted',
          );
        }
        if (this.activeRun) this.checkpoint(this.activeRun);
        try {
          if (this.activeRun?.stopRequestedAt)
            await this.closeStoppedResource(async () => {
              await session!.dispose();
            });
          else await session.dispose();
        } catch (error) {
          if (this.activeRun?.stopRequestedAt) {
            await this.closeStoppedResource(async () => {
              await session!.dispose();
            });
          }
          this.options.logger?.error(
            {
              sessionKind,
              stage: 'session-dispose',
              errorName: error instanceof Error ? error.name : 'UnknownError',
            },
            'agent session failed',
          );
          disposeFailure = error;
        }
      }
    }
    if (disposeFailure !== undefined) throw disposeFailure;
  }

  private sourceReads(context: RunContext, workspace: RunWorkspace): SourceReadStore {
    let store = this.sourceReadStores.get(context);
    if (!store) {
      store = new SourceReadStore(
        context.runId,
        sourceHash(this.options.configuration.getRepository().repository),
        (content) => workspace.writeSourceReads(content),
      );
      this.sourceReadStores.set(context, store);
    }
    return store;
  }

  private environmentRecommendationTools(context: RunContext): ToolDefinition[] {
    const config = this.options.environmentRecommendation;
    if (!config) return [];
    return [
      {
        name: 'recommend_environment_update',
        label: '建议更新启动配置',
        description: `正常分析发现启动脚本、依赖或服务结构变化时，记录具体原因，供用户在配置页决定是否更新。只提醒，不修改配置或调用生成模型。当前配置来源：${config.sourceCommit}；摘要：${config.summary}`,
        parameters: Type.Object({ reason: Type.String({ minLength: 1, maxLength: 1000 }) }),
        execute: async (_id, params) => {
          const reason = this.sanitizeSource((params as { reason: string }).reason.trim());
          if (!reason) throw new Error('需要具体的配置更新原因');
          config.record({ runId: context.runId, targetCommit: context.targetCommit, reason });
          return createTextResult('已记录提醒，启动配置保持不变，等待用户点击更新。');
        },
      },
    ];
  }

  private sanitizeSource(text: string): string {
    const secrets = SECRET_KEYS.map((key) => this.options.secretStore?.get(key)).filter(
      (value): value is string => Boolean(value),
    );
    return redactCommandText(text, secrets, Number.MAX_SAFE_INTEGER);
  }

  private targetToolOptions(
    repository: GitRepository,
    context: RunContext,
    audience: 'main-planning' | 'runner',
    workspace: RunWorkspace,
    stage: SourceStage,
  ) {
    const options: Parameters<typeof createTargetContextTools>[0] = {
      baseCommit: context.baseCommit,
      targetCommit: context.targetCommit,
      sourceReads: this.sourceReads(context, workspace).session(stage),
      sanitize: (text) => this.sanitizeSource(text),
      readFile: async (path: string) => {
        if (SENSITIVE_PATH.test(path)) return { status: 'unreadable' };
        assertReadableTargetPath(path);
        try {
          const content = (await repository.readTextFileAtCommit(context.targetCommit, path))
            .content;
          return { status: content === '' ? 'empty' : 'ok', content };
        } catch (error) {
          if (error instanceof RepositoryError && error.code === 'TARGET_UNREADABLE')
            return { status: 'unreadable' };
          throw error;
        }
      },
      listFiles: async () =>
        (await repository.listTree(context.targetCommit))
          .filter(
            (entry) =>
              entry.type === 'blob' &&
              (entry.mode === '100644' || entry.mode === '100755') &&
              !SENSITIVE_PATH.test(entry.path),
          )
          .map((entry) => entry.path),
      search: async (query: string) => this.searchTarget(repository, context.targetCommit, query),
      context: () =>
        JSON.stringify(
          audience === 'runner'
            ? runnerContext(context)
            : {
                ...this.mainPlanningContext(context),
              },
        ),
    };
    if (audience === 'main-planning') {
      options.changeEvidence = {
        sourceReads: options.sourceReads,
        sanitize: options.sanitize,
        baseCommit: context.baseCommit,
        targetCommit: context.targetCommit,
        listChanges: async () =>
          (await repository.changedFiles(context.baseCommit, context.targetCommit)).map((change) =>
            toTargetChangeDescriptor(change),
          ),
        readDiff: async (path) => {
          if (SENSITIVE_PATH.test(path)) {
            return { status: 'unreadable', reason: '变化路径受限，不能读取其内容' } as const;
          }
          if (context.baseCommit === null) {
            return { status: 'no_baseline', reason: '本 Run 没有可比较的 base commit' } as const;
          }
          try {
            const change = (
              await repository.changedFiles(context.baseCommit, context.targetCommit)
            ).find((item) => item.oldPath === path || item.newPath === path);
            if (change && !toTargetChangeDescriptor(change).readable) {
              return { status: 'unreadable', reason: '变化的前后路径或文件类型受限' } as const;
            }
            return {
              status: 'ok',
              content: await repository.readTextDiff(
                context.baseCommit,
                context.targetCommit,
                path,
              ),
            } as const;
          } catch (error) {
            if (error instanceof RepositoryError && error.code === 'TARGET_UNREADABLE') {
              return { status: 'unreadable', reason: '变化不是可审核的普通文本' } as const;
            }
            throw error;
          }
        },
        readFile: async (version, path) => {
          if (SENSITIVE_PATH.test(path)) {
            return { status: 'unreadable', reason: '固定版本路径受限，不能读取其内容' } as const;
          }
          if (version === 'base' && context.baseCommit === null) {
            return { status: 'no_baseline' } as const;
          }
          try {
            const commit = version === 'base' ? context.baseCommit : context.targetCommit;
            if (!commit) return { status: 'no_baseline' } as const;
            const content = (await repository.readTextFileAtCommit(commit, path)).content;
            return {
              status: content === '' ? 'empty' : 'ok',
              content,
            } as const;
          } catch (error) {
            if (error instanceof RepositoryError && error.code === 'TARGET_UNREADABLE') {
              return { status: 'unreadable', reason: '固定版本不是可审核的普通文本' } as const;
            }
            throw error;
          }
        },
      };
    }
    return options;
  }

  private mainPlanningContext(context: RunContext): Record<string, unknown> {
    const repositoryConfig = this.options.configuration.getRepository();
    const harnessConfig = this.options.configuration.getHarness();
    const indexErrors: Array<{ path: string; message: string }> = [];
    let indexedScenarios: Array<Record<string, unknown>> = [];
    let indexedReports: Array<Record<string, unknown>> = [];
    let indexState: {
      commitSha: string | null;
      syncedAt: string | null;
      errors: Array<{ path: string; message: string }>;
    } = { commitSha: null, syncedAt: null, errors: [] };
    if (this.options.indexer) {
      try {
        indexedScenarios = this.options.indexer.listScenarios().map((scenario) => ({
          id: scenario.id,
          name: scenario.name,
          description: scenario.description,
          status: scenario.status,
          tags: scenario.tags,
          indexCommit: scenario.commitSha,
          indexedAt: scenario.indexedAt,
        }));
      } catch {
        indexErrors.push({
          path: 'scenarios',
          message: '场景索引暂不可用，请回到固定 target 核对',
        });
      }
      try {
        const state = this.options.indexer.indexState();
        indexState = {
          commitSha: state.commitSha,
          syncedAt: state.syncedAt,
          errors: state.errors.map(({ path, message }) => ({ path, message })),
        };
      } catch {
        indexErrors.push({ path: 'index-state', message: '场景索引状态暂不可用' });
      }
      try {
        indexedReports = this.options.indexer.listReports().map((report) => ({
          runId: report.runId,
          result: report.result,
          targetCommit: report.targetCommit,
          scenarioResults: report.scenarioResults,
        }));
      } catch {
        indexErrors.push({ path: 'reports', message: '历史报告索引暂不可用' });
      }
    }
    const mergedIndexErrors = [...indexState.errors, ...indexErrors];
    return {
      ...mainPlanningContext(context),
      scenarioLanguage: harnessConfig.language,
      scenarioLabels: [...repositoryConfig.scenarioLabels],
      scenarioIndex: indexState
        ? {
            commit: indexState.commitSha,
            syncedAt: indexState.syncedAt,
            stale: indexState.commitSha !== null && indexState.commitSha !== context.targetCommit,
            errors: mergedIndexErrors,
          }
        : { commit: null, syncedAt: null, stale: true, errors: [] },
      indexedScenarios,
      indexedReports,
    };
  }

  private async searchTarget(
    repository: GitRepository,
    targetCommit: string,
    query: string,
  ): Promise<TargetSearchResult> {
    if (query.trim() === '') throw new Error('Empty source query');
    const normalizedQuery = query.toLocaleLowerCase();
    const matches: string[] = [];
    const limits = new Set<string>(['regular_non_sensitive_paths_only']);
    let scannedFiles = 0;
    for (const entry of await repository.listTree(targetCommit)) {
      if (
        entry.type !== 'blob' ||
        (entry.mode !== '100644' && entry.mode !== '100755') ||
        SENSITIVE_PATH.test(entry.path)
      )
        continue;
      if (matches.length >= 100) {
        limits.add('match_limit');
        break;
      }
      try {
        const content = (await repository.readTextFileAtCommit(targetCommit, entry.path)).content;
        if (Buffer.byteLength(content, 'utf8') > MAX_SEARCH_FILE_BYTES) {
          limits.add('large_files_skipped');
          continue;
        }
        scannedFiles++;
        if (content.toLocaleLowerCase().includes(normalizedQuery)) matches.push(entry.path);
      } catch {
        limits.add('unreadable_or_unavailable_files_skipped');
      }
    }
    return { paths: matches, limits: [...limits], scannedFiles };
  }

  private async validateFinalReport(
    state: RunState,
    workspace: RunWorkspace,
    context: RunContext,
  ): Promise<ParsedReport> {
    const reportContent = await workspace.read('report.md');
    assertSafeReportContent(reportContent, workspace, this.options.secretStore);
    let parsed: ParsedReport;
    try {
      parsed = parseReportMarkdown(
        reportContent,
        `${workspace.runningDirectory}/report.md`,
        state.runId,
      );
    } catch (error) {
      throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', safeMessage(error));
    }
    try {
      const executionPlan = parseExecutionScenarioPlan(await workspace.read('plan.md'));
      assertScenarioResultsMatchPlan(executionPlan, parsed.scenarioResults);
    } catch (error) {
      throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', safeMessage(error));
    }
    if (
      parsed.trigger !== state.trigger ||
      parsed.baseCommit !== state.baseCommit ||
      parsed.targetCommit !== state.targetCommit ||
      !sameStringArray(parsed.includedCommits, state.includedCommits)
    ) {
      throw new RunOrchestratorError(
        'RUN_ARTIFACT_INVALID',
        '最终报告中的 Run 范围与固定执行范围不一致',
      );
    }

    const expected = aggregateResult(
      parsed.scenarioResults.map((item) => item.result),
      parsed.confirmedBugs.length > 0,
    );
    if (
      parsed.result !== expected &&
      !(
        parsed.result === 'blocked' &&
        (expected !== 'passed' || context.blockingReasons.length > 0)
      )
    ) {
      throw new RunOrchestratorError(
        'RUN_ARTIFACT_INVALID',
        '最终报告结果与场景结果聚合优先级不一致',
      );
    }
    if (parsed.result === 'failed' && parsed.confirmedBugs.length === 0) {
      throw new RunOrchestratorError(
        'RUN_ARTIFACT_INVALID',
        'failed 报告必须至少包含一个 confirmed bug',
      );
    }
    return parsed;
  }

  private async persistCompletedRun(
    state: RunState,
    report: ParsedReport,
    options: {
      specialRun: boolean;
      scenarioMode: RunContext['scenarioMode'];
      initialization: boolean;
    },
  ): Promise<void> {
    if (!this.options.runStore || !state.completedDirectory) return;
    try {
      const artifacts = await this.workspaceStore.open(state.runId, 'completed').list();
      this.options.runStore.importCompleted({
        runId: state.runId,
        trigger: report.trigger,
        request: state.request,
        baseCommit: report.baseCommit,
        targetCommit: report.targetCommit,
        includedCommits: report.includedCommits,
        result: report.result,
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        completedDirectory: state.completedDirectory,
        artifacts,
        scenarioResults: report.scenarioResults,
        confirmedBugs: report.confirmedBugs,
        evidence: state.evidence,
        blockingReasons: state.blockingReasons,
        scenarioProgress: state.scenarioProgress,
        activities: state.activities,
        telemetry: state.telemetry,
        specialRun: options.specialRun,
        scenarioMode: options.scenarioMode,
        initialization: options.initialization,
      });
    } catch (error) {
      this.options.logger?.warn(
        { runId: state.runId, errorName: error instanceof Error ? error.name : 'UnknownError' },
        'completed Run metadata was not preloaded into Run Store',
      );
    }
  }

  private async forceInfrastructureBlockedReport(
    workspace: RunWorkspace,
    context: RunContext,
  ): Promise<void> {
    if (context.blockingReasons.length === 0) return;
    const report = await workspace.read('report.md');
    const resultLine =
      /^result:\s*(?:passed|failed|blocked|['"](?:passed|failed|blocked)['"])\s*$/m;
    if (!resultLine.test(report)) {
      throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', '最终报告缺少可更新的 result 字段');
    }
    const blocked = report.replace(resultLine, 'result: blocked');
    const appendix = `\n\n## Harness 自动阻塞原因\n\n${context.blockingReasons
      .map((reason) => `- ${reason}`)
      .join('\n')}\n`;
    await workspace
      .writer('main-b')
      .writeReport(
        blocked.includes('## Harness 自动阻塞原因') ? blocked : `${blocked.trimEnd()}${appendix}`,
      );
  }

  private markExecutionFailure(state: RunState, error: unknown): void {
    if (state.status === 'completed' || state.status === 'interrupted') return;
    if (state.stopRequestedAt && !state.completionCommitted) return;
    const failedAtPhase = state.phase;
    state.status = 'failed';
    this.setPhase(state, 'failed', 'Run 执行失败，未形成可信最终结论', 'warning');
    state.finishedAt = this.now().toISOString();
    state.errorMessage = safeMessage(error);
    state.blockingReasons = [state.errorMessage];
    this.options.logger?.error(
      {
        runId: state.runId,
        phase: failedAtPhase,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorCode:
          error instanceof Error &&
          'code' in error &&
          typeof error.code === 'string' &&
          /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
            ? error.code
            : undefined,
      },
      'run failed',
    );
  }

  private setPhase(
    state: RunState,
    phase: RunPhase,
    message: string,
    kind: 'phase' | 'info' | 'warning' = 'phase',
    code?: RunActivity['code'],
  ): void {
    const at = this.now().toISOString();
    if (state.telemetry && state.phase !== phase) {
      const previous = state.telemetry.stages.at(-1);
      if (previous && previous.finishedAt === null) previous.finishedAt = at;
      if (!['completed', 'failed', 'interrupted'].includes(phase))
        state.telemetry.stages.push({ phase, startedAt: at, finishedAt: null });
    }
    state.phase = phase;
    state.updatedAt = at;
    state.activities = [
      ...(state.activities ?? []),
      { at, message, kind, ...(code ? { code } : {}) },
    ].slice(-20);
    this.checkpoint(state);
  }

  private checkpoint(state: RunState): void {
    try {
      this.options.recoveryStore?.checkpoint?.(toSummary(state));
    } catch {
      this.options.logger?.warn({ runId: state.runId }, 'Run recovery checkpoint unavailable');
    }
  }

  private async readStateDetail(state: RunState): Promise<RunDetail> {
    const placement = state.status === 'completed' ? 'completed' : 'running';
    let artifacts: Record<string, string> = {};
    try {
      artifacts = await this.workspaceStore.open(state.runId, placement).list();
    } catch {
      // The summary remains useful if a just-failed process is cleaning its workspace.
    }
    state.artifactNames = Object.keys(artifacts);
    return { ...toSummary(state), artifacts };
  }

  private async readFilesystemRun(
    runId: string,
    placement: 'running' | 'completed',
  ): Promise<RunState | undefined> {
    const workspace = this.workspaceStore.open(runId, placement);
    const artifacts = await workspace.list();
    const report = artifacts['report.md'];
    if (!report) {
      return {
        runId,
        status: placement === 'completed' ? 'failed' : 'interrupted',
        phase: placement === 'completed' ? 'failed' : 'interrupted',
        result: null,
        trigger: 'manual',
        request: '',
        baseCommit: null,
        targetCommit: null,
        includedCommits: [],
        startedAt: this.now().toISOString(),
        finishedAt: this.now().toISOString(),
        errorMessage:
          placement === 'completed' ? 'completed 目录缺少 report.md' : '遗留 running Run 未恢复',
        artifactNames: Object.keys(artifacts),
        completedDirectory: placement === 'completed' ? workspace.completedDirectory : null,
        runningDirectory: placement === 'running' ? workspace.runningDirectory : null,
        evidence: [],
      };
    }
    try {
      const parsed = parseReportMarkdown(report, `${placement}/${runId}/report.md`, runId);
      return {
        runId,
        status: 'completed',
        phase: 'completed',
        result: parsed.result,
        trigger: parsed.trigger,
        request: '',
        baseCommit: parsed.baseCommit,
        targetCommit: parsed.targetCommit,
        includedCommits: parsed.includedCommits,
        startedAt: parsed.startedAt,
        finishedAt: parsed.finishedAt,
        errorMessage: null,
        artifactNames: Object.keys(artifacts),
        completedDirectory: workspace.completedDirectory,
        runningDirectory: null,
        evidence: [],
      };
    } catch {
      return {
        runId,
        status: placement === 'completed' ? 'failed' : 'interrupted',
        phase: placement === 'completed' ? 'failed' : 'interrupted',
        result: null,
        trigger: 'manual',
        request: '',
        baseCommit: null,
        targetCommit: null,
        includedCommits: [],
        startedAt: this.now().toISOString(),
        finishedAt: this.now().toISOString(),
        errorMessage: 'Run report frontmatter 无法解析',
        artifactNames: Object.keys(artifacts),
        completedDirectory: placement === 'completed' ? workspace.completedDirectory : null,
        runningDirectory: placement === 'running' ? workspace.runningDirectory : null,
        evidence: [],
      };
    }
  }
}

type ScenarioPatchDecision = 'none' | 'applied' | 'review';

async function readOptionalScenarioPatch(workspace: RunWorkspace): Promise<string | undefined> {
  if (!(await workspace.exists('scenario-changes.patch'))) return undefined;
  return workspace.read('scenario-changes.patch');
}

interface ScenarioReviewClosure {
  testDataMessage: string;
  evidenceDeleted: number;
  evidenceDeleteFailures: number;
}

function buildScenarioReviewReport(
  state: RunState,
  context: RunContext,
  finishedAt: string,
  closure: ScenarioReviewClosure,
  summary: string,
): string {
  const changes = context.scenarioChanges
    ? `变更文件：${context.scenarioChanges.changedPaths.join(', ')}`
    : '变更文件无法安全解析';
  const reasons = context.blockingReasons.map((reason) => `- ${reason}`).join('\n');
  return `---
run_id: ${state.runId}
trigger: ${state.trigger}
base_commit: ${context.baseCommit ?? 'null'}
target_commit: ${context.targetCommit}
included_commits:
${context.includedCommits.length > 0 ? context.includedCommits.map((commit) => `  - ${commit}`).join('\n') : ' []'}
result: blocked
started_at: ${state.startedAt}
finished_at: ${finishedAt}
scenario_results: []
confirmed_bugs: []
---

# 场景变更待审核

本次 Run 只产生了待人工审核的场景资产变更，没有等待 PR 合并，也没有把说明写入正式报告目录。

${changes}

${summary}

## Harness 收尾

- 测试数据：${closure.testDataMessage}
- 执行 evidence：已删除 ${closure.evidenceDeleted} 个已保存证据对象；删除失败 ${closure.evidenceDeleteFailures} 个。
- 特殊归档仅保留 scenario-changes.patch 和 report.md。

## 阻塞原因

${reasons || '- 场景变更需要人工审核'}
`;
}

function assertRunInput(input: RunInput): void {
  if (!input || typeof input.request !== 'string' || input.request.trim() === '') {
    throw new RunOrchestratorError('RUN_REQUEST_INVALID', 'Run 请求内容不能为空');
  }
  if (!['git', 'schedule', 'manual', 'api'].includes(input.trigger)) {
    throw new RunOrchestratorError('RUN_REQUEST_INVALID', '测试请求来源无效');
  }
  if (input.runId !== undefined && !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(input.runId)) {
    throw new RunOrchestratorError('RUN_REQUEST_INVALID', '内部 Run ID 格式无效');
  }
  if (input.targetCommit !== undefined && input.targetCommit.trim() === '') {
    throw new RunOrchestratorError('RUN_REQUEST_INVALID', 'targetCommit 不能为空');
  }
  if (input.initialization !== undefined && typeof input.initialization !== 'boolean') {
    throw new RunOrchestratorError('RUN_REQUEST_INVALID', 'initialization 必须是布尔值');
  }
}

function createRunnerEnvironmentTool(
  repository: RepositoryConfig,
  secretStore: SecretStore | undefined,
): ToolDefinition {
  return {
    name: 'get_test_environment',
    label: '读取测试环境',
    description:
      '读取当前配置的非生产测试环境地址、说明和本次测试账号。只允许 Runner 使用；不要把密码写入日志、Markdown 或命令输出。',
    parameters: Type.Object({}),
    execute: async () => {
      try {
        const username = secretStore?.get('testUsername');
        const password = secretStore?.get('testPassword');
        return createTextResult(
          JSON.stringify({
            baseUrl: repository.baseUrl,
            environmentDescription: repository.environmentDescription,
            username: username ?? null,
            password: password ?? null,
          }),
        );
      } catch {
        return createTextResult('测试环境 Secret 当前不可读取', { error: true });
      }
    },
  };
}

function assertSafeReportContent(
  content: string,
  workspace: RunWorkspace,
  secretStore: SecretStore | undefined,
): void {
  const localPaths = [
    workspace.runningDirectory,
    workspace.completedDirectory,
    workspace.evidenceDirectory,
  ].flatMap((path) => [path, path.replaceAll('\\', '/')]);
  if (
    localPaths.some((path) => content.includes(path)) ||
    /file:\/\/[^\s)]+/i.test(content) ||
    /https?:\/\/[^\s)]+[?&](?:x-amz-|signature|expires|token|access_token)=/i.test(content)
  ) {
    throw new RunOrchestratorError(
      'RUN_ARTIFACT_INVALID',
      '最终报告包含本地证据路径或短期签名地址',
    );
  }

  const secretKeys = [
    'providerApiKey',
    'gitToken',
    'testUsername',
    'testPassword',
    'testDataCleanupToken',
    'ossAccessKeyId',
    'ossAccessKeySecret',
  ] as const;
  for (const key of secretKeys) {
    let value: string | undefined;
    try {
      value = secretStore?.get(key);
    } catch {
      value = undefined;
    }
    if (value && content.includes(value)) {
      throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', '最终报告包含受保护的 Secret');
    }
  }
}

function isValidTestEnvironmentUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isTestAssetPath(path: string): boolean {
  return TEST_ASSET_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function toTargetChangeDescriptor(change: GitChangedFile): TargetChangeDescriptor {
  const paths = [change.oldPath, change.newPath].filter((path): path is string => path !== null);
  const restricted = paths.some((path) => SENSITIVE_PATH.test(path));
  const regular = [
    { path: change.oldPath, type: change.oldType, mode: change.oldMode },
    { path: change.newPath, type: change.newType, mode: change.newMode },
  ].every(
    ({ path, type, mode }) =>
      path === null || (type === 'blob' && (mode === '100644' || mode === '100755')),
  );
  return {
    ...change,
    oldPath: restricted ? null : change.oldPath,
    newPath: restricted ? null : change.newPath,
    readable: !restricted && regular,
    ...(restricted
      ? { unreadableReason: '变化路径受限，不能读取其内容' }
      : !regular
        ? { unreadableReason: '变化包含符号链接、子模块或非普通文件' }
        : {}),
  };
}

function assertReadableTargetPath(path: string): void {
  if (
    path.trim() === '' ||
    path.includes('\\') ||
    path.startsWith('/') ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
    SENSITIVE_PATH.test(path)
  ) {
    throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', '目标文件路径无效或包含敏感内容');
  }
}

async function assertArtifact(
  workspace: RunWorkspace,
  name: 'plan.md' | 'execution.md' | 'review.md' | 'report.md',
): Promise<void> {
  if (!(await workspace.exists(name))) {
    throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', `角色没有写入必需工件：${name}`);
  }
}

async function readAllowedArtifact(
  workspace: RunWorkspace,
  name: string,
  allowed: readonly RunArtifactName[],
): Promise<string> {
  if (!allowed.includes(name as RunArtifactName)) {
    throw new RunOrchestratorError('RUN_ARTIFACT_INVALID', `当前角色不能读取工件：${name}`);
  }
  return workspace.read(name as RunArtifactName);
}

function aggregateResult(results: RunResult[], hasConfirmedBug: boolean): RunResult {
  if (results.includes('blocked')) return 'blocked';
  if (results.includes('failed') || hasConfirmedBug) return 'failed';
  return 'passed';
}

function hasIssueCoverageGap(content: string, bugKey: string): boolean {
  const body = content
    .split(/^---\s*$/m)
    .slice(2)
    .join('\n---\n');
  return body.includes('## Issue 查询覆盖缺口') && body.includes(bugKey);
}

function sameStringArray(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function toSummary(state: RunSnapshot): RunSummary {
  const summary: RunSummary = {
    runId: state.runId,
    status: state.status,
    phase: state.phase,
    result: state.result,
    trigger: state.trigger,
    request: state.request,
    baseCommit: state.baseCommit,
    targetCommit: state.targetCommit,
    includedCommits: [...state.includedCommits],
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    errorMessage: state.errorMessage,
    artifactNames: [...state.artifactNames],
  };
  if (state.telemetry) summary.telemetry = structuredClone(state.telemetry);
  if (state.evidence && state.evidence.length > 0) {
    summary.evidence = state.evidence.map((reference) => ({ ...reference }));
  }
  if (state.scenarioMode !== undefined) summary.scenarioMode = state.scenarioMode;
  if (state.initialization !== undefined) summary.initialization = state.initialization;
  if (state.scenarioPrUrl !== undefined) summary.scenarioPrUrl = state.scenarioPrUrl;
  if (state.currentScenario !== undefined) summary.currentScenario = state.currentScenario;
  if (state.scenarioProgress !== undefined) {
    summary.scenarioProgress = { ...state.scenarioProgress };
  }
  if (state.activities !== undefined)
    summary.activities = state.activities.map((activity) => ({ ...activity }));
  if (state.blockingReasons !== undefined) summary.blockingReasons = [...state.blockingReasons];
  if (state.updatedAt !== undefined) summary.updatedAt = state.updatedAt;
  if (state.stopRequestedAt !== undefined) summary.stopRequestedAt = state.stopRequestedAt;
  if (state.stopReason !== undefined) summary.stopReason = state.stopReason;
  return summary;
}

function normalizeFinalReportFrontmatter(content: string): string {
  if (content.startsWith('---\n') || content.startsWith('---\r\n')) return content;
  const candidates = [
    ...content.matchAll(/(?:^|\r?\n)(---\r?\n[\s\S]*?\r?\n---)(?=\r?\n|$)/g),
  ].filter((match) => /^run_id:\s*\S+/m.test(match[1] ?? ''));
  if (candidates.length !== 1) return content;
  const candidate = candidates[0];
  const frontmatter = candidate?.[1];
  if (!candidate || !frontmatter || candidate.index === undefined) return content;
  const prefixLength = candidate[0].length - frontmatter.length;
  const start = candidate.index + prefixLength;
  const body = `${content.slice(0, start)}${content.slice(start + frontmatter.length)}`;
  const lineEnding = frontmatter.includes('\r\n') ? '\r\n' : '\n';
  return `${frontmatter}${body.startsWith('\n') || body.startsWith('\r\n') ? '' : lineEnding}${body}`;
}

function safeMessage(error: unknown): string {
  if (error instanceof ProviderError && error.code === 'THINKING_UNSUPPORTED')
    return '当前角色模型不支持所需思考等级；初始化要求最高可用思考等级，请检查 Main/Runner/Reviewer 模型能力后重试';
  if (error instanceof AgentSessionTerminationError) {
    return new AgentSessionTerminationError(error.reason).message;
  }
  if (error instanceof GitCommandError) {
    // Command arguments, stderr and even a custom message can contain credentials.
    const operation = error.command[0];
    const safeOperation = [
      'clone',
      'fetch',
      'checkout',
      'rev-parse',
      'log',
      'merge',
      'ls-remote',
    ].includes(operation ?? '')
      ? ` ${operation}`
      : '';
    return `Git${safeOperation} 操作失败；请检查仓库连接、访问权限和工作树状态。原始错误未公开。`;
  }
  if (error instanceof MarkdownValidationError) return error.safeDiagnostic;
  if (
    error instanceof RunOrchestratorError ||
    error instanceof RunWorkspaceError ||
    error instanceof ScenarioPatchError ||
    error instanceof RoleInstructionError ||
    error instanceof ExecutionPlanError
  )
    return error.message;
  return 'Run 执行失败，未生成可信最终结论';
}

const SESSION_IDENTITIES: Record<AgentSessionKind, string> = {
  'main-planning': '你是 Catchnet 的 Main · 规划。你负责理解变化、维护或选择长期场景并形成计划。',
  'runner-execution': '你是 Catchnet 的 Runner。你负责在固定 target 上执行计划并收集证据。',
  'reviewer-audit': '你是 Catchnet 的 Reviewer。你负责在独立上下文中审核本次执行和证据。',
  'main-finalization': '你是 Catchnet 的 Main · 最终汇总。你负责根据落盘工件和审核形成最终报告。',
};

function buildSystemPrompt(
  kind: AgentSessionKind,
  roleInstructions: string,
  outputContract: string,
): string {
  return `${SESSION_IDENTITIES[kind]}

## Built-in Role Instructions

${roleInstructions}

## 本 Session 输出契约

${outputContract}`;
}

function mainAUserMessage(context: RunContext): string {
  const task = context.initialization
    ? '完成陌生项目初始化的 Preflight 与静态勘察，列出主要用户、入口、核心能力、证据依据、低风险运行时侦察计划和覆盖缺口。'
    : '理解累计变化、需求、代码和历史结果，选择已有场景或维护必要的长期场景。';
  return `当前任务：${task}

动态 Run 上下文：
${JSON.stringify(mainPlanningContext(context), null, 2)}`;
}

function mainAOutputContract(context: RunContext): string {
  const patchInstruction = context.initialization
    ? '本阶段只写 plan.md，不写 scenario-changes.patch；运行时侦察后由新的 Main · 规划 Session 生成候选 patch。'
    : '如需维护长期场景，只能通过 write_scenario_patch 写场景目录内的标准 git unified patch。';
  return `必须先调用 get_run_context、list_target_files，并按需调用 list_target_changes、read_target_diff、read_target_file_version、read_target_file/search_target_files；变化证据不完整时必须记录未读范围，不能声称已审阅全部变化。需要历史判断时只通过 query_run_history 查询有限、脱敏的 Run 摘要。必须在结束前通过 write_plan 写入完整 plan.md；historyIssuesAvailable=false 时在覆盖缺口中说明。正式验证计划必须包含唯一的 ## execution_scenarios 区域：无序列表逐行列稳定 ID，正文其他区域的 ID 不构成选择；空清单须给出具体理由，由 Reviewer 独立判断是否成立，不要求特定措辞。write_plan 的 requiresBrowser 必须根据实际执行范围显式决定，未覆盖/排除的浏览器能力不算执行需求。${context.initialization ? '静态初始化计划可暂不声明正式执行清单，候选 Main 必须补齐。' : ''}
${patchInstruction}
有场景变更时，在 plan.md 的 ## scenario_review_summary 下写必要的候选范围、依据和覆盖缺口摘要；不含代码块、原始 diff、Secret 或临时证据地址，供人工审核特殊报告保留。
如果确有依据判断无需测试，明确说明理由；否则保留场景缺失、影响不明或证据不足的覆盖缺口。`;
}

function initializationCandidateUserMessage(context: RunContext): string {
  return `当前任务：在新的 Main · 规划 Session 中，综合静态理解和低风险运行时侦察，尽可能全面地整理项目所需的候选场景并更新验证计划，不追求绝对穷尽；需要历史判断时只通过 query_run_history 查询有限、脱敏的 Run 摘要。

动态 Run 上下文：
${JSON.stringify(mainPlanningContext(context), null, 2)}`;
}

function initializationCandidateOutputContract(): string {
  return `先读取 plan.md 和 execution.md，再核对固定 target 的必要事实和变更证据。临时能力图只能写在本次 plan.md 正文中；保留静态依据和必要侦察事实，把业务结果相近的步骤合并，覆盖主要用户、入口、核心成功路径、权限/校验/持久化风险和明确外部依赖。每个 approved 场景必须有可追溯依据，不确定期望保持 draft。
结束前必须通过 write_plan 成功更新同一个 plan.md，并根据更新后的实际执行范围重新声明 requiresBrowser；不要把范围缺口当成执行需求。补齐唯一 ## execution_scenarios 区域、候选/复用理由、期望依据、执行安排和覆盖缺口。无 patch 时也必须列出复用的 approved 场景或有依据的空清单；没有可信候选时记录 blocked/draft 原因，不伪造 patch。有 patch 时将必要候选范围、依据和覆盖缺口写在 ## scenario_review_summary 下，不含代码块、原始 diff、Secret 或临时证据地址；人工审核特殊报告只保留此安全摘要。
候选资产只能通过 write_scenario_patch 写标准 git unified patch，且只能新增、修改或目录内 rename docs/scenario-testing/scenarios/** 的 Markdown。`;
}

function runnerUserMessage(
  context: RunContext,
  purpose: 'standard' | 'initialization-reconnaissance' | 'initialization-validation',
): string {
  const task =
    purpose === 'initialization-reconnaissance'
      ? '执行陌生项目初始化的低风险运行时侦察；检查已知入口、主要导航、登录和关键状态，不创建不可逆数据。'
      : purpose === 'initialization-validation'
        ? '按候选场景顺序验证成功路径和必要拒绝路径，使用 run-id 标记并清理临时数据。'
        : '只执行 plan.md 选择的日常场景。';
  const progressInstruction =
    purpose === 'initialization-reconnaissance'
      ? '本阶段是初始化侦察，没有正式候选场景；只通过阶段活动展示进度，不调用场景进度工具伪造场景。'
      : '正式场景执行前必须调用 begin_scenario_execution 按实际顺序声明稳定场景 ID；每个场景依次调用 start_scenario 和 finish_scenario，零场景也必须显式声明空列表。';
  return `当前任务：${task}

browserRequired 是 Main 的执行意图，不是能力可用或已执行的证明。若与计划所需操作矛盾，记录缺口，不绕过受控工具和权限。
场景进度要求：${progressInstruction}

动态 Run 上下文：
${JSON.stringify(runnerContext(context), null, 2)}`;
}

function runnerOutputContract(): string {
  return `先读取 plan.md，再按计划使用受控 target、工作场景、命令、HTTP、环境、测试数据和 evidence 工具。正式场景必须通过场景进度工具按计划顺序声明、开始和完成；初始化侦察不得伪造正式场景进度。UI 场景只能使用受控的 headless、isolated Playwright MCP，优先使用 accessibility snapshot/ref；截图使用相对文件名并通过 list_evidence_files 确认存在。
测试账号只用于当前操作，绝不能写入日志、命令输出、Markdown 或证据。使用 get_test_data_prefix 标记临时数据，创建后立即登记；最终 Main 结束后由 Harness 统一清理，当前不声明收尾结果。场景本身要求删除时仍实际执行并验证业务行为。不能自填原始 evidence 正文、状态码、摘要或 hash。命令工具返回的 evidenceId 对应 Harness 捕获的脱敏原始结果，按需引用，不自行重造证据。每个场景记录实际观察、命令退出码、证据及偏差。结束前仅通过 write_execution 写完整运行记录，不写报告草稿；验证条件不可用时如实记录。`;
}

function reviewerUserMessage(context: RunContext): string {
  return `当前任务：先读计划及存在的 patch，再列出并核对相关原始证据，形成初步判断后才打开 execution.md，避免被 Runner 的结论带偏。browserRequired 是 Main 声明的执行意图，须结合计划和真实执行核对，不能当作能力或结果证明。完成独立审核，完整交付逐场景结果、已确认产品问题、依据和稳定证据引用、覆盖缺口及无法确认的事项；测试数据收尾由 Harness 在最终 Main 后处理。

动态 Run 上下文：
${JSON.stringify(reviewerContext(context), null, 2)}`;
}

function reviewerOutputContract(): string {
  return `先读取 plan.md 和唯一 ## execution_scenarios 清单、存在的 scenario-changes.patch 及 Harness 阻塞事实；核对相关原始命令/API/截图证据，再对照 execution.md 的操作与观察。需要核对命令时通过 list_evidence_files 和 read_command_evidence 只读查看本 Run 捕获结果；截图使用 read_evidence_image，不能执行命令、读取账号或任意路径。截断或执行错误不等于产品通过。
写入完整 review.md，按计划逐场景交付独立判断、依据及稳定证据引用、已确认 Bug 的预期/实际差异和复现条件、未完成项及原因不确定性，供最终 Main 直接整理，不只写同意 Runner。必要证据、视觉能力不足、场景缺失或影响不明时维持 blocked；仅当 execution_scenarios 为空时审核零执行场景的计划依据。测试后临时数据清理由 Harness 在最终 Main 后处理，不属于本次审核或测试阻塞；场景本身验证删除行为时仍按实际行为判断。`;
}

function finalizationPromptContext(context: RunContext): Record<string, unknown> {
  return {
    ...preparationContext(context),
    runId: context.runId,
    request: context.request,
    trigger: context.trigger,
    baseCommit: context.baseCommit,
    targetCommit: context.targetCommit,
    includedCommits: context.includedCommits,
    startedAt: context.startedAt,
    finishedAt: context.reportFinishedAt,
    scenarioMode: context.scenarioMode,
    initialization: context.initialization,
    scenarioChanges: context.scenarioChanges ?? null,
    evidence: context.evidence.map(
      ({ filename, url, contentType, sizeBytes, sha256, screenshotInspection }) => ({
        filename,
        url,
        contentType,
        sizeBytes,
        sha256,
        screenshotInspection,
      }),
    ),
    blockingReasons: context.blockingReasons,
  };
}

function mainBUserMessage(context: RunContext): string {
  const task = context.initialization
    ? '汇总初始化 Run；可在 Reviewer 意见支持下用受限 writer 修订尚未发布的候选场景 patch，但修订后未重新执行必须保持 blocked。'
    : '汇总日常测试 Run，不修改场景 patch。保留 Reviewer 的疑问和限制，不把“原因未确认”写成“审核已确认”。';
  return `当前任务：${task}

动态 Run 上下文：
${JSON.stringify(finalizationPromptContext(context), null, 2)}`;
}

function mainBOutputContract(): string {
  return `必须先读取 plan.md、review.md；初始化且存在 scenario-changes.patch 时也读取它。scenario_results 必须按 plan.md 的 ## execution_scenarios 清单完整且有序对应；不得用正文其他 ID 补齐。根据计划与审核结论，必须为每个本次 confirmed Bug 按 title、keywords 或 bug_key 调用 query_issue_candidates；严格区分 ok、empty、unavailable，unavailable 最多原样重试一次。查询 unavailable、重试或预算耗尽时必须在正文写“## Issue 查询覆盖缺口”并列出对应 Bug key，不得伪装成 empty。最终 report.md frontmatter 只能包含 run_id、trigger、base_commit、target_commit、included_commits、result、started_at、finished_at、scenario_results、confirmed_bugs；started_at 和 finished_at 必须逐字使用动态 Run 上下文提供的值，其他字段值也必须与固定 Run 一致。result 优先级为 blocked > failed > passed；blockingReasons 非空时必须 blocked。
scenario_results 必须是 YAML 数组，每项只能有 id 和 result。confirmed_bugs 每项只能有 key、title、scenario_ids、issue_action，以及 link 时必需的 issue_url；failed 至少有一个 confirmed bug，issue_action 只能 create 或 link。仅当 execution_scenarios 为空时，零执行场景 passed 才需要计划的具体理由和 Reviewer 独立认可，最终报告忠实保留依据；没有新增或修改场景不等于没有执行场景，清单非空时不写零场景通过说明。
证据只写在正文并引用稳定 URL。不得复述任何测试账号字段、Secret、隐藏推理、短期签名 URL 或绝对路径。结束前通过 write_report 写完整 report.md。`;
}

function preparationContext(context: RunContext) {
  return {
    testPreparation: context.testPreparation ?? null,
    preparationResults: context.preparationResults ?? [],
  };
}

function mainPlanningContext(context: RunContext) {
  return {
    ...preparationContext(context),
    capabilities: context.capabilities ?? null,
    runId: context.runId,
    request: context.request,
    trigger: context.trigger,
    baseCommit: context.baseCommit,
    targetCommit: context.targetCommit,
    includedCommits: context.includedCommits,
    scenarioMode: context.scenarioMode,
    initialization: context.initialization,
    historyIssuesAvailable: context.historyIssuesAvailable,
    historyIssues: context.historyIssues,
    blockingReasons: context.blockingReasons,
    scenarioChanges: context.scenarioChanges ?? null,
  };
}

function runnerContext(context: RunContext) {
  return {
    ...preparationContext(context),
    capabilities: context.capabilities ?? null,
    runId: context.runId,
    request: context.request,
    trigger: context.trigger,
    baseCommit: context.baseCommit,
    targetCommit: context.targetCommit,
    includedCommits: context.includedCommits,
    runDirectory: context.runDirectory,
    browserRequired: context.browserRequired,
    scenarioMode: context.scenarioMode,
    initialization: context.initialization,
    blockingReasons: context.blockingReasons,
  };
}

function reviewerContext(context: RunContext) {
  return {
    ...preparationContext(context),
    capabilities: context.capabilities ?? null,
    runId: context.runId,
    trigger: context.trigger,
    targetCommit: context.targetCommit,
    scenarioMode: context.scenarioMode,
    initialization: context.initialization,
    scenarioChanges: context.scenarioChanges ?? null,
    selectedScenarioSnapshot: context.selectedScenarioSnapshot ?? null,
    evidence: context.evidence,
    browserRequired: context.browserRequired,
    blockingReasons: context.blockingReasons,
  };
}
