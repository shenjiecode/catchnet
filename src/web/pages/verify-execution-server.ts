import type { ExecutionServer } from '../project-types';
import type { ConfirmOptions } from '../components/AppDialogProvider';
import { requestJson } from '../api';

/** Trust on first use; an existing pin can only change after explicit confirmation. */
export async function verifyExecutionServer(
  server: Pick<ExecutionServer, 'id' | 'name' | 'hostFingerprint' | 'revision'>,
  confirm: (options: ConfirmOptions) => Promise<boolean>,
  activity: (message: string) => void,
  request: typeof requestJson = requestJson,
): Promise<ExecutionServer | null> {
  const base = `/api/connection-resources/servers/${encodeURIComponent(server.id)}`;
  activity('正在读取 SSH 主机指纹');
  const scanned = await request<{
    fingerprint: string;
    trust: 'new' | 'matches' | 'changed';
    revision: number;
  }>(`${base}/fingerprint`, {
    method: 'POST',
    body: JSON.stringify({ revision: server.revision }),
  });
  if (
    !Number.isInteger(scanned.revision) ||
    scanned.revision !== server.revision ||
    !['new', 'matches', 'changed'].includes(scanned.trust)
  )
    throw new Error('服务器状态已变化或不完整，请刷新后重新验证');
  let revision = scanned.revision;
  if (scanned.trust !== 'matches') {
    if (scanned.trust === 'changed') {
      activity('主机指纹已变化，连接已暂停');
      if (
        !(await confirm({
          title: '主机指纹已变化',
          message: `${server.name} 的 SSH 身份与已记录值不同。可能是服务器重装或目标发生变化，请确认后再继续。\n当前指纹：${scanned.fingerprint}`,
          confirmLabel: '确认更换指纹并继续',
          danger: true,
        }))
      )
        return null;
    } else activity('首次连接，正在记录 SSH 主机指纹');
    const pinned = await request<{ server: ExecutionServer }>(`${base}/fingerprint`, {
      method: 'PUT',
      body: JSON.stringify({
        fingerprint: scanned.fingerprint,
        revision,
        trustOnFirstUse: scanned.trust === 'new',
      }),
    });
    revision = pinned.server.revision;
  }
  activity('正在检查 SSH、Docker 和 Compose');
  const checked = await request<{ server: ExecutionServer }>(`${base}/check`, {
    method: 'POST',
    body: JSON.stringify({ revision }),
  });
  if (checked.server.healthStatus !== 'ready' || !checked.server.remoteExecutionEnabled)
    throw new Error('服务器检查未通过，尚未启用远程执行');
  return checked.server;
}
