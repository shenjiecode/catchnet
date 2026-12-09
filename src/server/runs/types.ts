import type {
  AgentConfig,
  EvidenceReference,
  RepositoryIssue,
  RunPhase,
  RunSummary,
  RunTrigger,
  ScenarioMode,
} from '../../shared/types.js';
import type { InlineExtension, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ScenarioPatchValidation } from '../repository/scenario-patch.js';
import type { SelectedScenarioSnapshot } from './selected-scenarios.js';
import type { RunCapabilities } from './capabilities.js';

export type AgentRole = 'main-a' | 'runner' | 'reviewer' | 'main-b';

/** Assistant roles are NOT Run roles; normal Run enumeration remains unchanged. */
export type SessionRole = AgentRole | 'assistant-global' | 'assistant-project';
export type AssistantSessionKind = 'assistant-global' | 'assistant-project';

export type AgentSessionKind =
  'main-planning' | 'runner-execution' | 'reviewer-audit' | 'main-finalization';

export interface RoleInstructionVersion {
  id: string;
  formatVersion: string;
  applicationVersion: string;
  sha256: string;
}

export const RUN_ARTIFACT_NAMES = ['plan.md', 'execution.md', 'review.md', 'report.md'] as const;

export const SCENARIO_PATCH_ARTIFACT_NAME = 'scenario-changes.patch' as const;

export type RunArtifactName =
  (typeof RUN_ARTIFACT_NAMES)[number] | typeof SCENARIO_PATCH_ARTIFACT_NAME;

export interface RunInput {
  request: string;
  trigger: RunTrigger;
  /** Internal deterministic ID reserved by the FIFO coordinator. Never accepted from the API. */
  runId?: string;
  targetCommit?: string;
  initialization?: boolean;
}

export interface RunContext {
  testPreparation?: import('../../shared/project-preparation.js').RunTestPreparation;
  preparationResults?: Array<{ kind: 'data' | 'account'; label: string; exitCode: number | null }>;
  capabilities?: RunCapabilities;
  runtimeBaseUrl: string | null;
  runId: string;
  request: string;
  trigger: RunTrigger;
  baseCommit: string | null;
  targetCommit: string;
  includedCommits: string[];
  startedAt: string;
  reportFinishedAt: string | null;
  repositoryDirectory: string;
  runDirectory: string;
  historyIssues: RepositoryIssue[];
  historyIssuesAvailable: boolean;
  evidence: EvidenceReference[];
  blockingReasons: string[];
  browserRequired: boolean;
  scenarioMode: ScenarioMode;
  initialization: boolean;
  scenarioChanges?: ScenarioPatchValidation;
  selectedScenarioSnapshot?: SelectedScenarioSnapshot;
}

export interface AgentSessionInput {
  signal?: AbortSignal;
  thinkingPolicy?: 'highest';
  onThinkingResolved?: (level: import('../../shared/types.js').ThinkingLevel) => void;
  /** Safe tool metadata only; never arguments, model text or hidden reasoning. */
  onToolActivity?: (event: { name: string; label: string; failed: boolean }) => void;
  role: SessionRole;
  sessionKind: AgentSessionKind | AssistantSessionKind;
  config: AgentConfig;
  cwd: string;
  toolNames: string[];
  customTools: ToolDefinition[];
  systemPrompt: string;
  userMessage: string;
  roleInstructionVersions: RoleInstructionVersion[];
  extensionFactories?: InlineExtension[];
}

export interface AgentSession {
  readonly sessionId?: string;
  prompt(message: string): Promise<void>;
  dispose(): void | Promise<void>;
  usage?(): AgentSessionUsage | undefined;
}

export type AgentSessionUsage = import('../../shared/types.js').ModelUsage;

export interface AgentSessionFactory {
  create(input: AgentSessionInput): Promise<AgentSession>;
}

export interface RunSnapshot extends RunSummary {
  completedDirectory: string | null;
  runningDirectory: string | null;
}

export interface RunDetailSnapshot extends RunSnapshot {
  artifacts: Record<string, string>;
}

export interface RunState extends RunSnapshot {
  completion?: Promise<void>;
  stopController?: AbortController;
  completionCommitted?: boolean;
}

export type RunProgressListener = (run: RunSnapshot) => void;

export type RunPhaseValue = RunPhase;
