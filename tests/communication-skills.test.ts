import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'vitest';
import {
  COMMUNICATION_SKILL_IDS,
  createRoleInstructionLoader,
  loadGlobalAssistantInstructions,
  loadPreparationDialogueInstructions,
} from '../src/server/runs/role-instructions.js';

it('loads and pins all three bounded methods for assistants and four normal Session kinds', async () => {
  assert.deepEqual(COMMUNICATION_SKILL_IDS, [
    'plain-conversation',
    'document-writing',
    'visual-explanation',
  ]);
  const loader = createRoleInstructionLoader();
  const sets = await Promise.all([
    loadGlobalAssistantInstructions(),
    loadPreparationDialogueInstructions(),
    ...(['main-planning', 'runner-execution', 'reviewer-audit', 'main-finalization'] as const).map(
      (kind) => loader.load(kind, false),
    ),
  ]);
  for (const set of sets)
    for (const id of COMMUNICATION_SKILL_IDS) {
      const bytes = await readFile(`resources/agent-roles/skills/${id}/SKILL.md`, 'utf8');
      assert.equal(
        set.versions.find((v) => v.id === id)?.sha256,
        createHash('sha256').update(bytes).digest('hex'),
      );
      assert.ok(set.content.includes(`catchnet-role-id: ${id}; format-version: 1`));
    }
});

it('fails closed for a missing method and rejects a symlinked method directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'catchnet-communication-'));
  try {
    await cp(resolve('resources/agent-roles'), root, { recursive: true });
    const path = join(root, 'skills/plain-conversation/SKILL.md');
    await rm(path);
    await assert.rejects(
      () =>
        createRoleInstructionLoader({ resourceDirectory: root }).load('runner-execution', false),
      /plain-conversation/,
    );
    await writeFile(path, '<!-- catchnet-role-id: plain-conversation; format-version: 1 -->\n');
    const first = await createRoleInstructionLoader({ resourceDirectory: root }).load(
      'runner-execution',
      false,
    );
    await writeFile(
      path,
      '<!-- catchnet-role-id: plain-conversation; format-version: 1 -->\nrevision',
    );
    const second = await createRoleInstructionLoader({ resourceDirectory: root }).load(
      'runner-execution',
      false,
    );
    assert.notEqual(
      first.versions.find((v) => v.id === 'plain-conversation')?.sha256,
      second.versions.find((v) => v.id === 'plain-conversation')?.sha256,
    );
    if (process.platform !== 'win32') {
      await rm(join(root, 'skills/visual-explanation'), { recursive: true });
      await symlink(
        resolve('resources/agent-roles/skills/visual-explanation'),
        join(root, 'skills/visual-explanation'),
        'dir',
      );
      await assert.rejects(
        () =>
          createRoleInstructionLoader({ resourceDirectory: root }).load('main-finalization', false),
        /visual-explanation/,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
