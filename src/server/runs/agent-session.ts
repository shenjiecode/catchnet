import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentToolResult,
  type InlineExtension,
  type SessionShutdownEvent,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { assertSourceReferences, type SourceReference } from './source-reads.js';

import type { AgentConfig } from '../../shared/types.js';
import {
  createTargetChangeEvidenceTools,
  createSourceListTools,
  createSourceTextTool,
  type SourceToolOptions,
  type TargetSearchResult,
  type TargetTextReadResult,
  type TargetChangeEvidenceOptions,
} from './change-evidence.js';
import { selectHighestThinking, selectStageThinking, type ProviderAdapter } from './provider.js';
import type {
  AgentRole,
  AgentSession,
  AgentSessionFactory,
  AgentSessionInput,
  AgentSessionKind,
  AgentSessionUsage,
  RoleInstructionVersion,
} from './types.js';

export interface PiAgentSessionFactoryOptions {
  provider: ProviderAdapter;
}

export class AgentSessionTerminationError extends Error {
  constructor(readonly reason: 'error' | 'aborted' | 'length') {
    super(`Agent Session 未正常完成（${reason}）；原始模型错误未公开。`);
    this.name = 'AgentSessionTerminationError';
  }
}

export function createPiAgentSessionFactory(
  options: PiAgentSessionFactoryOptions,
): AgentSessionFactory {
  return new PiAgentSessionFactory(options.provider);
}

class PiAgentSessionFactory implements AgentSessionFactory {
  constructor(private readonly provider: ProviderAdapter) {}

  async create(input: AgentSessionInput): Promise<AgentSession> {
    input.signal?.throwIfAborted();
    const model = await this.provider.resolveModel(input.role, input.config);
    const thinking =
      input.thinkingPolicy === 'highest'
        ? selectHighestThinking(model)
        : selectStageThinking(model, input.role, input.config.thinking);
    input.onThinkingResolved?.(thinking);
    input.signal?.throwIfAborted();
    const runtime = await this.provider.getRuntime(input.role, input.config);
    input.signal?.throwIfAborted();
    const settings = SettingsManager.inMemory({
      defaultProvider: model.provider,
      defaultModel: model.id,
      defaultThinkingLevel: thinking,
      defaultTools: [],
      extensions: [],
      skills: [],
      prompts: [],
      themes: [],
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: input.cwd,
      // All resources are explicitly disabled. This prevents a target repository's .pi
      // directory or the host user's Pi directory from changing the Run's tool boundary.
      agentDir: input.cwd,
      settingsManager: settings,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [
        ...(input.extensionFactories ?? []),
        (api) => {
          api.on('tool_call', () =>
            input.signal?.aborted
              ? { block: true, reason: '管理员已停止测试，拒绝新操作' }
              : undefined,
          );
        },
      ],
      systemPrompt: input.systemPrompt,
      appendSystemPrompt: [],
    });
    await resourceLoader.reload();
    input.signal?.throwIfAborted();
    const { session } = await createAgentSession({
      cwd: input.cwd,
      model,
      thinkingLevel: thinking,
      modelRuntime: runtime,
      sessionManager: SessionManager.inMemory(input.cwd),
      settingsManager: settings,
      resourceLoader,
      noTools: 'builtin',
      customTools: input.customTools.map((tool) => ({
        ...tool,
        execute: async (id, parameters, signal, update, context) => {
          input.signal?.throwIfAborted();
          const announce = (failed: boolean) => {
            try {
              if (!input.signal?.aborted)
                input.onToolActivity?.({ name: tool.name, label: tool.label, failed });
            } catch {
              /* Progress observers cannot change a tool outcome. */
            }
          };
          announce(false);
          try {
            return await tool.execute(
              id,
              parameters,
              input.signal ? AbortSignal.any([input.signal, ...(signal ? [signal] : [])]) : signal,
              update,
              context,
            );
          } catch (error) {
            announce(true);
            throw error;
          }
        },
      })),
    });
    // The SDK creates the extension registry but does not bind it automatically.
    // Binding emits session_start, which initializes session-scoped extensions
    // such as the Playwright MCP adapter before the first prompt is handled.
    const managed = new ManagedAgentSession(session, model.provider, model.id, input.signal);
    try {
      input.signal?.throwIfAborted();
      await session.bindExtensions({ mode: 'print' });
      input.signal?.throwIfAborted();
      return managed;
    } catch (error) {
      await managed.dispose();
      throw error;
    }
  }
}

class ManagedAgentSession implements AgentSession {
  private disposed = false;
  private disposal: Promise<void> | undefined;
  readonly sessionId: string;

  constructor(
    private readonly session: {
      sessionId: string;
      readonly messages: ReadonlyArray<{
        role: string;
        stopReason?: string;
        usage?: { totalTokens: number };
      }>;
      prompt(message: string): Promise<void>;
      abort(): Promise<void>;
      getSessionStats(): {
        tokens: AgentSessionUsage['tokens'];
        cost: number;
      };
      dispose(): void;
      extensionRunner: {
        emit(event: SessionShutdownEvent): Promise<unknown>;
      };
    },
    private readonly provider: string,
    private readonly model: string,
    private readonly signal?: AbortSignal,
  ) {
    this.sessionId = session.sessionId;
  }

  usage(): AgentSessionUsage | undefined {
    const stats = this.session.getSessionStats();
    if (
      stats.tokens.total <= 0 ||
      Object.values(stats.tokens).some((value) => !Number.isFinite(value) || value < 0)
    )
      return undefined;
    return {
      provider: this.provider,
      model: this.model,
      tokens: { ...stats.tokens },
      sdkEstimatedCostUsd: Number.isFinite(stats.cost) && stats.cost > 0 ? stats.cost : null,
      completeness: this.session.messages.some(
        (message) =>
          message.role === 'assistant' &&
          (!message.usage ||
            message.usage.totalTokens <= 0 ||
            ['error', 'aborted', 'length'].includes(message.stopReason ?? '')),
      )
        ? 'partial'
        : 'complete',
    };
  }

  async prompt(message: string): Promise<void> {
    if (this.disposed) throw new Error('Agent session 已释放');
    this.signal?.throwIfAborted();
    let force: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      // abort reaches the SDK request/tool signal; dispose alone is not cancellation.
      void this.session.abort().catch(() => undefined);
      force = setTimeout(() => {
        void this.dispose().catch(() => undefined);
      }, 30_000);
      force.unref();
    };
    this.signal?.addEventListener('abort', stop, { once: true });
    try {
      await this.session.prompt(message);
      this.signal?.throwIfAborted();
    } finally {
      this.signal?.removeEventListener('abort', stop);
      if (force) clearTimeout(force);
    }
    // Pi may resolve prompt() after a failed response. Inspect its final state
    // after retries; never expose errorMessage or assistant content.
    const last = this.session.messages.at(-1);
    if (
      last?.role === 'assistant' &&
      (last.stopReason === 'error' || last.stopReason === 'aborted' || last.stopReason === 'length')
    ) {
      throw new AgentSessionTerminationError(last.stopReason);
    }
  }

  async dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    this.disposal = (async () => {
      try {
        // AgentSession.dispose() is synchronous and does not await async
        // extension shutdown handlers. MCP owns a child process whose cwd is the
        // Run evidence directory, so wait for session_shutdown before cleanup.
        await this.session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
      } finally {
        this.session.dispose();
      }
    })();
    try {
      await this.disposal;
    } catch (error) {
      this.disposal = undefined;
      throw error;
    }
  }
}

export function createTextResult(
  text: string,
  details: Record<string, unknown> = {},
): AgentToolResult<Record<string, unknown>> {
  return { content: [{ type: 'text', text }], details };
}

export function createArtifactWriterTool(
  name: string,
  label: string,
  description: string,
  write: (content: string) => Promise<void>,
): ToolDefinition {
  const parameters = Type.Object({
    content: Type.String({
      description:
        name === 'write_scenario_patch'
          ? '要原样保存的完整标准 git unified diff（不是 Markdown 围栏），最后一行必须以换行符结束；本次内容替换整个 patch'
          : '要写入的完整 Markdown 文本',
      maxLength: 4 * 1024 * 1024,
    }),
  });
  return {
    name,
    label,
    description,
    parameters,
    execute: async (_toolCallId, params: Static<typeof parameters>) => {
      try {
        await write(params.content);
        return createTextResult(`${name} 已写入`);
      } catch (error) {
        return createTextResult(errorMessage(error), { error: true });
      }
    },
  };
}

export function createPlanWriterTool(
  label: string,
  description: string,
  write: (
    content: string,
    requiresBrowser: boolean,
    sourceReferences: SourceReference[],
  ) => Promise<void>,
): ToolDefinition {
  const parameters = Type.Object({
    content: Type.String({
      description:
        '完整计划 Markdown，包含选择理由和执行安排；本 Session 可重复调用以覆盖更新同一计划，发现错误须修正落盘内容',
      maxLength: 4 * 1024 * 1024,
    }),
    requiresBrowser: Type.Boolean({
      description:
        'Main 判断所选验证操作是否需要浏览器；提及范围排除、历史描述或能力缺口本身不代表需要。确有需求时即使能力缺失仍为 true，声明不证明 MCP 已可用。',
    }),
    sourceReferences: Type.Array(
      Type.Object(
        {
          receiptId: Type.String(),
          coverage: Type.Union([Type.Literal('returned-range'), Type.Literal('full-file')]),
        },
        { additionalProperties: false },
      ),
      {
        maxItems: 2000,
        description:
          '必填：引用当前 Run 允许 Main 阶段的真实回执，例如 [{"receiptId":"工具返回的回执 ID","coverage":"returned-range"}]。full-file 须列出全文各页；无依据时用 [] 并如实说明缺口。',
      },
    ),
  });
  return {
    name: 'write_plan',
    label,
    description,
    parameters,
    execute: async (_id, params: Static<typeof parameters>) => {
      if (typeof params.requiresBrowser !== 'boolean')
        return createTextResult(
          'requiresBrowser 必须显式提供 boolean，由 Main 根据本次执行范围判断',
          { error: true },
        );
      try {
        assertSourceReferences(params.sourceReferences);
        await write(params.content, params.requiresBrowser, params.sourceReferences);
        return createTextResult('write_plan 已写入');
      } catch (error) {
        return createTextResult(errorMessage(error), { error: true });
      }
    },
  };
}

export function createReadArtifactTool(read: (name: string) => Promise<string>): ToolDefinition {
  const parameters = Type.Object({ name: Type.String({ description: '工件文件名' }) });
  return {
    name: 'read_run_artifact',
    label: '读取 Run 工件',
    description:
      '读取当前角色允许的本次 Run 工件；最终汇总只允许 plan.md、review.md 及初始化 patch，不能读取运行记录或其他路径。',
    parameters,
    execute: async (_toolCallId, params: Static<typeof parameters>) => {
      try {
        const content = await read(params.name);
        return createTextResult(content);
      } catch (error) {
        return createTextResult(errorMessage(error), { error: true });
      }
    },
  };
}

export function createTargetContextTools(
  options: SourceToolOptions & {
    readFile: (path: string) => Promise<TargetTextReadResult>;
    listFiles: () => Promise<string[]>;
    search: (query: string) => Promise<TargetSearchResult>;
    context: () => string;
    changeEvidence?: TargetChangeEvidenceOptions;
  },
): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    {
      name: 'get_run_context',
      label: '读取 Run 上下文',
      description: '读取固定 target SHA、base SHA、included commits 和本次人工请求。',
      parameters: Type.Object({}),
      execute: async () => createTextResult(options.context()),
    },
    ...createSourceListTools(options),
    createSourceTextTool(options, 'read_target_file', (_version, path) => options.readFile(path)),
  ];
  if (options.changeEvidence)
    tools.push(...createTargetChangeEvidenceTools(options.changeEvidence));
  return tools;
}

export function createWorkingScenarioTools(options: {
  list: () => Promise<string[]>;
  read: (path: string) => Promise<string>;
}): ToolDefinition[] {
  const readParameters = Type.Object({
    path: Type.String({ description: '场景 Markdown 相对路径' }),
  });
  return [
    {
      name: 'list_working_scenarios',
      label: '列出当前场景',
      description: '列出当前 Run 已应用 patch 后工作树中的场景 Markdown 文件，只读。',
      parameters: Type.Object({}),
      execute: async () => {
        try {
          return createTextResult((await options.list()).join('\n'));
        } catch (error) {
          return createTextResult(errorMessage(error), { error: true });
        }
      },
    },
    {
      name: 'read_working_scenario',
      label: '读取当前场景',
      description: '读取当前 Run 工作树中的场景 Markdown，只允许场景目录内文件。',
      parameters: readParameters,
      execute: async (_toolCallId, params: Static<typeof readParameters>) => {
        try {
          return createTextResult(await options.read(params.path));
        } catch (error) {
          return createTextResult(errorMessage(error), { error: true });
        }
      },
    },
  ];
}

export function createRunnerCommandTool(
  run: (
    command: string,
    signal?: AbortSignal,
  ) => Promise<{
    stdout: string;
    stderr: string;
    exitCode: number | null;
    environmentKeys: string[];
    evidenceId?: string;
  }>,
): ToolDefinition {
  const parameters = Type.Object({
    command: Type.String({ description: '受控命令，例如 npm test 或 node fixture.js' }),
  });
  return {
    name: 'run_fixture_command',
    label: '运行本地 Fixture 命令',
    description:
      '在固定 target 工作树中运行一个受控的本地测试/CLI 命令。不能访问 Harness Secret，也不能执行 shell 管道、重定向或任意脚本。',
    parameters,
    execute: async (_toolCallId, params: Static<typeof parameters>, signal) => {
      try {
        const result = await run(params.command, signal);
        return createTextResult(
          JSON.stringify({
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            environmentKeys: result.environmentKeys,
            evidenceId: result.evidenceId,
          }),
          { exitCode: result.exitCode },
        );
      } catch (error) {
        return createTextResult(errorMessage(error), { error: true });
      }
    },
  };
}

export function buildSessionInput(
  role: AgentRole,
  sessionKind: AgentSessionKind,
  config: AgentConfig,
  cwd: string,
  customTools: ToolDefinition[],
  systemPrompt: string,
  userMessage: string,
  roleInstructionVersions: RoleInstructionVersion[],
  extensionFactories: InlineExtension[] = [],
): AgentSessionInput {
  return {
    role,
    sessionKind,
    config: { ...config },
    cwd,
    toolNames: [],
    customTools,
    systemPrompt,
    userMessage,
    roleInstructionVersions,
    extensionFactories,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '工具执行失败';
}
