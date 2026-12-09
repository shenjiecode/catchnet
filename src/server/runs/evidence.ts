import { createHash, randomBytes } from 'node:crypto';
import { Type, type Static } from 'typebox';
import type { AgentToolResult, ToolDefinition } from '@earendil-works/pi-coding-agent';

import {
  screenshotInspectionLabel,
  type EvidenceReference,
  type ScreenshotInspection,
} from '../../shared/types.js';
import { createTextResult } from './agent-session.js';
import { redactSensitiveText } from './test-data.js';
import type { CommandRunResult } from './command-runner.js';
import type { OssAdapter } from '../storage/oss.js';
import { contentTypeFor, uploadEvidenceBody, OssError } from '../storage/oss.js';
import { RunWorkspace, isBrowserRecordName, type RunEvidenceFile } from './workspace.js';
import { readBrowserSnapshotText } from './browser-snapshot.js';

const MAX_REVIEW_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_UPLOAD_ATTEMPTS = 3;
const MAX_REVIEW_READ_ATTEMPTS = 3;
const DISCARDED_BROWSER_SNAPSHOT = '- note: browser snapshot discarded after capture failure\n';

export interface EvidenceUploadResult {
  references: EvidenceReference[];
  failures: EvidenceUploadFailure[];
  receipts: EvidenceUploadReceipt[];
}

export interface EvidenceUploadFailure {
  filename: string;
  message: string;
}

export interface EvidenceUploadReceipt {
  filename: string;
  attempt: number;
  maxAttempts: number;
  status: 'succeeded' | 'failed';
  failureKind?: OssError['failureKind'];
  retryScheduled: boolean;
}

export interface EvidenceCleanupResult {
  deleted: string[];
  failures: EvidenceUploadFailure[];
}

export interface RunEvidenceStore {
  list(): Promise<RunEvidenceFile[]>;
  upload(filename: string): Promise<EvidenceReference>;
  uploadAll(): Promise<EvidenceUploadResult>;
  read(filename: string): Promise<EvidenceReadResult>;
  readUploaded?(filename: string): Promise<EvidenceReadResult>;
  cleanupLocal(): Promise<void>;
  cleanupUploaded(): Promise<EvidenceCleanupResult>;
  readFailureCount?: () => number;
  recordReadFailure?: () => void;
  reviewReadCount?: () => number;
  recordReviewRead?: () => void;
  captureCommand(
    command: string,
    targetCommit: string,
    result: CommandRunResult | { error: string },
    secrets: readonly string[],
    execution?: Record<string, unknown>,
  ): Promise<string>;
  commandEvidenceIds(): string[];
  readCommandEvidence(filename: string): Promise<string>;
  registerSensitiveValue?(value: string): void;
  redactText?(value: string): string;
  identifySensitiveValue?(value: string): string;
  captureObservation?(targetCommit: string, observation: Record<string, unknown>): Promise<string>;
  allowBrowserRecords?(): void;
  browserEvidenceIds?(): string[];
  readBrowserEvidence?(filename: string): Promise<string>;
  captureScreenshot?(filename: string, inspection: ScreenshotInspection): Promise<void>;
  captureBrowserSnapshot?(filename: string): Promise<{
    filename: string;
    capturedSha256: string;
    status: 'sanitized-local';
    readTool: 'read_browser_evidence';
  }>;
}

export interface EvidenceReadResult {
  filename: string;
  body: Buffer;
  contentType: string;
  source: 'oss' | 'local';
  url: string | null;
  screenshotInspection?: ScreenshotInspection;
}

export function createRunEvidenceStore(
  workspace: RunWorkspace,
  oss?: OssAdapter,
  options: { reviewSecrets?: () => readonly string[] } = {},
): RunEvidenceStore {
  return new DefaultRunEvidenceStore(workspace, oss, options.reviewSecrets);
}

class DefaultRunEvidenceStore implements RunEvidenceStore {
  private readonly references = new Map<string, EvidenceReference>();
  private readFailures = 0;
  private reviewReads = 0;
  private readonly commandEvidence = new Map<string, { sha256: string; sizeBytes: number }>();
  private commandSequence = 0;
  private observationSequence = 0;
  private captureSequence = 0;
  private browserRecordsAllowed = false;
  private readonly runtimeSecrets = new Set<string>();
  private readonly credentialReferences = new Map<string, string>();
  private readonly screenshots = new Map<string, ScreenshotInspection>();
  private readonly snapshotHashes = new Map<string, string>();
  private readonly failedSnapshots = new Set<string>();
  private readonly uploadReceipts: EvidenceUploadReceipt[] = [];

  async captureBrowserSnapshot(filename: string) {
    if (!filename.startsWith('page-') || !isBrowserRecordName(filename))
      throw new Error('快照文件名无效');
    this.failedSnapshots.add(filename);
    try {
      const body = await this.workspace.readEvidence(filename);
      const known = this.snapshotHashes.get(filename);
      if (known) {
        if (createHash('sha256').update(body).digest('hex') !== known)
          throw new Error('快照文件内容已改变');
      } else {
        const snapshot = readBrowserSnapshotText(decodeBrowserRecord(body));
        for (const value of snapshot.fieldValues) this.registerSensitiveValue(value);
        const clean = this.redactText(snapshot.text);
        await this.workspace.replaceBrowserEvidence(filename, clean);
        this.snapshotHashes.set(filename, createHash('sha256').update(clean).digest('hex'));
      }
    } catch (error) {
      const reason =
        error instanceof Error &&
        [
          'Snapshot too large',
          'Invalid snapshot YAML',
          'Snapshot too deep',
          'Unsupported snapshot node',
          'Unsupported snapshot entry',
          'Unsupported snapshot value',
          'Unsupported field value',
          'Unsupported field child',
          'Unsupported field metadata',
          '快照文件内容已改变',
        ].includes(error.message)
          ? error.message
          : 'unknown';
      this.snapshotHashes.delete(filename);
      try {
        await this.workspace.replaceBrowserEvidence(filename, DISCARDED_BROWSER_SNAPSHOT);
      } catch {
        try {
          await this.workspace.removeBrowserEvidence(filename);
        } catch {
          throw new Error('浏览器快照采集失败且原始内容清理失败');
        }
      }
      throw new Error(`浏览器快照采集失败（${reason}），原始内容已丢弃`);
    }
    this.failedSnapshots.delete(filename);
    return {
      filename,
      capturedSha256: this.snapshotHashes.get(filename)!,
      status: 'sanitized-local' as const,
      readTool: 'read_browser_evidence' as const,
    };
  }

  async captureScreenshot(filename: string, inspection: ScreenshotInspection): Promise<void> {
    const body = await this.workspace.readEvidence(filename);
    if (
      !isRasterImage(body, contentTypeFor(filename)) ||
      createHash('sha256').update(body).digest('hex') !== inspection.sha256
    )
      throw new Error('截图采集字节校验失败');
    if (this.references.has(filename) || this.screenshots.has(filename))
      throw new Error('截图证据文件名不可重用');
    this.screenshots.set(filename, { ...inspection });
  }

  private screenshotFor(filename: string, body: Buffer): ScreenshotInspection | undefined {
    if (!contentTypeFor(filename).startsWith('image/')) return undefined;
    const sha256 = createHash('sha256').update(body).digest('hex');
    const inspection =
      this.screenshots.get(filename) ?? this.references.get(filename)?.screenshotInspection;
    if (inspection && inspection.sha256 !== sha256)
      throw new Error('截图内容已改变，检测标签不能复用');
    return inspection ?? { status: 'unknown', scope: 'page', sha256 };
  }

  registerSensitiveValue(value: string): void {
    if (value) this.runtimeSecrets.add(value);
  }

  identifySensitiveValue(value: string): string {
    this.registerSensitiveValue(value);
    let reference = this.credentialReferences.get(value);
    if (!reference) {
      reference = `credential-${randomBytes(16).toString('hex')}`;
      this.credentialReferences.set(value, reference);
    }
    return reference;
  }

  private secrets(): string[] {
    return [...this.reviewSecrets(), ...this.runtimeSecrets];
  }

  redactText(value: string): string {
    return redactCommandText(value, this.secrets(), Number.MAX_SAFE_INTEGER);
  }

  constructor(
    private readonly workspace: RunWorkspace,
    private readonly configuredOss?: OssAdapter,
    private readonly reviewSecrets: () => readonly string[] = () => [],
  ) {}

  private get oss(): OssAdapter {
    if (!this.configuredOss) throw new Error('OSS Adapter 不可用，证据仅保留在本地');
    return this.configuredOss;
  }

  async list(): Promise<RunEvidenceFile[]> {
    const files = await this.workspace.listEvidence();
    const byName = new Map(files.map((file) => [file.name, file]));
    for (const reference of this.references.values()) {
      if (!byName.has(reference.filename)) {
        byName.set(reference.filename, {
          name: reference.filename,
          path: '',
          sizeBytes: reference.sizeBytes,
        });
      }
    }
    for (const [name, captured] of this.commandEvidence) {
      if (!byName.has(name)) byName.set(name, { name, path: '', sizeBytes: captured.sizeBytes });
    }
    return [...byName.values()]
      .map((file) => ({
        ...file,
        screenshotInspection:
          this.screenshots.get(file.name) ?? this.references.get(file.name)?.screenshotInspection,
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async upload(filename: string): Promise<EvidenceReference> {
    const existing = this.references.get(filename);
    if (existing) return existing;
    if (
      !this.commandEvidence.has(filename) &&
      !isBrowserRecordName(filename) &&
      !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(contentTypeFor(filename))
    ) {
      throw new Error('未获准的文本或二进制证据不能上传；请使用 Harness 捕获的命令/MCP 记录或截图');
    }
    const files = await this.workspace.listEvidence();
    const file = files.find((item) => item.name === filename);
    if (!file) throw new Error(`证据文件不存在：${filename}`);
    let browserBody: Buffer | undefined;
    if (isBrowserRecordName(filename)) {
      if (this.failedSnapshots.has(filename)) throw new Error('快照采集失败，拒绝上传');
      if (filename.startsWith('page-') && !this.snapshotHashes.has(filename))
        await this.captureBrowserSnapshot(filename);
      const original = await this.workspace.readEvidence(filename);
      const capturedHash = this.snapshotHashes.get(filename);
      if (capturedHash && createHash('sha256').update(original).digest('hex') !== capturedHash)
        throw new Error('快照文件内容已改变');
      const text = decodeBrowserRecord(original);
      const clean = redactCommandText(text, this.secrets(), Number.MAX_SAFE_INTEGER);
      if (Buffer.byteLength(clean) > 1024 * 1024) throw new Error('脱敏浏览器记录超过大小限制');
      if (clean !== text) await this.workspace.replaceBrowserEvidence(filename, clean);
      if (capturedHash)
        this.snapshotHashes.set(filename, createHash('sha256').update(clean).digest('hex'));
      browserBody = Buffer.from(clean);
    }
    if (this.commandEvidence.has(filename)) {
      browserBody = await this.workspace.readEvidence(filename);
      this.assertCommandIntegrity(filename, browserBody);
    }
    if (!browserBody) {
      browserBody = await this.workspace.readEvidence(filename);
      if (!isRasterImage(browserBody, contentTypeFor(filename)))
        throw new Error('截图格式与文件名不符，拒绝上传');
    }
    const screenshotInspection = this.screenshotFor(filename, browserBody);
    const reference = await this.uploadBody(filename, browserBody);
    reference.screenshotInspection = screenshotInspection;
    this.references.set(filename, reference);
    return reference;
  }

  private async uploadBody(filename: string, body: Buffer): Promise<EvidenceReference> {
    const uploadedAt = new Date();
    for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt += 1) {
      try {
        const reference = await uploadEvidenceBody(
          this.oss,
          this.workspace.runId,
          filename,
          body,
          uploadedAt,
        );
        this.uploadReceipts.push({
          filename,
          attempt,
          maxAttempts: MAX_UPLOAD_ATTEMPTS,
          status: 'succeeded',
          retryScheduled: false,
        });
        return reference;
      } catch (error) {
        const failureKind = uploadFailureKind(error);
        const retryScheduled = attempt < MAX_UPLOAD_ATTEMPTS && isRetryableUploadFailure(error);
        this.uploadReceipts.push({
          filename,
          attempt,
          maxAttempts: MAX_UPLOAD_ATTEMPTS,
          status: 'failed',
          failureKind,
          retryScheduled,
        });
        if (!retryScheduled) throw error;
      }
    }
    throw new Error('Unreachable upload retry state');
  }

  async uploadAll(): Promise<EvidenceUploadResult> {
    const references: EvidenceReference[] = [];
    const failures: EvidenceUploadFailure[] = [];
    const receiptOffset = this.uploadReceipts.length;
    for (const file of await this.list()) {
      try {
        references.push(await this.upload(file.name));
      } catch (error) {
        failures.push({ filename: file.name, message: uploadFailureMessage(error) });
      }
    }
    return { references, failures, receipts: this.uploadReceipts.slice(receiptOffset) };
  }

  async read(filename: string): Promise<EvidenceReadResult> {
    try {
      const reference = this.references.get(filename);
      if (reference) {
        const object = await this.readUploadedObject(reference.objectKey);
        this.assertStoredIntegrity(reference, object.body);
        return {
          filename,
          body: object.body,
          contentType: object.contentType || reference.contentType,
          source: reference.storage === 'local' ? 'local' : 'oss',
          url: reference.url,
          screenshotInspection: this.screenshotFor(filename, object.body),
        };
      }
      const body = await this.workspace.readEvidence(filename);
      return {
        filename,
        body,
        contentType: contentTypeFor(filename),
        source: 'local',
        url: null,
        screenshotInspection: this.screenshotFor(filename, body),
      };
    } catch (error) {
      this.readFailures += 1;
      throw error;
    }
  }

  async readUploaded(filename: string): Promise<EvidenceReadResult> {
    const reference = this.references.get(filename);
    if (!reference) {
      this.readFailures += 1;
      throw new Error(`证据尚未成功上传：${filename}`);
    }
    try {
      const object = await this.readUploadedObject(reference.objectKey);
      this.assertStoredIntegrity(reference, object.body);
      return {
        filename,
        body: object.body,
        contentType: object.contentType || reference.contentType,
        source: reference.storage === 'local' ? 'local' : 'oss',
        url: reference.url,
        screenshotInspection: this.screenshotFor(filename, object.body),
      };
    } catch (error) {
      this.readFailures += 1;
      throw error;
    }
  }

  private assertStoredIntegrity(reference: EvidenceReference, body: Buffer) {
    if (
      reference.storage === 'local' &&
      (body.byteLength !== reference.sizeBytes ||
        createHash('sha256').update(body).digest('hex') !== reference.sha256)
    )
      throw new EvidenceIntegrityError('本机已存证据完整性校验失败');
  }

  private async readUploadedObject(key: string) {
    for (let attempt = 1; attempt <= MAX_REVIEW_READ_ATTEMPTS; attempt++) {
      try {
        return await this.oss.getObject(key);
      } catch (error) {
        if (
          attempt === MAX_REVIEW_READ_ATTEMPTS ||
          !(error instanceof OssError) ||
          error.code !== 'OSS_REQUEST_FAILED' ||
          !['timeout', 'connection'].includes(error.failureKind)
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 200));
      }
    }
    throw new Error('Unreachable evidence read retry state');
  }

  cleanupLocal(): Promise<void> {
    return this.workspace.removeEvidence();
  }

  async cleanupUploaded(): Promise<EvidenceCleanupResult> {
    const deleted: string[] = [];
    const failures: EvidenceUploadFailure[] = [];
    for (const [filename, reference] of this.references) {
      try {
        await this.oss.deleteObject(reference.objectKey);
        this.references.delete(filename);
        deleted.push(filename);
      } catch (error) {
        failures.push({ filename, message: safeMessage(error) });
      }
    }
    return { deleted, failures };
  }

  readFailureCount(): number {
    return this.readFailures;
  }

  recordReadFailure(): void {
    this.readFailures += 1;
  }

  reviewReadCount(): number {
    return this.reviewReads;
  }

  recordReviewRead(): void {
    this.reviewReads += 1;
  }

  async captureCommand(
    command: string,
    targetCommit: string,
    result: CommandRunResult | { error: string },
    secrets: readonly string[],
    execution?: Record<string, unknown>,
  ): Promise<string> {
    const clean = (value: string, limit?: number) =>
      redactCommandText(value, [...secrets, ...this.secrets()], limit);
    const content = `${JSON.stringify(
      {
        runId: this.workspace.runId,
        targetCommit,
        sequence: ++this.captureSequence,
        ...(execution ? { execution } : {}),
        command: clean(command, 16 * 1024),
        result:
          'error' in result
            ? { error: clean(result.error) }
            : {
                exitCode: result.exitCode,
                stdout: clean(result.stdout),
                stderr: clean(result.stderr),
              },
      },
      null,
      2,
    )}\n`;
    return this.writeCommandRecord(content, `command-${++this.commandSequence}.json`);
  }

  async captureObservation(
    targetCommit: string,
    observation: Record<string, unknown>,
  ): Promise<string> {
    const secrets = this.secrets();
    const sanitize = (value: unknown): unknown => {
      if (typeof value === 'string') return redactCommandText(value, secrets);
      if (Array.isArray(value)) return value.map(sanitize);
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value).map(([key, item]) => [key, sanitize(item)]),
        );
      return value;
    };
    const content = `${JSON.stringify({ runId: this.workspace.runId, targetCommit, sequence: ++this.captureSequence, observation: sanitize(observation) }, null, 2)}\n`;
    return this.writeCommandRecord(content, `operation-${++this.observationSequence}.json`);
  }

  private async writeCommandRecord(content: string, filename: string): Promise<string> {
    if (Buffer.byteLength(content) > 1024 * 1024) throw new Error('受控证据超过大小限制');
    await this.workspace.writeHarnessEvidence(filename, content);
    this.commandEvidence.set(filename, {
      sha256: createHash('sha256').update(content).digest('hex'),
      sizeBytes: Buffer.byteLength(content),
    });
    return filename;
  }

  allowBrowserRecords(): void {
    this.browserRecordsAllowed = true;
  }

  browserEvidenceIds(): string[] {
    return this.browserRecordsAllowed
      ? [...this.references.keys()].filter(isBrowserRecordName)
      : [];
  }

  async readBrowserEvidence(filename: string): Promise<string> {
    const reference = this.references.get(filename);
    if (!reference || !this.browserRecordsAllowed || !isBrowserRecordName(filename))
      throw new Error('不是本 Run 已上传的浏览器记录');
    const evidence = await this.readUploaded(filename);
    if (createHash('sha256').update(evidence.body).digest('hex') !== reference.sha256) {
      throw new EvidenceIntegrityError('浏览器记录内容已改变');
    }
    const text = decodeBrowserRecord(evidence.body);
    const clean = redactCommandText(text, this.secrets(), Number.MAX_SAFE_INTEGER);
    const bytes = Buffer.from(clean);
    const content =
      bytes.length <= 64 * 1024
        ? clean
        : `${bytes
            .subarray(0, 64 * 1024)
            .toString('utf8')
            .replace(/\uFFFD$/, '')}\n[browser evidence truncated]`;
    this.recordReviewRead();
    return JSON.stringify({ filename, url: reference.url, content });
  }

  commandEvidenceIds(): string[] {
    return [...this.commandEvidence.keys()];
  }

  private assertCommandIntegrity(filename: string, body: Buffer): void {
    const expected = this.commandEvidence.get(filename);
    if (
      !expected ||
      body.byteLength > 1024 * 1024 ||
      createHash('sha256').update(body).digest('hex') !== expected.sha256
    ) {
      throw new EvidenceIntegrityError('命令证据不属于本 Run 的 Harness 捕获记录或内容已改变');
    }
  }

  async readCommandEvidence(filename: string): Promise<string> {
    // Membership is checked before any path or OSS access. Other JSON/text is not readable.
    if (!this.commandEvidence.has(filename)) throw new Error('不是本 Run 的受控命令证据 ID');
    const evidence = await this.read(filename);
    this.assertCommandIntegrity(filename, evidence.body);
    this.recordReviewRead();
    return evidence.body.toString('utf8');
  }
}

function decodeBrowserRecord(body: Buffer): string {
  if (body.length > 1024 * 1024) throw new Error('浏览器记录超过读取大小限制');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  if (text.includes('\u0000')) throw new Error('浏览器记录不是有效文本');
  return text;
}

function isRasterImage(body: Buffer, contentType: string): boolean {
  if (contentType === 'image/png')
    return body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  if (contentType === 'image/jpeg') return body.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  if (contentType === 'image/gif')
    return ['GIF87a', 'GIF89a'].includes(body.subarray(0, 6).toString('ascii'));
  return (
    contentType === 'image/webp' &&
    body.subarray(0, 4).toString('ascii') === 'RIFF' &&
    body.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function invalidEvidenceRequest() {
  return createTextResult(
    '证据 ID 或读取工具不匹配；请使用 list_evidence_files 返回的 readTool 和 name。未读取证据正文。',
    {
      error: true,
      errorKind: 'invalid_evidence_request',
    },
  );
}

export function redactCommandText(
  value: string,
  secrets: readonly string[],
  limit = 64 * 1024,
): string {
  let text = value;
  const representations = secrets
    .filter(Boolean)
    .flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]);
  for (const secret of representations.sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join('[REDACTED]');
  }
  // Remove complete header/quoted credential values, not just the first word.
  text = text
    .replace(/((?:set-cookie|cookie|authorization)\s*["']?\s*[:=])[^\r\n]*/gi, '$1 [REDACTED]')
    .replace(
      /((?:password|passwd|token|secret|api[-_]?key)\s*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\r\n,;}]+)/gi,
      '$1[REDACTED]',
    );
  text = redactSensitiveText(text);
  const bytes = Buffer.from(text);
  return bytes.length <= limit
    ? text
    : `${bytes
        .subarray(0, limit)
        .toString('utf8')
        .replace(/\uFFFD$/, '')}\n[command evidence truncated]`;
}

export function createRunnerEvidenceTools(store: RunEvidenceStore): ToolDefinition[] {
  const filenameParameters = Type.Object({
    filename: Type.String({ description: 'evidence 目录中的相对文件名' }),
  });
  return [
    {
      name: 'list_evidence_files',
      label: '列出证据文件',
      description: '列出当前 Run evidence 目录中的普通文件，只返回相对文件名和大小。',
      parameters: Type.Object({}),
      execute: async (): Promise<AgentToolResult<Record<string, unknown>>> => {
        try {
          const files = await store.list();
          return createTextResult(
            JSON.stringify(
              files.map(({ name, sizeBytes, screenshotInspection }) => ({
                name,
                sizeBytes,
                screenshotInspection,
                ...(contentTypeFor(name).startsWith('image/')
                  ? {
                      screenshotLabel: screenshotInspectionLabel(
                        screenshotInspection ?? { status: 'unknown' },
                      ),
                    }
                  : {}),
              })),
            ),
          );
        } catch (error) {
          return createTextResult(safeMessage(error), { error: true });
        }
      },
    },
    {
      name: 'upload_evidence',
      label: '上传证据',
      description:
        '将当前 Run 的证据文件保存到配置的证据存储，并返回不含短期签名的稳定地址。MCP自动命名快照/日志由Harness在Runner结束后统一脱敏上传，当前只引用文件名。成功仅说明该存储已接收，不据此推断远程发布；不得把本地绝对路径写入报告。',
      parameters: filenameParameters,
      execute: async (
        _toolCallId: string,
        params: Static<typeof filenameParameters>,
      ): Promise<AgentToolResult<Record<string, unknown>>> => {
        try {
          if (isBrowserRecordName(params.filename)) {
            return createTextResult(
              '浏览器文本记录由 Harness 在 Runner 结束后统一脱敏上传；尚未确认保存成功，当前只引用已有文件名，不构造地址。',
              { status: 'deferred' },
            );
          }
          const reference = await store.upload(params.filename);
          return createTextResult(
            JSON.stringify({
              filename: reference.filename,
              url: reference.url,
              contentType: reference.contentType,
              sizeBytes: reference.sizeBytes,
            }),
          );
        } catch (error) {
          return createTextResult(safeMessage(error), { error: true });
        }
      },
    },
  ];
}

export interface EvidenceReadFailureDiagnostic {
  filename: string;
  kind: 'timeout' | 'authentication' | 'not-found' | 'connection' | 'unknown' | 'integrity';
  durationMs: number;
}

class EvidenceIntegrityError extends Error {}

function readFailureDiagnostic(
  filename: string,
  error: unknown,
  startedAt: number,
): EvidenceReadFailureDiagnostic {
  const kind =
    error instanceof EvidenceIntegrityError
      ? 'integrity'
      : error instanceof OssError &&
          ['timeout', 'authentication', 'not-found', 'connection'].includes(error.failureKind)
        ? error.failureKind
        : 'unknown';
  return {
    filename:
      /^(?:operation|command)-\d+\.json$/.test(filename) || isBrowserRecordName(filename)
        ? filename
        : '[known evidence]',
    kind,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

export function createReviewerEvidenceTools(
  store: RunEvidenceStore,
  canReadImage: () => Promise<boolean> = async () => true,
  onReadFailure: (diagnostic: EvidenceReadFailureDiagnostic) => void = () => {},
): ToolDefinition[] {
  const filenameParameters = Type.Object({
    filename: Type.String({ description: '已上传截图的相对文件名' }),
  });
  return [
    {
      name: 'list_evidence_files',
      label: '列出审核证据',
      description:
        '列出本 Run 图片、命令及已上传的MCP命名快照/日志，包含类型和对应读取工具；不读取任意文本或路径。',
      parameters: Type.Object({}),
      execute: async (): Promise<AgentToolResult<Record<string, unknown>>> => {
        try {
          const commandIds = store.commandEvidenceIds();
          const browserIds = store.browserEvidenceIds?.() ?? [];
          const files = (await store.list()).flatMap(
            ({ name, sizeBytes, screenshotInspection }) => {
              const kind = commandIds.includes(name)
                ? 'command'
                : browserIds.includes(name)
                  ? 'browser'
                  : contentTypeFor(name).startsWith('image/')
                    ? 'image'
                    : null;
              if (!kind) return [];
              const readTool =
                kind === 'command'
                  ? 'read_command_evidence'
                  : kind === 'browser'
                    ? 'read_browser_evidence'
                    : 'read_evidence_image';
              return [
                {
                  name,
                  sizeBytes,
                  kind,
                  readTool,
                  screenshotInspection,
                  ...(kind === 'image'
                    ? {
                        screenshotLabel: screenshotInspectionLabel(
                          screenshotInspection ?? { status: 'unknown' },
                        ),
                      }
                    : {}),
                },
              ];
            },
          );
          return createTextResult(JSON.stringify(files));
        } catch (error) {
          return createTextResult(safeMessage(error), { error: true });
        }
      },
    },
    {
      name: 'read_command_evidence',
      label: '读取受控命令结果',
      description:
        '按本 Run 的证据 ID 只读查询 Harness 捕获的命令结果、MCP 操作或场景进度记录；按 source、sequence 和时间区分来源与顺序。截断会标注，不执行命令，不读取任意文本、路径或其他 Session。',
      parameters: Type.Object({
        filename: Type.String({ description: 'list_evidence_files 返回的 command 证据 ID' }),
      }),
      execute: async (_toolCallId: string, params: { filename: string }) => {
        if (!store.commandEvidenceIds().includes(params.filename)) return invalidEvidenceRequest();
        const startedAt = Date.now();
        try {
          return createTextResult(await store.readCommandEvidence(params.filename));
        } catch (error) {
          store.recordReadFailure?.();
          const diagnostic = readFailureDiagnostic(params.filename, error, startedAt);
          onReadFailure(diagnostic);
          return createTextResult(
            '受控命令证据不可用或校验失败；请核对本 Run 的证据 ID，不能确认相关结果',
            { error: true, readFailure: diagnostic },
          );
        }
      },
    },
    {
      name: 'read_browser_evidence',
      label: '读取浏览器原始记录',
      description:
        '只读本 Run 已上传的MCP自动命名快照/控制台记录；校验上传内容、脱敏并明示截断。不执行浏览器操作，不接受自填正文或任意文本路径。结合实际操作核对前后状态，不以文件名判定业务成功。',
      parameters: Type.Object({
        filename: Type.String({
          description: 'list_evidence_files 中 readTool 为 read_browser_evidence 的 name',
        }),
      }),
      execute: async (_toolCallId: string, params: { filename: string }) => {
        if (!store.readBrowserEvidence || !store.browserEvidenceIds?.().includes(params.filename))
          return invalidEvidenceRequest();
        const startedAt = Date.now();
        try {
          return createTextResult(await store.readBrowserEvidence(params.filename));
        } catch (error) {
          store.recordReadFailure?.();
          const diagnostic = readFailureDiagnostic(params.filename, error, startedAt);
          onReadFailure(diagnostic);
          return createTextResult('浏览器原始记录不可用、内容无效或校验失败，不能确认相关结果', {
            error: true,
            readFailure: diagnostic,
          });
        }
      },
    },
    {
      name: 'read_evidence_image',
      label: '读取截图证据',
      description:
        '从当前 Run 的证据存储中读取一张截图供独立审核；不能执行命令、读取测试账号或读取其他路径。',
      parameters: filenameParameters,
      execute: async (
        _toolCallId: string,
        params: Static<typeof filenameParameters>,
      ): Promise<AgentToolResult<Record<string, unknown>>> => {
        try {
          const files = await store.list();
          if (
            !files.some(
              ({ name }) => name === params.filename && contentTypeFor(name).startsWith('image/'),
            )
          )
            return invalidEvidenceRequest();
          if (!(await canReadImage())) {
            return createTextResult(
              'Reviewer 图像输入能力不可用，未读取图片；不能确认相关视觉结果',
              { error: true },
            );
          }
          const evidence = store.readUploaded
            ? await store.readUploaded(params.filename)
            : await store.read(params.filename);
          if (!evidence.contentType.startsWith('image/')) {
            store.recordReadFailure?.();
            return createTextResult('该证据不是图片，Reviewer 只能通过此工具查看截图', {
              error: true,
            });
          }
          if (evidence.body.byteLength > MAX_REVIEW_IMAGE_BYTES) {
            store.recordReadFailure?.();
            return createTextResult('截图超过审核大小限制', { error: true });
          }
          store.recordReviewRead?.();
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  filename: evidence.filename,
                  contentType: evidence.contentType,
                  source: evidence.source,
                  stableUrl: evidence.url,
                  screenshotInspection: evidence.screenshotInspection,
                  screenshotLabel: screenshotInspectionLabel(
                    evidence.screenshotInspection ?? { status: 'unknown' },
                  ),
                }),
              },
              {
                type: 'image',
                data: evidence.body.toString('base64'),
                mimeType: evidence.contentType.split(';', 1)[0] ?? 'image/png',
              },
            ],
            details: { filename: evidence.filename, source: evidence.source },
          } as AgentToolResult<Record<string, unknown>>;
        } catch (error) {
          return createTextResult(safeMessage(error), { error: true });
        }
      },
    },
  ];
}

export function evidenceReferenceContext(references: readonly EvidenceReference[]): string {
  return JSON.stringify(
    references.map(
      ({ filename, url, contentType, sizeBytes, sha256, screenshotInspection, storage }) => ({
        storage: storage ?? 'oss',
        filename,
        url,
        contentType,
        sizeBytes,
        sha256,
        screenshotInspection,
      }),
    ),
  );
}

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : '证据操作失败';
}

function uploadFailureKind(error: unknown): OssError['failureKind'] {
  return error instanceof OssError ? error.failureKind : 'unknown';
}

function isRetryableUploadFailure(error: unknown): boolean {
  return (
    error instanceof OssError &&
    error.code === 'OSS_REQUEST_FAILED' &&
    ['timeout', 'connection', 'unknown'].includes(error.failureKind)
  );
}

function uploadFailureMessage(error: unknown): string {
  if (!(error instanceof OssError)) return '证据处理或上传失败';
  if (error.code !== 'OSS_REQUEST_FAILED') return '证据不满足上传条件';
  const messages: Record<OssError['failureKind'], string> = {
    timeout: 'OSS 上传超时',
    authentication: 'OSS 上传认证失败',
    'not-found': 'OSS 上传目标不存在',
    connection: 'OSS 上传连接失败',
    unknown: 'OSS 上传失败',
  };
  return messages[error.failureKind];
}
