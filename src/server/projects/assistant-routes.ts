import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors.js';
import { SESSION_COOKIE_NAME, type AuthService } from '../security/auth.js';
import type { createGlobalAssistantService } from './global-assistant.js';
import type { createEnvironmentGenerationService } from './environment-generation.js';
import type { createAssistantProposalService } from './assistant-proposals.js';
import { assistantFields, fieldValue } from '../../shared/assistant-fields.js';

export async function registerAssistantRoutes(
  app: FastifyInstance,
  input: {
    auth: AuthService;
    global: ReturnType<typeof createGlobalAssistantService>;
    generation: ReturnType<typeof createEnvironmentGenerationService>;
    proposals: ReturnType<typeof createAssistantProposalService>;
    availability: () => unknown;
    requireProject: (id: string) => void;
  },
) {
  await app.register(async (routes) => {
    routes.addHook('preHandler', async (request) => {
      if (!input.auth.authenticate(request.cookies[SESSION_COOKIE_NAME]))
        throw new AppError('UNAUTHORIZED', '需要管理员认证', 401);
    });
    routes.get('/api/assistant/status', async () => input.availability());
    routes.get('/api/assistant/fields', async () => facts({ kind: 'global' }));
    routes.get<{ Params: { projectId: string } }>(
      '/api/projects/:projectId/assistant-fields',
      async (request) => {
        input.requireProject(request.params.projectId);
        return facts({ kind: 'project', projectId: request.params.projectId });
      },
    );
    routes.get('/api/assistant/global', async () => ({ task: input.global.current() }));
    routes.post('/api/assistant/global', async (request, reply) =>
      reply.status(202).send({ task: input.global.start(body(request.body)) }),
    );
    routes.delete<{ Params: { id: string } }>('/api/assistant/global/:id', async (request) => ({
      task: input.global.stop(request.params.id),
    }));
    routes.post<{ Params: { id: string } }>(
      '/api/assistant/global/:id/reply',
      async (request, reply) =>
        reply.status(202).send({ task: input.global.reply(request.params.id, body(request.body)) }),
    );
    routes.get<{ Params: { id: string } }>(
      '/api/assistant/attachments/:id',
      async (request, reply) => {
        const result = input.global.attachment(request.params.id);
        return reply
          .header('cache-control', 'private, no-store')
          .header('x-content-type-options', 'nosniff')
          .header('content-security-policy', "default-src 'none'; sandbox")
          .type(result.metadata.mimeType)
          .send(result.bytes);
      },
    );
    routes.post<{ Params: { id: string } }>(
      '/api/assistant/global/:id/proposal',
      async (request) => {
        const value = body(request.body);
        checkRevision(value, { kind: 'global' });
        return {
          task: input.global.propose(request.params.id, value.proposal, value.revision as string),
        };
      },
    );
    routes.post<{ Params: { id: string; proposalId: string } }>(
      '/api/assistant/global/:id/proposals/:proposalId/save',
      async (request) => {
        if (Object.keys(body(request.body)).length)
          throw new AppError('ASSISTANT_SAVE_INVALID', '保存不接受其他参数', 400);
        const before = input.proposals.revision({ kind: 'global' });
        const task = input.global.saveProposal(request.params.id, request.params.proposalId);
        if (before !== input.proposals.revision({ kind: 'global' }) && task?.proposal)
          input.proposals.deploymentChanged(task.proposal.changes);
        return { task };
      },
    );
    routes.post<{ Params: { projectId: string; id: string } }>(
      '/api/projects/:projectId/environment-generation/:id/proposal',
      async (request) => {
        input.requireProject(request.params.projectId);
        const value = body(request.body);
        checkRevision(value, { kind: 'project', projectId: request.params.projectId });
        return {
          task: input.generation.propose(
            request.params.projectId,
            request.params.id,
            value.proposal,
            value.revision as string,
          ),
        };
      },
    );
    routes.post<{ Params: { projectId: string; id: string; proposalId: string } }>(
      '/api/projects/:projectId/environment-generation/:id/proposals/:proposalId/save',
      async (request) => {
        input.requireProject(request.params.projectId);
        if (Object.keys(body(request.body)).length)
          throw new AppError('ASSISTANT_SAVE_INVALID', '保存不接受其他参数', 400);
        return {
          task: input.generation.saveProposal(
            request.params.projectId,
            request.params.id,
            request.params.proposalId,
          ),
        };
      },
    );
  });
  function checkRevision(
    value: Record<string, unknown>,
    scope: import('../../shared/assistant.js').AssistantScope,
  ) {
    if (
      Object.keys(value).some((k) => !['revision', 'proposal'].includes(k)) ||
      typeof value.revision !== 'string' ||
      value.revision !== input.proposals.revision(scope)
    )
      throw new AppError(
        'ASSISTANT_PROPOSAL_STALE',
        '设置或资源已变化，请重新分析；输入尚未保存',
        409,
      );
  }
  function facts(scope: import('../../shared/assistant.js').AssistantScope) {
    const current = input.proposals.facts(scope);
    return {
      revision: input.proposals.revision(scope),
      values: Object.fromEntries(
        Object.keys(assistantFields(scope)).map((key) => [key, fieldValue(current, key) ?? null]),
      ),
    };
  }
}
function body(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value))
    throw new AppError('ASSISTANT_REQUEST_INVALID', '请求必须是对象', 400);
  return value as Record<string, unknown>;
}
