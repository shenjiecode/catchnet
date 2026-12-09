import { strict as assert } from 'node:assert';
import { it, vi } from 'vitest';
import { environmentFixture } from './environment-fixture.js';
import { createGlobalAssistantService } from '../src/server/projects/global-assistant.js';
import { createEnvironmentGenerationService } from '../src/server/projects/environment-generation.js';
import { createAssistantProposalService } from '../src/server/projects/assistant-proposals.js';
import type { GitRepository } from '../src/server/repository/git-repository.js';

it('rejects model/source changes during source loading or Session creation before sending a prompt', async () => {
  const f = environmentFixture();
  const prompt = vi.fn(async () => undefined),
    dispose = vi.fn(),
    projectCreate = vi.fn(async () => ({ prompt, dispose }));
  const global = createGlobalAssistantService({
    ...f,
    proposals: createAssistantProposalService(f),
    cwd: '/repo',
    sessions: {
      async create() {
        f.deployment.updateHarness({ agents: { assistant: { thinking: 'low' } } });
        return { prompt, dispose };
      },
    },
  });
  const project = createEnvironmentGenerationService({
    ...f,
    repoRoot: '/repo',
    sessions: { create: projectCreate },
    async loadSource() {
      f.deployment.updateHarness({ agents: { assistant: { thinking: 'high' } } });
      return {
        commit: f.commit,
        repository: { directory: '/repo', listTree: async () => [] } as unknown as GitRepository,
      };
    },
  });
  try {
    global.start({ requirements: 'synthetic revision guard' });
    await vi.waitFor(() => assert.equal(global.current()?.status, 'failed'));
    assert.equal(prompt.mock.calls.length, 0);
    assert.equal(dispose.mock.calls.length, 1);
    project.start(f.project.projectId);
    await vi.waitFor(() => assert.equal(project.current(f.project.projectId)?.status, 'failed'));
    assert.equal(projectCreate.mock.calls.length, 0);
    assert.match(project.current(f.project.projectId)?.error ?? '', /配置已变化/);
    assert.equal(prompt.mock.calls.length, 0);
  } finally {
    await global.close();
    await project.close();
    f.database.close();
  }
});
