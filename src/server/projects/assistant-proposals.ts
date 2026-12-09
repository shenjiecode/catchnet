import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AssistantScope } from '../../shared/assistant.js';
import {
  assistantFields,
  fieldValue,
  type AssistantChange,
  type AssistantProposal,
  type AssistantValue,
} from '../../shared/assistant-fields.js';
import { ConfigurationError, type ConfigurationStore } from '../configuration.js';
import { AppError } from '../errors.js';
import type { ProjectConfigurationStore } from './configuration.js';
import type { ConnectionResourceService } from './connection-resources.js';
import { assertEnvironmentIdle, environmentFingerprint } from './environment-state.js';
import { invalidateAllProjectReadiness, invalidateProjectReadiness } from './readiness.js';

/** Proposals are intent, never a second configuration store. Only existing owners write. */
export function createAssistantProposalService(input: {
  database: Database.Database;
  deployment: ConfigurationStore;
  configuration: ProjectConfigurationStore;
  resources: ConnectionResourceService;
  onDeploymentChanged?: (checks: string[]) => void;
}) {
  const current = (scope: AssistantScope) =>
    scope.kind === 'global'
      ? input.deployment.getHarness()
      : input.configuration.get(scope.projectId);
  function revision(scope: AssistantScope) {
    const secrets = input.database
      .prepare('SELECT key, nonce FROM secret_entries ORDER BY key')
      .all() as Array<{ key: string; nonce: string }>;
    return environmentFingerprint(
      current(scope),
      scope.kind === 'global'
        ? input.database
            .prepare(
              "SELECT value FROM system_metadata WHERE key='assistant.configuration-revision'",
            )
            .get()
        : input.configuration.revision?.(scope.projectId),
      scope.kind === 'global'
        ? {
            secrets: secrets.filter(
              (s) =>
                s.key.startsWith('deployment:') || s.key.startsWith('resource:model-provider:'),
            ),
            resources: input.resources.list(),
            runtime: input.database
              .prepare(
                "SELECT value FROM system_metadata WHERE key='runtime_max_concurrent_projects'",
              )
              .get(),
            projectCount: (
              input.database.prepare('SELECT count(*) AS n FROM projects').get() as { n: number }
            ).n,
          }
        : {
            secrets: secrets.filter((s) => s.key.startsWith(`project:${scope.projectId}:`)),
            files: input.resources.listProjectFiles(scope.projectId),
            bindings: input.resources.bindings(scope.projectId),
          },
    );
  }
  function patch(scope: AssistantScope, changes: AssistantChange[]) {
    const facts = current(scope);
    const result: Record<string, unknown> = {};
    for (const change of changes) {
      const [root, ...parts] = change.field.split('.');
      if (!parts.length) result[root] = change.value;
      else {
        result[root] ??=
          root === 'local'
            ? {}
            : structuredClone((facts as unknown as Record<string, unknown>)[root] ?? {});
        let node = result[root] as Record<string, unknown>;
        for (const part of parts.slice(0, -1)) {
          node[part] ??= {};
          node = node[part] as Record<string, unknown>;
        }
        node[parts.at(-1)!] = change.value;
      }
    }
    return result;
  }
  const changedFields = (scope: AssistantScope, changes: AssistantChange[]) => {
    const facts = current(scope);
    return changes.filter(
      (c) => JSON.stringify(fieldValue(facts, c.field)) !== JSON.stringify(c.value),
    );
  };
  function write(scope: AssistantScope, changes: AssistantChange[]) {
    if (!changedFields(scope, changes).length) return current(scope);
    if (scope.kind === 'project') {
      assertEnvironmentIdle(input.database, scope.projectId);
      return input.configuration.update(scope.projectId, patch(scope, changes));
    }
    return input.deployment.updateHarness(patch(scope, changes));
  }
  function validateModels(scope: AssistantScope, changes: AssistantChange[]) {
    if (scope.kind !== 'global') return;
    const harness = input.deployment.getHarness();
    for (const role of ['assistant', 'main', 'runner', 'reviewer'] as const) {
      if (!changes.some((c) => c.field.startsWith(`agents.${role}.`))) continue;
      const agent = harness.agents[role];
      if (!agent?.model) continue;
      const source = harness.modelProviders.find((s) => s.id === agent.providerSourceId);
      if (!source)
        throw new ConfigurationError('请为该成员明确选择模型服务，不会默认沿用其他成员的服务');
      const model = source.models.find((m) => m.id === agent.model);
      if (!model) throw new ConfigurationError('模型不在该来源的已注册目录中，请通过连接 AI 配置');
      if (role === 'reviewer' && !model.input.some((kind) => kind.toLowerCase() === 'image'))
        throw new ConfigurationError(
          '质量审核员必须选择支持图像输入的模型，用于审核截图证据；请从目录中重新选择或添加其他模型服务',
        );
    }
  }
  function saveWarnings(scope: AssistantScope, changes: AssistantChange[]): string[] {
    changes = changedFields(scope, changes);
    const warnings: string[] = [];
    if (
      scope.kind === 'project' &&
      changes.some((c) => ['triggerOnCommit', 'cron', 'scheduleIntervalSeconds'].includes(c.field))
    ) {
      const next = { ...input.configuration.get(scope.projectId), ...patch(scope, changes) };
      if (next.triggerOnCommit || next.cron || next.scheduleIntervalSeconds)
        warnings.push(
          '保存后后台将按新触发规则检查并可能安排测试；自动发起的测试可能产生模型调用费用。',
        );
      else warnings.push('保存后不再自动发起该项目的测试。');
    }
    if (scope.kind === 'global') {
      if (changes.some((c) => /^agents\.(main|runner|reviewer)\./.test(c.field))) {
        const count = (
          input.database.prepare('SELECT count(*) AS n FROM projects').get() as { n: number }
        ).n;
        if (count > 0) warnings.push(`现有 ${count} 个项目之后新发起的测试将使用新配置。`);
      }
      if (changes.some((c) => c.field === 'oss.accessMode' && c.value === 'public'))
        warnings.push('证据将允许通过公开链接访问。');
      const retention = changes.find((c) => c.field === 'local.retentionDays');
      const before = input.deployment.getHarness().local.retentionDays;
      if (retention && typeof retention.value === 'number' && retention.value < before)
        warnings.push(
          `本机保留期从 ${before} 天缩短为 ${retention.value} 天，超期本机证据可能被清理。`,
        );
    }
    return warnings;
  }
  return {
    revision,
    facts: current,
    assertResourceTarget(action: string, resourceId: string) {
      const resources = input.resources.list();
      const entries =
        action === 'github'
          ? resources.githubCredentials
          : action === 'servers'
            ? resources.executionServers
            : [];
      if (!entries.some((entry) => entry.id === resourceId))
        throw new ConfigurationError('指定资源不存在或不属于该配置组件，请重新读取资源状态');
    },
    /** Owner-supplied setup metadata, not project context or credential values. */
    globalPreparationContext() {
      const resources = input.resources.list();
      return {
        githubCredentials: resources.githubCredentials.map(({ id, name, configured }) => ({
          id,
          name,
          configured,
        })),
        executionServers: resources.executionServers.map(
          ({ id, name, credentialConfigured, healthStatus, remoteExecutionEnabled }) => ({
            id,
            name,
            credentialConfigured,
            healthStatus,
            remoteExecutionEnabled,
          }),
        ),
        projectCount: (
          input.database.prepare('SELECT count(*) AS n FROM projects').get() as { n: number }
        ).n,
      };
    },
    /** Read-only labels for preexisting pending proposals, only while the exact revision still matches. */
    present(scope: AssistantScope, proposal: AssistantProposal): AssistantProposal {
      if (JSON.stringify(scope) !== JSON.stringify(proposal.scope))
        throw new AppError('ASSISTANT_SCOPE_INVALID', '设置不属于当前范围', 403);
      if (
        scope.kind !== 'global' ||
        proposal.status !== 'pending' ||
        proposal.revision !== revision(scope)
      )
        return structuredClone(proposal);
      const sourceName = (id: unknown) =>
        !id
          ? '未设置'
          : (input.deployment.getHarness().modelProviders.find((s) => s.id === id)?.name ??
            '已不可用的模型服务');
      return {
        ...structuredClone(proposal),
        warnings: proposal.warnings ?? saveWarnings(scope, proposal.changes),
        changes: proposal.changes.map((c) =>
          c.field.endsWith('.providerSourceId')
            ? {
                ...c,
                currentLabel: c.currentLabel ?? sourceName(c.current),
                valueLabel: c.valueLabel ?? sourceName(c.value),
              }
            : structuredClone(c),
        ),
      };
    },
    create(scope: AssistantScope, raw: unknown): AssistantProposal {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new ConfigurationError('配置提案格式无效');
      const value = raw as Record<string, unknown>;
      if (Object.keys(value).some((k) => !['changes', 'reason', 'impact', 'warnings'].includes(k)))
        throw new ConfigurationError('配置提案字段无效');
      if (
        typeof value.reason !== 'string' ||
        !value.reason.trim() ||
        value.reason.length > 1500 ||
        (value.impact !== undefined &&
          (typeof value.impact !== 'string' || value.impact.length > 1500)) ||
        (value.warnings !== undefined &&
          (!Array.isArray(value.warnings) ||
            value.warnings.length > 4 ||
            value.warnings.some((w) => typeof w !== 'string' || !w.trim() || w.length > 1500)))
      )
        throw new ConfigurationError('配置提案需说明当前理由；提醒格式无效时请重新整理');
      if (!Array.isArray(value.changes) || !value.changes.length || value.changes.length > 24)
        throw new ConfigurationError('每次提案需要 1–24 项变更');
      const fields = assistantFields(scope);
      const seen = new Set<string>();
      const changes = value.changes.map((raw): AssistantChange => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
          throw new ConfigurationError('配置变更格式无效');
        const c = raw as Record<string, unknown>;
        if (
          Object.keys(c).some((k) => !['field', 'value'].includes(k)) ||
          typeof c.field !== 'string' ||
          !Object.hasOwn(fields, c.field) ||
          seen.has(c.field)
        )
          throw new ConfigurationError('配置字段越界或重复');
        seen.add(c.field);
        const field = fields[c.field];
        const v = c.value;
        const valid =
          field.kind === 'boolean'
            ? typeof v === 'boolean'
            : field.kind === 'number'
              ? typeof v === 'number' &&
                Number.isInteger(v) &&
                v >= (field.min ?? 0) &&
                v <= (field.max ?? 31536000)
              : field.kind === 'lines'
                ? Array.isArray(v) &&
                  v.length <= 64 &&
                  v.every((s) => typeof s === 'string' && s.length <= 4096)
                : typeof v === 'string' &&
                  v.length <= 4096 &&
                  (field.kind !== 'choice' || field.options?.includes(v));
        if (!valid) throw new ConfigurationError(`配置值无效：${field.label}`);
        if (
          scope.kind === 'global' &&
          c.field.endsWith('.providerSourceId') &&
          !input.deployment.getHarness().modelProviders.some((s) => s.id === v)
        )
          throw new ConfigurationError('模型来源不存在');
        return { field: c.field, value: v as AssistantValue };
      });
      // Exercise authoritative validators in a rollback-only transaction. No persisted preview writes.
      const rollback = Symbol('validated-preview');
      try {
        input.database.transaction(() => {
          write(scope, changes);
          validateModels(scope, changes);
          throw rollback;
        })();
      } catch (cause) {
        if (cause !== rollback) throw cause;
      }
      const facts = current(scope);
      const sourceName = (id: unknown) =>
        !id
          ? '未设置'
          : (input.deployment.getHarness().modelProviders.find((s) => s.id === id)?.name ??
            '已不可用的模型服务');
      const warnings = [
        ...new Set([
          ...((value.warnings as string[] | undefined) ?? []).map((w) => w.trim()),
          ...saveWarnings(scope, changes),
        ]),
      ];
      return {
        id: randomUUID(),
        scope: structuredClone(scope),
        revision: revision(scope),
        reason: value.reason.trim(),
        impact: typeof value.impact === 'string' ? value.impact.trim() : '',
        warnings,
        changes: changes.map((c) => ({
          ...c,
          label: fields[c.field].label,
          current: fieldValue(facts, c.field) ?? null,
          ...(c.field.endsWith('.providerSourceId')
            ? {
                currentLabel: sourceName(fieldValue(facts, c.field)),
                valueLabel: sourceName(c.value),
              }
            : {}),
        })),
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
    },
    save(scope: AssistantScope, proposal: AssistantProposal) {
      return input.database.transaction(() => {
        if (JSON.stringify(scope) !== JSON.stringify(proposal.scope))
          throw new AppError('ASSISTANT_SCOPE_INVALID', '提案不属于当前范围', 403);
        if (proposal.status === 'saved') return proposal;
        if (proposal.revision !== revision(scope))
          throw new AppError(
            'ASSISTANT_PROPOSAL_STALE',
            '设置或资源已变化，请重新分析；原提案未保存',
            409,
          );
        const changed = changedFields(scope, proposal.changes);
        write(scope, proposal.changes);
        validateModels(scope, proposal.changes);
        if (changed.length) {
          if (scope.kind === 'project') invalidateProjectReadiness(input.database, scope.projectId);
          else if (changed.some((c) => !c.field.startsWith('local.')))
            invalidateAllProjectReadiness(input.database, ['deployment']);
        }
        return {
          ...proposal,
          status: 'saved' as const,
          savedAt: new Date().toISOString(),
          receipt: '设置已保存',
        };
      })();
    },
    deploymentChanged: (changes: AssistantProposal['changes']) => {
      const checks = new Set<string>();
      for (const c of changes) {
        if (JSON.stringify(c.current) === JSON.stringify(c.value)) continue;
        if (c.field.startsWith('agents.')) checks.add('provider-model');
        if (c.field.startsWith('mcp.')) checks.add('playwright-mcp');
        if (c.field.startsWith('oss.')) checks.add('oss');
      }
      if (checks.size) input.onDeploymentChanged?.([...checks]);
    },
  };
}
export type AssistantProposalService = ReturnType<typeof createAssistantProposalService>;
