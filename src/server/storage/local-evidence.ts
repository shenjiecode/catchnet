import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type Database from 'better-sqlite3';
import type { ConfigurationStore } from '../configuration.js';
import type { ScopedSecretStore } from '../security/scoped-secret-store.js';
import {
  assertEvidenceName,
  createProjectRunWorkspaceStore,
  type RunWorkspaceStore,
} from '../runs/workspace.js';
import {
  contentTypeFor,
  createProjectOssAdapter,
  encodeStableEvidenceId,
  uploadEvidenceBody,
  type OssAdapter,
  type OssObject,
} from './oss.js';

const PREFIX = 'local-evidence:v1/projects/';
const MAX_BYTES = 32 * 1024 * 1024;
function hasControlChar(value: string) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
export class LocalEvidenceError extends Error {
  constructor(
    readonly code: 'unavailable' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'LocalEvidenceError';
  }
}

/** A Harness-owned immutable publication area within the existing per-test lifecycle. */
export class LocalEvidenceAdapter implements OssAdapter {
  readonly storageKind = 'local' as const;
  private readonly origin: string;
  constructor(
    private readonly workspaces: RunWorkspaceStore,
    private readonly projectId: string,
    origin?: string,
  ) {
    this.origin = '';
    if (origin) {
      const url = new URL(origin);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      )
        throw new Error('证据站点来源地址无效');
      this.origin = url.origin;
    }
  }
  isConfigured() {
    return true;
  }
  objectKey(runId: string, filename: string) {
    if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(runId))
      throw new LocalEvidenceError('invalid', '证据测试编号无效');
    assertEvidenceName(filename);
    if (Buffer.byteLength(filename, 'utf8') > 1024 || hasControlChar(filename))
      throw new LocalEvidenceError('invalid', '证据文件名无效');
    return `${PREFIX}${this.projectId}/runs/${runId}/${filename}`;
  }
  private parse(key: string) {
    const prefix = `${PREFIX}${this.projectId}/runs/`;
    if (!key.startsWith(prefix)) throw new LocalEvidenceError('invalid', '本机证据不属于当前项目');
    const rest = key.slice(prefix.length),
      slash = rest.indexOf('/');
    const runId = rest.slice(0, slash),
      filename = rest.slice(slash + 1);
    if (slash < 0 || this.objectKey(runId, filename) !== key)
      throw new LocalEvidenceError('invalid', '本机证据标识无效');
    return { runId, filename };
  }
  stableUrlForKey(key: string) {
    const { runId } = this.parse(key);
    return `${this.origin}/api/projects/${encodeURIComponent(this.projectId)}/runs/${runId}/evidence/${encodeStableEvidenceId(key)}`;
  }
  private file(directory: string, key: string) {
    return resolve(
      directory,
      'stored-evidence',
      `${createHash('sha256').update(key).digest('hex')}.bin`,
    );
  }
  async putObject(key: string, body: Buffer | Uint8Array | string) {
    const { runId } = this.parse(key),
      bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
    if (bytes.byteLength > MAX_BYTES)
      throw new LocalEvidenceError('invalid', '本机证据超过大小限制');
    const directory = this.workspaces.open(runId, 'running').runningDirectory;
    await directoryTree(directory, false);
    await directoryTree(resolve(directory, 'stored-evidence'), true);
    const path = this.file(directory, key);
    let created = false;
    try {
      const handle = await open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      created = true;
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (created) {
        await unlink(path).catch(() => undefined);
        throw new LocalEvidenceError('invalid', '本机证据写入失败');
      }
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw new LocalEvidenceError('invalid', '本机证据写入失败');
      if (!(await readSnapshot(path)).equals(bytes))
        throw new LocalEvidenceError('invalid', '已固化的本机证据不能覆盖');
    }
  }
  private async directory(runId: string) {
    for (const placement of ['completed', 'running'] as const) {
      const workspace = this.workspaces.open(runId, placement);
      const directory =
        placement === 'completed' ? workspace.completedDirectory : workspace.runningDirectory;
      try {
        await directoryTree(directory, false);
        return directory;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    throw new LocalEvidenceError('unavailable', '本机证据已不可用，可能已按保留期清理');
  }
  async getObject(key: string): Promise<OssObject> {
    const { runId, filename } = this.parse(key);
    for (let attempt = 0; attempt < 2; attempt++) {
      const directory = await this.directory(runId);
      try {
        await directoryTree(resolve(directory, 'stored-evidence'), false);
        const body = await readSnapshot(this.file(directory, key));
        return {
          key,
          body,
          contentType: contentTypeFor(filename),
          contentLength: body.byteLength,
          etag: createHash('sha256').update(body).digest('hex'),
        };
      } catch (error) {
        // Only retry a legitimate running→completed directory rename, never a missing snapshot.
        if (
          attempt === 0 &&
          (error as NodeJS.ErrnoException).code === 'ENOENT' &&
          !(await pathExists(directory))
        )
          continue;
        throw new LocalEvidenceError('invalid', '本机证据不存在、不可读或完整性异常');
      }
    }
    throw new LocalEvidenceError('unavailable', '本机证据已不可用');
  }
  async headObject(key: string) {
    const object = await this.getObject(key);
    return {
      key: object.key,
      contentType: object.contentType,
      contentLength: object.contentLength,
      etag: object.etag,
    };
  }
  async deleteObject(key: string) {
    const { runId } = this.parse(key);
    let directory: string;
    try {
      directory = await this.directory(runId);
    } catch (error) {
      if (error instanceof LocalEvidenceError && error.code === 'unavailable') return;
      throw error;
    }
    const path = this.file(directory, key);
    try {
      await directoryTree(resolve(directory, 'stored-evidence'), false);
      await readSnapshot(path);
      await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  async uploadFile(runId: string, filename: string, filePath: string) {
    const bytes = await readSnapshot(filePath);
    return uploadEvidenceBody(this, runId, filename, bytes);
  }
  async getEvidenceByStableId(id: string) {
    const key = Buffer.from(id, 'base64url').toString('utf8');
    if (encodeStableEvidenceId(key) !== id)
      throw new LocalEvidenceError('invalid', '本机证据标识无效');
    return this.getObject(key);
  }
  async checkConnectivity() {
    const started = Date.now();
    let path: string | undefined;
    try {
      await directoryTree(this.workspaces.root, true);
      path = resolve(this.workspaces.root, `.evidence-check-${randomBytes(12).toString('hex')}`);
      const handle = await open(path, 'wx', 0o600);
      try {
        await handle.writeFile('catchnet-local-evidence');
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (!(await readSnapshot(path)).equals(Buffer.from('catchnet-local-evidence')))
        throw new Error('check');
      await unlink(path);
      path = undefined;
      return {
        status: 'ok' as const,
        message: '本机证据存储可读写',
        checkedAt: new Date().toISOString(),
        latencyMs: Date.now() - started,
      };
    } catch {
      return {
        status: 'failed' as const,
        message: '本机证据目录不可读写',
        checkedAt: new Date().toISOString(),
        latencyMs: Date.now() - started,
      };
    } finally {
      if (path) await unlink(path).catch(() => undefined);
    }
  }
}

async function directoryTree(path: string, create: boolean) {
  let current: string = sep;
  for (const segment of resolve(path).split(sep).filter(Boolean)) {
    current = resolve(current, segment);
    if (create)
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new LocalEvidenceError('invalid', '本机证据目录不允许链接或非目录项');
  }
}
async function pathExists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
async function readSnapshot(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_BYTES)
      throw new LocalEvidenceError('invalid', '本机证据格式或大小无效');
    const buffer = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = await handle.read(buffer, size, buffer.length - size, size);
      if (!read.bytesRead) break;
      size += read.bytesRead;
    }
    if (size !== info.size) throw new LocalEvidenceError('invalid', '本机证据读取期间内容发生变化');
    return buffer.subarray(0, size);
  } finally {
    await handle.close();
  }
}
export function createProjectLocalEvidenceAdapter(
  database: Database.Database,
  projectId: string,
  reportRoot: string,
  origin?: string,
) {
  return new LocalEvidenceAdapter(
    createProjectRunWorkspaceStore(database, reportRoot, projectId),
    projectId,
    origin,
  );
}
export function createProjectEvidenceAdapter(
  database: Database.Database,
  projectId: string,
  configuration: ConfigurationStore,
  secrets: ScopedSecretStore,
  reportRoot: string,
  origin?: string,
): OssAdapter {
  const cloud = createProjectOssAdapter(database, projectId, configuration, secrets);
  return cloud.isConfigured()
    ? cloud
    : createProjectLocalEvidenceAdapter(database, projectId, reportRoot, origin);
}
