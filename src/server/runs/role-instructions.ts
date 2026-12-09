import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_VERSION } from '../config.js';
import type { AgentSessionKind, RoleInstructionVersion } from './types.js';

const FORMAT_VERSION = '1';
const MAX_INSTRUCTION_BYTES = 256 * 1024;

const RESOURCE_FILES = {
  common: 'common.md',
  'plain-conversation': 'skills/plain-conversation/SKILL.md',
  'document-writing': 'skills/document-writing/SKILL.md',
  'visual-explanation': 'skills/visual-explanation/SKILL.md',
  'assistant-global': 'assistant-global.md',
  'project-preparation-dialogue': 'project-preparation-dialogue.md',
  'main-planning': 'main-planning.md',
  'code-understanding': 'code-understanding.md',
  'runner-execution': 'runner-execution.md',
  'reviewer-audit': 'reviewer-audit.md',
  'main-finalization': 'main-finalization.md',
  'scenario-initialization': 'scenario-initialization.md',
} as const;

type RoleInstructionId = keyof typeof RESOURCE_FILES;

export const COMMUNICATION_SKILL_IDS = [
  'plain-conversation',
  'document-writing',
  'visual-explanation',
] as const;

const SESSION_RESOURCE_IDS: Record<AgentSessionKind, readonly RoleInstructionId[]> = {
  'main-planning': ['common', 'main-planning', 'code-understanding'],
  'runner-execution': ['common', 'runner-execution'],
  'reviewer-audit': ['common', 'reviewer-audit'],
  'main-finalization': ['common', 'main-finalization'],
};

export interface LoadedRoleInstructions {
  content: string;
  versions: RoleInstructionVersion[];
}

export interface RoleInstructionLoader {
  load(kind: AgentSessionKind, initialization: boolean): Promise<LoadedRoleInstructions>;
}

export interface RoleInstructionLoaderOptions {
  resourceDirectory?: string;
  applicationVersion?: string;
}

export class RoleInstructionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleInstructionError';
  }
}

export function createRoleInstructionLoader(
  options: RoleInstructionLoaderOptions = {},
): RoleInstructionLoader {
  const resourceDirectory = options.resourceDirectory ?? defaultResourceDirectory();
  const applicationVersion = normalizedApplicationVersion(options.applicationVersion);
  return {
    async load(kind, initialization) {
      const ids = [
        ...SESSION_RESOURCE_IDS[kind],
        ...COMMUNICATION_SKILL_IDS,
        ...(initialization && (kind === 'main-planning' || kind === 'main-finalization')
          ? (['scenario-initialization'] as const)
          : []),
      ];
      const resources = await Promise.all(
        ids.map((id) => loadResource(resourceDirectory, id, applicationVersion)),
      );
      return {
        content: resources.map((resource) => resource.content).join('\n\n'),
        versions: resources.map(({ id, formatVersion, applicationVersion, sha256 }) => ({
          id,
          formatVersion,
          applicationVersion,
          sha256,
        })),
      };
    },
  };
}

export async function loadPreparationDialogueInstructions(): Promise<LoadedRoleInstructions> {
  const resources = await Promise.all(
    ['project-preparation-dialogue', 'code-understanding', ...COMMUNICATION_SKILL_IDS].map((id) =>
      loadResource(
        defaultResourceDirectory(),
        id as RoleInstructionId,
        normalizedApplicationVersion(undefined),
      ),
    ),
  );
  return {
    content: resources.map((r) => r.content).join('\n\n'),
    versions: resources.map(({ id, formatVersion, applicationVersion, sha256 }) => ({
      id,
      formatVersion,
      applicationVersion,
      sha256,
    })),
  };
}

export async function loadGlobalAssistantInstructions(): Promise<LoadedRoleInstructions> {
  const resources = await Promise.all(
    (['assistant-global', ...COMMUNICATION_SKILL_IDS] as const).map((id) =>
      loadResource(defaultResourceDirectory(), id, normalizedApplicationVersion(undefined)),
    ),
  );
  return {
    content: resources.map((r) => r.content).join('\n\n'),
    versions: resources.map(({ id, formatVersion, applicationVersion, sha256 }) => ({
      id,
      formatVersion,
      applicationVersion,
      sha256,
    })),
  };
}

async function loadResource(
  resourceDirectory: string,
  id: RoleInstructionId,
  applicationVersion: string,
): Promise<RoleInstructionVersion & { content: string }> {
  const filename = RESOURCE_FILES[id];
  const path = resolve(resourceDirectory, filename);
  try {
    let parent = resolve(resourceDirectory);
    for (const part of filename.split('/').slice(0, -1)) {
      parent = resolve(parent, part);
      if (!(await lstat(parent)).isDirectory()) throw new Error('invalid resource directory');
    }
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.size === 0 || metadata.size > MAX_INSTRUCTION_BYTES) {
      throw new Error('invalid resource');
    }
    const content = await readFile(path, 'utf8');
    if (content.trim() === '') throw new Error('empty resource');
    const expectedMarker = `catchnet-role-id: ${id}; format-version: ${FORMAT_VERSION}`;
    if (!content.includes(expectedMarker)) throw new Error('invalid marker');
    return {
      id,
      formatVersion: FORMAT_VERSION,
      applicationVersion,
      sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
      content: content.trim(),
    };
  } catch {
    throw new RoleInstructionError(`内置角色指令缺失、为空或格式错误：${id}`);
  }
}

function defaultResourceDirectory(): string {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const projectRoot = resolve(moduleDirectory, '../../..');
  const compiled = basename(resolve(moduleDirectory, '../..')) === 'dist';
  return compiled
    ? resolve(projectRoot, 'dist/resources/agent-roles')
    : resolve(projectRoot, 'resources/agent-roles');
}

function normalizedApplicationVersion(value: string | undefined): string {
  const version = value ?? process.env.CATCHNET_VERSION ?? DEFAULT_VERSION;
  return version.trim() === '' ? DEFAULT_VERSION : version.trim();
}
