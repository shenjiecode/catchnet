import { existsSync } from 'node:fs';
import { assistantAvailability, createGlobalAssistantService } from './global-assistant.js';
import { createAssistantProposalService } from './assistant-proposals.js';
import { registerAssistantRoutes } from './assistant-routes.js';

import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyRequest } from 'fastify';
import type { Logger } from 'pino';

import type { AppConfig } from '../config.js';
import { createConnectivityRegistry, type ConnectivityRegistry } from '../connectivity.js';
import {
  createProjectAutomationDispatcher,
  type ProjectAutomationDispatcher,
} from '../automation/project-dispatcher.js';
import { TestRequestQueueError } from '../automation/queue.js';
import type { DatabaseContext } from '../db/client.js';
import { AppError, toErrorResponse } from '../errors.js';
import { createLogger } from '../logger.js';
import {
  AuthError,
  createAuthService,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  validatePassword,
  type AuthService,
} from '../security/auth.js';
import { createAdminProfileStore } from '../security/admin-profile.js';
import { LoginRateLimiter } from '../security/rate-limit.js';
import {
  createScopedSecretStore,
  type ScopedSecretStore,
  type DeploymentSecretKey,
} from '../security/scoped-secret-store.js';
import { SecretStoreError } from '../security/secret-store.js';
import {
  deleteProviderApiKey,
  providerSecretMetadata,
  setProviderApiKey,
} from '../security/provider-secrets.js';
import { createProjectLocalEvidenceAdapter } from '../storage/local-evidence.js';
import { createOssAdapter, OssError, type OssAdapter, type OssObject } from '../storage/oss.js';
import { createPlaywrightMcpAdapter } from '../browser/playwright-mcp.js';
import { createProviderAdapter, ProviderError } from '../runs/provider.js';
import { registerProjectAdminRoutes, type ProjectAdminRouteOptions } from './admin-routes.js';
import { createProjectConfigurationStore } from './configuration.js';
import { registerProjectConsoleRoutes } from './console-routes.js';
import { createProjectConsoleService } from './console-service.js';
import {
  createProjectBackgroundScheduler,
  type ProjectBackgroundScheduler,
} from './background-scheduler.js';
import { ConfigurationError } from '../configuration.js';
import { createDeploymentConfigurationStore } from './deployment-configuration.js';
import { createGuardedScopedSecretStore } from './guarded-secrets.js';
import { createProjectImageAdminService, type ProjectImageAdminService } from './image-admin.js';
import { registerProjectIndexRoutes } from './index-routes.js';
import { createLiveProjectReadinessAdapters } from './readiness-adapters.js';
import {
  createProjectReadinessService,
  invalidateAllProjectReadiness,
  type ProjectReadinessDependencies,
} from './readiness.js';
import {
  createDeploymentRuntimeSecretStore,
  createProjectRuntimeSecretStore,
} from './runtime-access.js';
import { inspectProjectResources, type ProjectResourceInventory } from './resource-inventory.js';
import { registerProjectRunRoutes } from './run-routes.js';
import { assertProjectSchema } from './schema-mode.js';
import { CONNECTION_RESOURCES_VERSION } from '../db/migrations/0021-connection-resources.js';
import { EXECUTION_RUNTIME_VERSION } from '../db/migrations/0022-execution-runtime.js';
import { createEnvironmentGenerationService } from './environment-generation.js';
import { createEnvironmentValidationService } from './environment-validation.js';
import { createGitPoller } from '../automation/poller.js';
import { createProjectAutomationStateStore } from '../automation/state.js';
import { createProjectRunStore } from '../runs/store.js';
import { createProjectRepositoryService } from '../repository/service.js';
import { createProjectRuntimeConfiguration } from './runtime-access.js';
import { createConnectionResourceService } from './connection-resources.js';
import { createProjectStore } from './store.js';
import {
  createSharedDependencyMonitor,
  SHARED_DEPENDENCY_CHECK_IDS,
  type SharedDependencyCheckId,
  type SharedDependencyMonitor,
} from './shared-dependency-monitor.js';

export interface ProjectAppOptions {
  config: AppConfig;
  database: DatabaseContext;
  logger?: Logger;
  auth?: AuthService;
  secrets?: ScopedSecretStore;
  readinessDependencies?: ProjectReadinessDependencies;
  images?: ProjectImageAdminService;
  dispatcher?: ProjectAutomationDispatcher;
  background?: ProjectBackgroundScheduler;
  backgroundTasks?: boolean;
  verifyRepository?: ProjectAdminRouteOptions['verifyRepository'];
  readEvidence?: (projectId: string, key: string, storage?: 'local' | 'oss') => Promise<OssObject>;
  connectivity?: ConnectivityRegistry;
  sharedDependencyMonitor?: SharedDependencyMonitor;
  inspectResources?: () => Promise<ProjectResourceInventory>;
}

/** New-schema project app. */
export async function createProjectApp(options: ProjectAppOptions) {
  const database = options.database.sqlite;
  assertProjectSchema(database);
  if (
    !database
      .prepare('SELECT 1 FROM schema_migrations WHERE version = ?')
      .get(CONNECTION_RESOURCES_VERSION)
  ) {
    throw new Error(
      '多项目数据库需要离线升级：db:multi-project upgrade-connections <new-backup-dir>',
    );
  }
  if (
    !database
      .prepare('SELECT 1 FROM schema_migrations WHERE version = ?')
      .get(EXECUTION_RUNTIME_VERSION)
  ) {
    throw new Error('多项目数据库需要离线升级：db:multi-project upgrade-runtime <new-backup-dir>');
  }
  const auth =
    options.auth ?? (await createAuthService(database, options.config.initialAdminPassword));
  const scoped = options.secrets ?? createScopedSecretStore(database, options.config.masterKey);
  const guarded = createGuardedScopedSecretStore(database, scoped);
  const connectionResources = createConnectionResourceService({ database, secrets: guarded });
  const deployment = createDeploymentConfigurationStore(database, options.config);
  const deploymentSecrets = guarded.deployment();
  const deploymentRuntimeSecrets = createDeploymentRuntimeSecretStore(guarded);
  const provider = createProviderAdapter(deployment, deploymentRuntimeSecrets);
  const connectivity =
    options.connectivity ??
    createConnectivityRegistry(
      database,
      deployment,
      undefined,
      provider,
      createPlaywrightMcpAdapter(deployment),
      createOssAdapter(deployment, deploymentRuntimeSecrets),
    );
  const sharedDependencies =
    options.sharedDependencyMonitor ??
    createSharedDependencyMonitor({
      connectivity,
      logger: options.logger,
      lastCheckedAt: (checkId) =>
        (
          database
            .prepare('SELECT checked_at FROM connectivity_check_results WHERE check_id = ?')
            .get(checkId) as { checked_at: string } | undefined
        )?.checked_at ?? null,
    });
  const projects = createProjectStore(database);
  const configuration = createProjectConfigurationStore(database);
  const environmentGeneration = createEnvironmentGenerationService({
    database,
    deployment,
    configuration,
    secrets: scoped,
    resources: connectionResources,
    repoRoot: options.config.repoDir,
    logger: options.logger,
    validationFailure: (projectId): unknown => environmentValidation.failure(projectId),
    preparationContext: (projectId) => {
      const project = projects.get(projectId)!;
      const check = environmentValidation.current(projectId);
      return {
        project: {
          name: project.displayName,
          repository: `${project.repositoryOwner}/${project.repositoryName}`,
          status: project.status,
          configRevision: project.configRevision,
        },
        readiness: readiness.latest(projectId),
        evidenceStorage: {
          backend: createOssAdapter(
            deployment,
            createProjectRuntimeSecretStore(projectId, scoped),
          ).isConfigured()
            ? 'oss'
            : 'local',
          ossOptional: true,
          localRetentionDays: deployment.getHarness().local.retentionDays,
        },
        // Read existing deployment facts only. Legacy connectivity.list() also reads
        // single-repository settings, which the multi-project deployment rejects.
        sharedChecks: SHARED_DEPENDENCY_CHECK_IDS.map((id) => {
          const stored = database
            .prepare('SELECT status, checked_at FROM connectivity_check_results WHERE check_id = ?')
            .get(id) as { status: string; checked_at: string } | undefined;
          return {
            id,
            status: stored?.status ?? 'not_checked',
            checkedAt: stored?.checked_at ?? null,
          };
        }),
        validation: check
          ? {
              status: check.status,
              stale: check.stale,
              targetCommit: check.targetCommit,
              cleanupConfirmed: check.cleanupConfirmed,
              steps: check.steps.map((step) => ({ stage: step.stage, status: step.status })),
            }
          : null,
        cleanup: {
          endpointConfigured: Boolean(configuration.get(projectId).testDataCleanupUrl),
          tokenConfigured: scoped.project(projectId).has('testDataCleanupToken'),
        },
      };
    },
    executionContext: (projectId) => {
      const serverId = connectionResources.bindings(projectId).executionServerId;
      const server = connectionResources
        .list()
        .executionServers.find((value) => value.id === serverId);
      return server
        ? {
            kind: 'ssh',
            id: server.id,
            revision: server.revision,
            name: server.name,
            capabilities: server.capabilities,
          }
        : { kind: 'local', name: '罗网本机' };
    },
  });
  const assistantProposals = createAssistantProposalService({
    database,
    deployment,
    configuration,
    resources: connectionResources,
    onDeploymentChanged: (checks) => {
      connectivity.invalidate?.(checks);
    },
  });
  const globalAssistant = createGlobalAssistantService({
    database,
    deployment,
    secrets: scoped,
    proposals: assistantProposals,
    cwd: options.config.dataDir,
  });
  const environmentValidation = createEnvironmentValidationService({
    database,
    deployment,
    projects,
    configuration,
    secrets: scoped,
    resources: connectionResources,
    repoRoot: options.config.repoDir,
    reportRoot: options.config.reportDir,
    storageRoot: options.config.dataDir,
    generationActive: (projectId) => environmentGeneration.isActive(projectId),
  });
  const profile = createAdminProfileStore(database);
  const readiness = createProjectReadinessService({
    database,
    projects,
    configuration,
    secrets: scoped,
    dependencies:
      options.readinessDependencies ??
      createLiveProjectReadinessAdapters({
        database,
        deployment,
        configuration,
        secrets: scoped,
        repoRoot: options.config.repoDir,
      }),
  });
  const images =
    options.images ??
    createProjectImageAdminService({
      database,
      projects,
      configuration,
      secrets: scoped,
      repoRoot: options.config.repoDir,
      storageRoot: options.config.dataDir,
    });
  const runtimeMaxConcurrentProjects = readRuntimeMaxConcurrentProjects(
    database,
    options.config.maxConcurrentProjects,
  );
  const dispatcher =
    options.dispatcher ??
    createProjectAutomationDispatcher({
      maxConcurrentProjects: runtimeMaxConcurrentProjects,
      database,
      deployment,
      projects,
      secrets: scoped,
      repoRoot: options.config.repoDir,
      reportRoot: options.config.reportDir,
      storageRoot: options.config.dataDir,
      evidenceOrigin: options.config.allowedOrigin,
      logger: options.logger,
    });
  const background =
    options.background ??
    createProjectBackgroundScheduler({
      database,
      deployment,
      projects,
      configuration,
      secrets: scoped,
      dispatcher,
      repoRoot: options.config.repoDir,
      reportRoot: options.config.reportDir,
      logger: options.logger,
    });
  const evidenceAdapters = new Map<string, OssAdapter>();
  options.config.initialAdminPassword = undefined;
  options.config.masterKey = undefined;

  const app = Fastify({
    bodyLimit: 15 * 1024 * 1024,
    loggerInstance: (options.logger ?? createLogger(options.config)) as FastifyBaseLogger,
    routerOptions: { maxParamLength: 2048 },
  });
  const limiter = new LoginRateLimiter();
  await app.register(fastifyCookie);
  const staticRoot = options.config.webRoot;
  if (existsSync(staticRoot)) {
    await app.register(fastifyStatic, {
      root: staticRoot,
      prefix: '/',
      index: 'index.html',
      setHeaders(reply, path) {
        if (path.endsWith('index.html')) reply.header('cache-control', 'no-store');
      },
    });
  }
  app.setErrorHandler((error, request, reply) => {
    const failure = error as Error & { statusCode?: number };
    const status =
      error instanceof AppError
        ? error.statusCode
        : error instanceof SecretStoreError
          ? 503
          : error instanceof ProviderError
            ? error.code === 'MODEL_PROBE_TIMEOUT'
              ? 504
              : error.code === 'AUTHENTICATION_FAILED' || error.code === 'MODEL_PROBE_FAILED'
                ? 502
                : 400
            : error instanceof OssError
              ? error.code === 'OSS_OBJECT_NOT_FOUND'
                ? 404
                : error.code === 'OSS_NOT_CONFIGURED' || error.code === 'OSS_CONFIGURATION_INVALID'
                  ? 503
                  : error.code === 'OSS_REQUEST_FAILED'
                    ? 502
                    : 400
              : error instanceof TestRequestQueueError
                ? error.code === 'QUEUE_NOT_FOUND'
                  ? 404
                  : error.code === 'QUEUE_STATE_INVALID'
                    ? 409
                    : 400
                : error instanceof TypeError ||
                    error instanceof AuthError ||
                    error instanceof ConfigurationError
                  ? 400
                  : typeof failure.statusCode === 'number'
                    ? failure.statusCode
                    : 500;
    const code =
      error instanceof AppError
        ? error.code
        : error instanceof SecretStoreError
          ? 'SECRET_STORE_UNAVAILABLE'
          : error instanceof ProviderError
            ? error.code
            : error instanceof OssError
              ? error.code
              : error instanceof TestRequestQueueError
                ? error.code
                : error instanceof AuthError
                  ? error.code
                  : status === 400
                    ? 'INVALID_REQUEST'
                    : 'INTERNAL_ERROR';
    const message =
      status >= 500 && !(error instanceof ProviderError) ? '内部错误' : failure.message;
    return reply.status(status).send(toErrorResponse(code, message, request.id));
  });

  app.addHook('preHandler', async (request) => {
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
      request.url.startsWith('/api/') &&
      !allowedOrigin(request, options.config.allowedOrigin)
    ) {
      throw new AppError('ORIGIN_FORBIDDEN', '请求来源未被允许', 403);
    }
  });
  app.get('/health', async () => ({
    status: options.database.isHealthy() ? 'ok' : 'degraded',
    service: 'catchnet',
    version: options.config.version,
    database: options.database.isHealthy() ? 'ok' : 'error',
    timestamp: new Date().toISOString(),
  }));
  app.get('/api/mode', async () => ({ mode: 'multi-project' as const }));
  app.get('/api/auth/status', async (request) => ({
    configured: auth.isConfigured(),
    authenticated: auth.authenticate(request.cookies[SESSION_COOKIE_NAME]),
  }));
  app.post('/api/auth/login', async (request, reply) => {
    const body = readBody(request);
    if (typeof body.password !== 'string')
      throw new AppError('PASSWORD_REQUIRED', '请输入管理员密码', 400);
    const key = request.ip || 'unknown';
    const decision = limiter.check(key);
    if (!decision.allowed) {
      reply.header('retry-after', String(decision.retryAfterSeconds));
      throw new AppError('LOGIN_RATE_LIMITED', '登录尝试过于频繁，请稍后再试', 429);
    }
    const token = await auth.login(body.password);
    if (!token) {
      limiter.recordFailure(key);
      throw new AppError('INVALID_CREDENTIALS', '管理员密码不正确', 401);
    }
    limiter.reset(key);
    reply.setCookie(SESSION_COOKIE_NAME, token, cookieOptions(request));
    return { authenticated: true };
  });
  app.post('/api/auth/logout', async (request, reply) => {
    auth.logout(request.cookies[SESSION_COOKIE_NAME]);
    reply.clearCookie(SESSION_COOKIE_NAME, { ...cookieOptions(request), maxAge: 0 });
    return { authenticated: false };
  });
  app.post('/api/auth/password', async (request, reply) => {
    const token = requireAuth(request, auth);
    const body = readBody(request);
    if (typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
      throw new AppError('PASSWORD_REQUIRED', '当前密码和新密码均为必填项', 400);
    }
    validatePassword(body.newPassword);
    if (!(await auth.changePassword(token, body.currentPassword, body.newPassword))) {
      throw new AppError('INVALID_CURRENT_PASSWORD', '当前管理员密码不正确', 401);
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { ...cookieOptions(request), maxAge: 0 });
    return { authenticated: false, passwordChanged: true };
  });
  app.get('/api/account', async (request) => {
    requireAuth(request, auth);
    return { profile: profile.get() };
  });
  app.put('/api/account', async (request) => {
    requireAuth(request, auth);
    const body = readBody(request);
    if (Object.keys(body).length !== 1)
      throw new AppError('ACCOUNT_INPUT_INVALID', '账号资料字段无效', 400);
    return { profile: profile.updateDisplayName(body.displayName) };
  });
  app.get('/api/system-settings', async (request) => {
    requireAuth(request, auth);
    return {
      runtime: { maxConcurrentProjects: dispatcher.maxConcurrentProjects },
      startup: {
        host: options.config.host,
        port: options.config.port,
        dataDir: options.config.dataDir,
        databasePath: options.config.databasePath,
        repoDir: options.config.repoDir,
        reportDir: options.config.reportDir,
        logLevel: options.config.logLevel,
      },
    };
  });
  app.put('/api/system-settings', async (request) => {
    requireAuth(request, auth);
    const body = readBody(request);
    if (
      Object.keys(body).length !== 1 ||
      !Number.isInteger(body.maxConcurrentProjects) ||
      (body.maxConcurrentProjects as number) < 1 ||
      (body.maxConcurrentProjects as number) > 8
    ) {
      throw new AppError('SYSTEM_SETTINGS_INVALID', '最大并发项目数必须是 1–8 的整数', 400);
    }
    const limit = body.maxConcurrentProjects as number;
    const now = new Date().toISOString();
    database
      .prepare(
        `INSERT INTO system_metadata (key, value, created_at, updated_at)
         VALUES ('runtime_max_concurrent_projects', ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(String(limit), now, now);
    dispatcher.setMaxConcurrentProjects?.(limit);
    return { runtime: { maxConcurrentProjects: limit } };
  });
  app.get('/api/deployment', async (request) => {
    requireAuth(request, auth);
    const configuration = deployment.getHarness();
    const deploymentStore = guarded.deployment();
    return {
      configuration,
      secrets: deploymentStore.metadata(),
      providerSecrets: providerSecretMetadata(
        deploymentStore,
        configuration.modelProviders.map((source) => source.id),
      ),
    };
  });
  app.get('/api/provider/providers', async (request) => {
    requireAuth(request, auth);
    return { providers: (await provider.listProviders?.()) ?? [] };
  });
  // Provider default base URLs are public catalog data, never credentials.
  app.get('/api/provider/models', async (request) => {
    requireAuth(request, auth);
    const query = request.query as Record<string, unknown>;
    const selected =
      (typeof query.provider === 'string' ? query.provider.trim() : '') ||
      deployment.getHarness().provider;
    return { provider: selected, models: await provider.listModels(selected) };
  });
  app.get<{ Params: { sourceId: string } }>(
    '/api/provider/sources/:sourceId/catalog',
    async (request, reply) => {
      requireAuth(request, auth);
      const sourceId = providerSourceId(request.params.sourceId);
      if (!provider.listSourceModels)
        throw new AppError('PROVIDER_CATALOG_UNAVAILABLE', '模型候选目录不可用', 503);
      const revision = assistantProposals.revision({ kind: 'global' });
      const models = await provider.listSourceModels(sourceId);
      if (revision !== assistantProposals.revision({ kind: 'global' }))
        throw new AppError('PROVIDER_SOURCE_STALE', '服务设置已变化，请重新读取候选模型', 409);
      const source = deployment.getHarness().modelProviders.find((item) => item.id === sourceId)!;
      reply.header('cache-control', 'no-store');
      return {
        sourceId,
        provider: source.provider,
        baseUrl: source.baseUrl,
        models,
        provenance: 'sdk-catalog',
        modelInvoked: false,
      };
    },
  );
  app.post<{ Params: { sourceId: string } }>(
    '/api/provider/sources/:sourceId/verify',
    async (request) => {
      requireAuth(request, auth);
      const sourceId = providerSourceId(request.params.sourceId);
      if (!provider.verifySource)
        throw new AppError('PROVIDER_VERIFY_UNAVAILABLE', '模型来源验证不可用', 503);
      const body = request.body === undefined ? {} : readBody(request);
      if (
        Object.keys(body).length !== 1 ||
        typeof body.modelId !== 'string' ||
        !body.modelId.trim() ||
        body.modelId.length > 256
      )
        throw new AppError('PROBE_MODEL_REQUIRED', '请先选择要验证的模型', 400);
      const modelId = body.modelId.trim();
      const revision = assistantProposals.revision({ kind: 'global' });
      const models = await provider.verifySource(sourceId, modelId);
      if (revision !== assistantProposals.revision({ kind: 'global' }))
        throw new AppError('PROVIDER_SOURCE_STALE', '服务设置已变化，本次验证不能用于新配置', 409);
      const current = deployment.getHarness();
      const verifiedAt = new Date().toISOString();
      const configuration = deployment.updateHarness({
        modelProviders: current.modelProviders.map((source) =>
          source.id === sourceId ? { ...source, verifiedAt, models } : source,
        ),
      });
      connectivity.invalidate?.(['provider-model']);
      // Model validation is explicit; saving/rotating a source must not issue a paid probe.
      invalidateAllProjectReadiness(database, ['deployment']);
      return { sourceId, modelId, verifiedAt, models, configuration };
    },
  );
  app.put<{ Params: { sourceId: string } }>(
    '/api/provider/sources/:sourceId/secret',
    async (request) => {
      requireAuth(request, auth);
      const sourceId = providerSourceId(request.params.sourceId);
      const body = readBody(request);
      if (Object.keys(body).length !== 1 || typeof body.value !== 'string' || !body.value) {
        throw new AppError('SECRET_INPUT_INVALID', '凭据值无效', 400);
      }
      const current = deployment.getHarness();
      if (!current.modelProviders.some((source) => source.id === sourceId)) {
        throw new AppError('PROVIDER_SOURCE_NOT_FOUND', '模型来源不存在', 404);
      }
      setProviderApiKey(guarded.deployment(), sourceId, body.value);
      const configuration = deployment.updateHarness({
        modelProviders: current.modelProviders.map((source) =>
          source.id === sourceId ? { ...source, verifiedAt: null, models: [] } : source,
        ),
      });
      connectivity.invalidate?.(['provider-model']);
      // Model validation is explicit; saving/rotating a source must not issue a paid probe.
      invalidateAllProjectReadiness(database, ['deployment']);
      return {
        sourceId,
        metadata: { configured: true, masked: '••••••••' },
        configuration,
      };
    },
  );
  app.delete<{ Params: { sourceId: string } }>(
    '/api/provider/sources/:sourceId/secret',
    async (request) => {
      requireAuth(request, auth);
      const sourceId = providerSourceId(request.params.sourceId);
      deleteProviderApiKey(guarded.deployment(), sourceId);
      const current = deployment.getHarness();
      const configuration = deployment.updateHarness({
        modelProviders: current.modelProviders.map((source) =>
          source.id === sourceId ? { ...source, verifiedAt: null, models: [] } : source,
        ),
      });
      connectivity.invalidate?.(['provider-model']);
      // Model validation is explicit; saving/rotating a source must not issue a paid probe.
      invalidateAllProjectReadiness(database, ['deployment']);
      return {
        sourceId,
        metadata: { configured: false, masked: null },
        configuration,
      };
    },
  );
  app.put('/api/deployment', async (request) => {
    requireAuth(request, auth);
    const before = deployment.getHarness();
    const patch = readBody(request);
    const configuration = deployment.updateHarness(patch);
    const retainedSources = new Set(configuration.modelProviders.map((source) => source.id));
    for (const source of before.modelProviders) {
      if (!retainedSources.has(source.id)) deleteProviderApiKey(guarded.deployment(), source.id);
    }
    const affectedChecks = deploymentChecksForPatch(patch);
    connectivity.invalidate?.(affectedChecks);
    const automaticChecks = affectedChecks.filter((id) => id !== 'provider-model');
    if (automaticChecks.length) sharedDependencies.trigger(automaticChecks);
    invalidateAllProjectReadiness(database, ['deployment']);
    return { configuration };
  });
  app.put<{ Params: { key: string } }>('/api/deployment/secrets/:key', async (request) => {
    requireAuth(request, auth);
    const key = deploymentSecretKey(request.params.key);
    const body = readBody(request);
    if (Object.keys(body).length !== 1 || typeof body.value !== 'string' || !body.value) {
      throw new AppError('SECRET_INPUT_INVALID', '凭据值无效', 400);
    }
    guarded.deployment().set(key, body.value);
    const checkId = key === 'providerApiKey' ? 'provider-model' : 'oss';
    connectivity.invalidate?.([checkId]);
    if (checkId !== 'provider-model') sharedDependencies.trigger([checkId]);
    invalidateAllProjectReadiness(database, ['deployment']);
    return { key, metadata: guarded.deployment().metadata()[key] };
  });
  app.delete<{ Params: { key: string } }>('/api/deployment/secrets/:key', async (request) => {
    requireAuth(request, auth);
    const key = deploymentSecretKey(request.params.key);
    guarded.deployment().delete(key);
    const checkId = key === 'providerApiKey' ? 'provider-model' : 'oss';
    connectivity.invalidate?.([checkId]);
    if (checkId !== 'provider-model') sharedDependencies.trigger([checkId]);
    invalidateAllProjectReadiness(database, ['deployment']);
    return { key, metadata: guarded.deployment().metadata()[key] };
  });

  const consoleService = createProjectConsoleService({
    database,
    projects,
    dispatcher,
    connectivity,
    schedulerStatus: () =>
      background.status?.() ?? {
        running: false,
        lastPollAt: null,
        nextPollAt: null,
        lastArchiveAt: null,
        nextArchiveAt: null,
        lastIndexerAt: null,
        nextIndexerAt: null,
        lastCleanupAt: null,
        nextCleanupAt: null,
        lastCronKey: null,
        lastError: null,
      },
    inspectResources: options.inspectResources ?? (() => inspectProjectResources(database)),
    version: options.config.version,
    databaseHealthy: options.database.isHealthy,
    secretStoreAvailable: deploymentSecrets.isAvailable,
  });
  await registerProjectConsoleRoutes(app, { auth, console: consoleService });

  await registerAssistantRoutes(app, {
    auth,
    global: globalAssistant,
    generation: environmentGeneration,
    proposals: assistantProposals,
    availability: () => assistantAvailability(deployment, scoped),
    requireProject: (id) => {
      if (!projects.get(id)) throw new AppError('PROJECT_NOT_FOUND', '项目不存在', 404);
    },
  });
  await registerProjectAdminRoutes(app, {
    database,
    auth,
    deployment,
    projects,
    configuration,
    secrets: scoped,
    readiness,
    images,
    environmentGeneration,
    assistantConfigured: () => assistantAvailability(deployment, scoped).configured,
    environmentValidation,
    connectionResources,
    allowedOrigin: options.config.allowedOrigin,
    verifyRepository: options.verifyRepository,
  });
  await registerProjectRunRoutes(app, {
    checkForTest: async (projectId) => {
      const pending = database
        .prepare(
          "SELECT 1 FROM test_request_queue WHERE project_id=? AND status IN ('queued','running','waiting_archive')",
        )
        .get(projectId);
      if (pending)
        return {
          status: 'no_change',
          trigger: 'manual',
          scenarioBranch: configuration.get(projectId).scenarioBranch,
          currentHead: null,
          baselineCommit: null,
          includedCommits: [],
          queue: null,
          message: '项目已有待处理任务，不重复创建',
        };
      return createGitPoller({
        hasPendingRequest: () =>
          Boolean(
            database
              .prepare(
                "SELECT 1 FROM test_request_queue WHERE project_id=? AND status IN ('queued','running','waiting_archive')",
              )
              .get(projectId),
          ),
        configuration: createProjectRuntimeConfiguration(projectId, deployment, configuration, {
          repoRoot: options.config.repoDir,
          reportRoot: options.config.reportDir,
        }),
        repository: createProjectRepositoryService(
          database,
          projectId,
          configuration,
          scoped,
          options.config.repoDir,
        ),
        state: createProjectAutomationStateStore(database, projectId),
        runStore: createProjectRunStore(database, projectId),
        submitter: {
          async submitTestRequest(request) {
            return { queue: dispatcher.enqueue(projectId, request) };
          },
        },
      }).poll('manual');
    },
    reportRoot: options.config.reportDir,
    database,
    auth,
    projects,
    dispatcher,
    logger: options.logger,
    readEvidence:
      options.readEvidence ??
      ((projectId, key, storage) => {
        if (storage === 'local')
          return createProjectLocalEvidenceAdapter(
            database,
            projectId,
            options.config.reportDir,
            options.config.allowedOrigin,
          ).getObject(key);
        let adapter = evidenceAdapters.get(projectId);
        if (!adapter) {
          adapter = createOssAdapter(
            deployment,
            createProjectRuntimeSecretStore(projectId, scoped),
          );
          evidenceAdapters.set(projectId, adapter);
        }
        return adapter.getObject(key);
      }),
  });
  await registerProjectIndexRoutes(app, {
    database,
    auth,
    projects,
    configuration,
    secrets: scoped,
    repoRoot: options.config.repoDir,
  });
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && !request.url.startsWith('/api/') && existsSync(staticRoot)) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send(toErrorResponse('NOT_FOUND', 'Resource not found', request.id));
  });
  app.addHook('onClose', async () => {
    await globalAssistant.close();
    await environmentGeneration.close();
    await environmentValidation.close();
    await sharedDependencies.stop();
    await background.stop();
    options.database.close();
  });
  if (options.backgroundTasks ?? options.config.environment !== 'test') {
    await background.recover();
    background.start();
    sharedDependencies.start();
  }
  return app;
}

function readRuntimeMaxConcurrentProjects(
  database: import('better-sqlite3').Database,
  fallback: number,
): number {
  const row = database
    .prepare("SELECT value FROM system_metadata WHERE key = 'runtime_max_concurrent_projects'")
    .get() as { value: string } | undefined;
  if (!row) return fallback;
  const value = Number(row.value);
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : fallback;
}

function deploymentChecksForPatch(patch: Record<string, unknown>): SharedDependencyCheckId[] {
  const checks = new Set<SharedDependencyCheckId>();
  if (
    ['provider', 'providerBaseUrl', 'modelProviders', 'agents'].some((key) =>
      Object.hasOwn(patch, key),
    )
  ) {
    checks.add('provider-model');
  }
  if (Object.hasOwn(patch, 'mcp')) checks.add('playwright-mcp');
  if (Object.hasOwn(patch, 'oss')) checks.add('oss');
  return [...checks];
}

function readBody(request: FastifyRequest): Record<string, unknown> {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
    throw new AppError('INVALID_REQUEST', '请求体必须是 JSON 对象', 400);
  }
  return request.body as Record<string, unknown>;
}

function requireAuth(request: FastifyRequest, auth: AuthService): string {
  const token = request.cookies[SESSION_COOKIE_NAME];
  if (!auth.authenticate(token)) throw new AppError('UNAUTHORIZED', '需要管理员认证', 401);
  return token as string;
}

function cookieOptions(request: FastifyRequest): {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'strict';
  path: string;
  maxAge: number;
} {
  const forwarded = request.headers['x-forwarded-proto'];
  return {
    httpOnly: true,
    secure:
      request.protocol === 'https' ||
      (typeof forwarded === 'string' && forwarded.split(',')[0]?.trim() === 'https'),
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  };
}

function allowedOrigin(request: FastifyRequest, configured: string | undefined): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  if (configured) return origin === configured;
  const protocol = cookieOptions(request).secure ? 'https' : 'http';
  return (
    typeof request.headers.host === 'string' && origin === `${protocol}://${request.headers.host}`
  );
}

function deploymentSecretKey(key: string): DeploymentSecretKey {
  if (key !== 'providerApiKey' && key !== 'ossAccessKeyId' && key !== 'ossAccessKeySecret') {
    throw new AppError('SECRET_KEY_INVALID', '部署凭据类型无效', 400);
  }
  return key;
}

function providerSourceId(value: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    throw new AppError('PROVIDER_SOURCE_ID_INVALID', '模型来源 ID 无效', 400);
  }
  return value;
}
