import { randomUUID } from 'node:crypto';
import { ConfigurationError } from '../configuration.js';
import type { ScopedSecretStore } from '../security/scoped-secret-store.js';
import {
  PREPARATION_ATTACHMENT_LIMIT,
  PREPARATION_ATTACHMENT_BYTES,
  PREPARATION_ATTACHMENT_TOTAL_BYTES,
  type PreparationAttachment,
} from '../../shared/preparation-attachments.js';

type StoredAttachment = { metadata: PreparationAttachment; data: string };

export function normalizePreparationAttachments(value: unknown): StoredAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > PREPARATION_ATTACHMENT_LIMIT)
    throw new ConfigurationError('每条消息最多添加 4 个附件');
  let total = 0;
  return value.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new ConfigurationError('附件格式无效');
    const item = raw as Record<string, unknown>;
    if (
      Object.keys(item).some((key) => !['name', 'data'].includes(key)) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      item.name.length > 180 ||
      /[\\/]/.test(item.name) ||
      [...item.name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
      typeof item.data !== 'string' ||
      item.data.length > Math.ceil(PREPARATION_ATTACHMENT_BYTES / 3) * 4 ||
      /[^A-Za-z0-9+/=]/.test(item.data)
    )
      throw new ConfigurationError('附件名称、内容或大小无效');
    const bytes = Buffer.from(item.data, 'base64');
    if (bytes.toString('base64') !== item.data) throw new ConfigurationError('附件编码无效');
    total += bytes.length;
    if (
      !bytes.length ||
      bytes.length > PREPARATION_ATTACHMENT_BYTES ||
      total > PREPARATION_ATTACHMENT_TOTAL_BYTES
    )
      throw new ConfigurationError('单个附件最多 2 MiB，每条消息合计最多 4 MiB');
    const extension = item.name.split('.').at(-1)?.toLowerCase();
    let mimeType: string;
    if (extension === 'png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
      mimeType = 'image/png';
    else if (
      ['jpg', 'jpeg'].includes(extension ?? '') &&
      bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
    )
      mimeType = 'image/jpeg';
    else if (
      extension === 'webp' &&
      bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.toString('ascii', 8, 12) === 'WEBP'
    )
      mimeType = 'image/webp';
    else if (['txt', 'md', 'log', 'json', 'yaml', 'yml', 'csv'].includes(extension ?? '')) {
      if (bytes.length > 128 * 1024) throw new ConfigurationError('文字附件最多 128 KiB');
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (text.includes('\0')) throw new Error();
      } catch {
        throw new ConfigurationError('文字附件必须为 UTF-8 文本');
      }
      mimeType = 'text/plain';
    } else
      throw new ConfigurationError(
        '仅支持 PNG/JPEG/WebP 图片及 TXT/Markdown/日志/JSON/YAML/CSV 文本；配置秘密请使用配置入口',
      );
    return {
      metadata: { id: randomUUID(), name: item.name.trim(), mimeType, byteSize: bytes.length },
      data: bytes.toString('base64'),
    };
  });
}

/** Payloads reuse encrypted scoped storage; ownership is the bounded preparation conversation. */
export function preparationAttachments(
  secrets: ScopedSecretStore,
  projectId: string,
  scope: 'preparation-attachments' | 'assistant-attachments' = 'preparation-attachments',
) {
  const store = secrets.resource(scope, projectId);
  const read = (): Record<string, string> => JSON.parse(store.get('content') ?? '{}');
  return {
    replace(added: StoredAttachment[], retainedIds: string[]) {
      if (!added.length && !store.has('content')) return;
      const retained = new Set(retainedIds);
      const values = Object.fromEntries(Object.entries(read()).filter(([id]) => retained.has(id)));
      for (const item of added) values[item.metadata.id] = item.data;
      if (Object.keys(values).length) store.set('content', JSON.stringify(values));
      else store.delete('content');
    },
    get(id: string): Buffer {
      const data = read()[id];
      if (!data) throw new ConfigurationError('对话附件不存在或已随历史轮次清理');
      return Buffer.from(data, 'base64');
    },
  };
}
