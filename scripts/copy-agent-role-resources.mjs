import { cp, lstat, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const resourceNames = [
  'common.md',
  'skills/plain-conversation/SKILL.md',
  'skills/document-writing/SKILL.md',
  'skills/visual-explanation/SKILL.md',
  'project-preparation-dialogue.md',
  'assistant-global.md',
  'main-planning.md',
  'code-understanding.md',
  'runner-execution.md',
  'reviewer-audit.md',
  'main-finalization.md',
  'scenario-initialization.md',
];
const source = resolve('resources/agent-roles');
const destination = resolve('dist/resources/agent-roles');

await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
for (const name of resourceNames) {
  const sourcePath = resolve(source, name);
  let parent = source;
  for (const part of name.split('/').slice(0, -1)) {
    parent = resolve(parent, part);
    if (!(await lstat(parent)).isDirectory())
      throw new Error(`invalid resource directory: ${name}`);
  }
  const metadata = await lstat(sourcePath);
  if (!metadata.isFile()) throw new Error(`agent role resource is not a regular file: ${name}`);
  const content = await readFile(sourcePath, 'utf8');
  if (content.trim() === '') throw new Error(`agent role resource is empty: ${name}`);
  await mkdir(dirname(resolve(destination, name)), { recursive: true });
  await cp(sourcePath, resolve(destination, name), {
    dereference: true,
    errorOnExist: true,
  });
}
