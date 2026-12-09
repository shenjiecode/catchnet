import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

import { verifyExecutionServer } from './verify-execution-server';
import { requestJson, toUserMessage } from '../api';
import { useResource } from '../app/resource';
import { useNavigationBlocker } from '../app/navigation';
import { AsyncRegion } from '../components/AsyncRegion';
import { useAppDialog } from '../components/AppDialogProvider';
import { useAppMessage } from '../components/AppMessageProvider';
import { Field, NumberInput, SelectBox } from '../components/FormControls';
import { StatusLabel } from '../components/ui';
import type {
  ConnectionResourcesResponse,
  ExecutionServer,
  GithubCredential,
} from '../project-types';

type ServerDraft = {
  name: string;
  host: string;
  port: string;
  username: string;
  authType: 'password' | 'private-key';
  password: string;
  privateKey: string;
  privateKeyPassphrase: string;
  capacity: number;
};

const emptyServer: ServerDraft = {
  name: '',
  host: '',
  port: '22',
  username: '',
  authType: 'private-key',
  password: '',
  privateKey: '',
  privateKeyPassphrase: '',
  capacity: 1,
};

export function ConnectionResourcesSettings({
  kind,
  embedded = false,
  disabled = false,
  resourceId,
  onBusyChange,
  onSaved,
}: {
  kind: 'github' | 'servers';
  embedded?: boolean;
  disabled?: boolean;
  resourceId?: string;
  onBusyChange?: (busy: boolean) => void;
  onSaved?: () => void;
}) {
  const notify = useAppMessage();
  const { confirm } = useAppDialog();
  const load = useCallback(
    (signal: AbortSignal) =>
      requestJson<ConnectionResourcesResponse>('/api/connection-resources', { signal }),
    [],
  );
  const resource = useResource('connection-resources', load, (cause) =>
    toUserMessage(cause, '连接资源读取失败'),
  );
  const [tokenId, setTokenId] = useState<string | null>(null);
  const [tokenName, setTokenName] = useState('');
  const [tokenValue, setTokenValue] = useState('');
  const [serverId, setServerId] = useState<string | null>(null);
  const [server, setServer] = useState<ServerDraft>(emptyServer);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    onBusyChange?.(Boolean(busy));
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const [adding, setAdding] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [verification, setVerification] = useState<{
    id: string;
    message: string;
    failed?: boolean;
  } | null>(null);
  const credentials = (resource.value?.githubCredentials ?? []).filter(
    (item) => !resourceId || item.id === resourceId,
  );
  const servers = (resource.value?.executionServers ?? []).filter(
    (item) => !resourceId || item.id === resourceId,
  );
  const items = kind === 'github' ? credentials : servers;
  const showEditor =
    !embedded ||
    adding ||
    Boolean(kind === 'github' ? tokenId : serverId) ||
    Boolean(resource.value && !items.length && !savedId && !resourceId);

  const dirty =
    kind === 'github'
      ? Boolean(tokenId || tokenName || tokenValue)
      : Boolean(serverId || JSON.stringify(server) !== JSON.stringify(emptyServer));
  useNavigationBlocker(
    busy
      ? () => false
      : dirty
        ? () => ({
            title: '离开未保存的连接配置？',
            message: '尚未保存的输入将丢失。',
            confirmLabel: '离开',
            cancelLabel: '继续填写',
            danger: true,
          })
        : null,
  );

  async function perform<T>(
    label: string,
    operation: () => Promise<T>,
    clear: () => void,
    after?: (result: T) => Promise<void>,
    announceSaved = true,
  ) {
    if (disabled || busy) return;
    setBusy(label);
    try {
      const result = await operation();
      clear();
      setAdding(false);
      resource.reload();
      if (announceSaved) notify.success(`${label}完成`);
      onSaved?.();
      if (after) await after(result);
    } catch (cause) {
      notify.error(toUserMessage(cause, `${label}失败`));
    } finally {
      setBusy('');
    }
  }

  async function verify(item: ExecutionServer) {
    setBusy('验证服务器');
    try {
      const checked = await verifyExecutionServer(item, confirm, (message) =>
        setVerification({ id: item.id, message }),
      );
      if (!checked) {
        setVerification({
          id: item.id,
          message: '主机指纹与已记录值不同，连接已暂停，等待重新确认。',
        });
        notify.warning('主机指纹已变化，尚未继续连接');
        return;
      }
      setVerification({ id: item.id, message: '连接和执行能力验证通过，可以用于远程测试。' });
      resource.reload();
      notify.success('服务器验证通过');
      onSaved?.();
    } catch (cause) {
      const message = toUserMessage(cause, '服务器验证失败');
      setVerification({
        id: item.id,
        message: `服务器已保存，但验证失败：${message}`,
        failed: true,
      });
      notify.error(message);
    } finally {
      resource.reload();
      setBusy('');
    }
  }

  function editToken(item: GithubCredential) {
    setTokenId(item.id);
    setTokenName(item.name);
    setTokenValue('');
  }

  function editServer(item: ExecutionServer) {
    setServerId(item.id);
    setServer({
      name: item.name,
      host: item.host,
      port: String(item.port),
      username: item.username,
      authType: item.authType,
      password: '',
      privateKey: '',
      privateKeyPassphrase: '',
      capacity: item.capacity,
    });
  }

  return (
    <AsyncRegion
      loading={resource.loading && !resource.value}
      error={!resource.value ? resource.error : ''}
      onRetry={resource.reload}
    >
      <fieldset
        disabled={disabled || Boolean(busy)}
        className={`connection-settings-stack connection-resource-scope${embedded ? ' connection-settings-embedded' : ''}`}
      >
        {embedded && resourceId && resource.value && !items.length && (
          <p role="alert">指定资源已不存在，请重新分析后选择。</p>
        )}
        {kind === 'github' && (
          <ResourcePanel title="GitHub Token" embedded={embedded}>
            {showEditor && (
              <form
                className="form-grid resource-editor"
                onSubmit={(event: FormEvent) => {
                  event.preventDefault();
                  const editing = Boolean(tokenId);
                  void perform(
                    editing ? '更新 Token' : '新增 Token',
                    () =>
                      requestJson<{ credential: GithubCredential }>(
                        editing
                          ? `/api/connection-resources/github/${encodeURIComponent(tokenId!)}`
                          : '/api/connection-resources/github',
                        {
                          method: editing ? 'PUT' : 'POST',
                          body: JSON.stringify({
                            name: tokenName,
                            ...(!editing || tokenValue ? { token: tokenValue } : {}),
                          }),
                        },
                      ),
                    () => {
                      setTokenId(null);
                      setTokenName('');
                      setTokenValue('');
                    },
                    async (result) => {
                      setSavedId(result.credential.id);
                    },
                  );
                }}
              >
                <Field label="名称">
                  <input
                    required
                    maxLength={80}
                    value={tokenName}
                    onChange={(e) => setTokenName(e.target.value)}
                  />
                </Field>
                <Field label="Token">
                  <input
                    required={!tokenId}
                    type="password"
                    autoComplete="new-password"
                    placeholder={tokenId ? '已配置 · 留空保持原值' : '输入 Token'}
                    value={tokenValue}
                    onChange={(e) => setTokenValue(e.target.value)}
                  />
                </Field>
                <EditorActions
                  editing={Boolean(tokenId)}
                  saveLabel={embedded ? '保存 GitHub 凭据' : undefined}
                  busy={disabled || Boolean(busy)}
                  onCancel={() => {
                    setTokenId(null);
                    setTokenName('');
                    setTokenValue('');
                  }}
                />
              </form>
            )}

            <ResourceList empty="尚未保存 Token" count={credentials.length}>
              {credentials.map((item) => (
                <ResourceRow
                  key={item.id}
                  title={item.name}
                  status={item.configured ? 'success' : 'warning'}
                  statusLabel={item.configured ? '已安全保存' : '未配置'}
                >
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => editToken(item)}
                  >
                    编辑
                  </button>
                  <button
                    className="button button-danger"
                    type="button"
                    onClick={() =>
                      void (async () => {
                        if (
                          !(await confirm({
                            title: '删除 Token？',
                            message: `将删除“${item.name}”。已绑定项目会阻止删除。`,
                            confirmLabel: '确认删除',
                            danger: true,
                          }))
                        )
                          return;
                        await perform(
                          '删除 Token',
                          () =>
                            requestJson(
                              `/api/connection-resources/github/${encodeURIComponent(item.id)}`,
                              { method: 'DELETE' },
                            ),
                          () => {},
                        );
                      })()
                    }
                  >
                    删除
                  </button>
                </ResourceRow>
              ))}
            </ResourceList>
            {embedded && !showEditor && !resourceId && (
              <button
                type="button"
                className="button button-secondary"
                onClick={() => setAdding(true)}
              >
                新增 GitHub 凭据
              </button>
            )}
          </ResourcePanel>
        )}

        {kind === 'servers' && (
          <ResourcePanel title="执行服务器" embedded={embedded}>
            {showEditor && (
              <form
                className="form-grid resource-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  const editing = Boolean(serverId);
                  void perform(
                    editing ? '更新服务器' : '新增服务器',
                    () =>
                      requestJson<{ server: ExecutionServer }>(
                        editing
                          ? `/api/connection-resources/servers/${encodeURIComponent(serverId!)}`
                          : '/api/connection-resources/servers',
                        {
                          method: editing ? 'PUT' : 'POST',
                          body: JSON.stringify({
                            name: server.name,
                            host: server.host,
                            port: Number(server.port),
                            username: server.username,
                            authType: server.authType,
                            capacity: server.capacity,
                            ...(server.password ? { password: server.password } : {}),
                            ...(server.privateKey ? { privateKey: server.privateKey } : {}),
                            ...(server.privateKeyPassphrase
                              ? { privateKeyPassphrase: server.privateKeyPassphrase }
                              : {}),
                          }),
                        },
                      ),
                    () => {
                      setServerId(null);
                      setServer(emptyServer);
                    },
                    async (result) => {
                      setSavedId(result.server.id);
                      await verify(result.server);
                    },
                    false,
                  );
                }}
              >
                <Field label="名称">
                  <input
                    required
                    value={server.name}
                    onChange={(e) => setServer({ ...server, name: e.target.value })}
                  />
                </Field>
                <Field label="主机 / IP">
                  <input
                    required
                    value={server.host}
                    onChange={(e) => setServer({ ...server, host: e.target.value })}
                  />
                </Field>
                <Field label="SSH 端口">
                  <NumberInput
                    required
                    ariaLabel="SSH 端口"
                    min={1}
                    max={65535}
                    step={1}
                    value={Number(server.port)}
                    onChange={(value) => setServer({ ...server, port: String(value) })}
                  />
                </Field>
                <Field label="用户">
                  <input
                    required
                    value={server.username}
                    onChange={(e) => setServer({ ...server, username: e.target.value })}
                  />
                </Field>
                <Field
                  label="并发项目数"
                  hint="该服务器最多同时承担的项目执行任务数。构建、启动验证也占用名额；同项目仍串行，实际并发还受全局上限限制。"
                >
                  <NumberInput
                    ariaLabel="并发项目数"
                    min={1}
                    max={64}
                    step={1}
                    value={server.capacity}
                    onChange={(capacity) => setServer({ ...server, capacity })}
                  />
                </Field>
                <Field label="认证方式">
                  <SelectBox
                    ariaLabel="认证方式"
                    disabled={disabled || Boolean(busy)}
                    value={server.authType}
                    options={[
                      { value: 'private-key', label: 'SSH 私钥' },
                      { value: 'password', label: '密码' },
                    ]}
                    onChange={(value) =>
                      setServer({ ...server, authType: value as ServerDraft['authType'] })
                    }
                  />
                </Field>
                {server.authType === 'password' ? (
                  <Field label="密码">
                    <input
                      required={!serverId}
                      type="password"
                      autoComplete="new-password"
                      placeholder={serverId ? '已配置 · 留空保持原值' : ''}
                      value={server.password}
                      onChange={(e) => setServer({ ...server, password: e.target.value })}
                    />
                  </Field>
                ) : (
                  <>
                    <Field label="SSH 私钥">
                      <textarea
                        required={!serverId}
                        placeholder={
                          serverId ? '已配置 · 留空保持原值' : '-----BEGIN OPENSSH PRIVATE KEY-----'
                        }
                        value={server.privateKey}
                        onChange={(e) => setServer({ ...server, privateKey: e.target.value })}
                      />
                    </Field>
                    <Field label="私钥口令（选填）" hint="私钥文件本身的加密口令；私钥未加密时留空">
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={server.privateKeyPassphrase}
                        onChange={(e) =>
                          setServer({ ...server, privateKeyPassphrase: e.target.value })
                        }
                      />
                    </Field>
                  </>
                )}
                <EditorActions
                  editing={Boolean(serverId)}
                  saveLabel="保存并验证服务器"
                  busy={disabled || Boolean(busy)}
                  onCancel={() => {
                    setServerId(null);
                    setServer(emptyServer);
                  }}
                />
              </form>
            )}

            <ResourceList empty="尚未配置执行服务器" count={servers.length}>
              {servers.map((item) => (
                <ResourceRow
                  key={item.id}
                  title={item.name}
                  detail={`${item.username}@${item.host}:${item.port} · 最多并行 ${item.capacity} 个项目`}
                  status={
                    verification?.id === item.id && verification.failed
                      ? 'danger'
                      : item.healthStatus === 'ready'
                        ? 'success'
                        : ['changed', 'unavailable'].includes(item.healthStatus)
                          ? 'danger'
                          : 'warning'
                  }
                  statusLabel={
                    verification?.id === item.id && verification.failed
                      ? '验证失败'
                      : item.healthStatus === 'ready'
                        ? '已验证'
                        : item.healthStatus === 'changed'
                          ? '主机指纹已变化'
                          : item.healthStatus === 'unavailable'
                            ? '不可用'
                            : '待验证'
                  }
                >
                  {verification?.id === item.id && (
                    <p
                      className="resource-verification-status"
                      role={verification.failed ? 'alert' : 'status'}
                    >
                      {verification.message}
                    </p>
                  )}
                  <button
                    className={`button ${item.healthStatus === 'ready' ? 'button-secondary' : 'button-primary'}`}
                    type="button"
                    disabled={disabled || Boolean(busy) || !item.credentialConfigured}
                    onClick={() => void verify(item)}
                  >
                    {busy && verification?.id === item.id
                      ? '正在验证…'
                      : item.healthStatus === 'ready'
                        ? '重新验证'
                        : '验证并启用'}
                  </button>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => editServer(item)}
                  >
                    编辑
                  </button>
                  <button
                    className="button button-danger"
                    type="button"
                    onClick={() =>
                      void (async () => {
                        if (
                          !(await confirm({
                            title: '删除服务器？',
                            message: `将删除“${item.name}”。已绑定项目会阻止删除。`,
                            confirmLabel: '确认删除',
                            danger: true,
                          }))
                        )
                          return;
                        await perform(
                          '删除服务器',
                          () =>
                            requestJson(
                              `/api/connection-resources/servers/${encodeURIComponent(item.id)}`,
                              { method: 'DELETE' },
                            ),
                          () => {},
                        );
                      })()
                    }
                  >
                    删除
                  </button>
                </ResourceRow>
              ))}
            </ResourceList>
            {embedded && !showEditor && !resourceId && (
              <button
                type="button"
                className="button button-secondary"
                onClick={() => setAdding(true)}
              >
                新增执行服务器
              </button>
            )}
          </ResourcePanel>
        )}
      </fieldset>
    </AsyncRegion>
  );
}

function ResourcePanel({
  title,
  children,
  embedded,
}: {
  title: string;
  children: ReactNode;
  embedded?: boolean;
}) {
  if (embedded)
    return (
      <div className="assistant-resource-editor" aria-label={title}>
        {children}
      </div>
    );
  return (
    <section className="settings-panel resource-panel">
      <header>
        <h2>{title}</h2>
      </header>
      {children}
    </section>
  );
}
function ResourceList({
  empty,
  children,
  collapsed,
  count,
}: {
  empty: string;
  children: ReactNode;
  collapsed?: boolean;
  count?: number;
}) {
  const list = (
    <div className="resource-list">{children || <p className="muted-copy">{empty}</p>}</div>
  );
  if (collapsed)
    return count ? (
      <details className="assistant-existing-resources">
        <summary>已有资源（{count}）</summary>
        {list}
      </details>
    ) : null;
  return list;
}
function ResourceRow({
  title,
  detail,
  status,
  statusLabel,
  children,
}: {
  title: string;
  detail?: string;
  status: 'success' | 'warning' | 'danger';
  statusLabel: string;
  children: ReactNode;
}) {
  return (
    <article className="resource-row" data-status={status}>
      <div>
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
        <StatusLabel tone={status}>{statusLabel}</StatusLabel>
      </div>
      <div className="row-actions">{children}</div>
    </article>
  );
}
function EditorActions({
  editing,
  busy,
  saveLabel,
  onCancel,
}: {
  editing: boolean;
  busy: boolean;
  saveLabel?: string;
  onCancel: () => void;
}) {
  return (
    <div className="row-actions">
      <button
        className={`button${saveLabel ? ' button-primary' : ''}`}
        type="submit"
        disabled={busy}
      >
        {saveLabel ?? (editing ? '保存修改' : '新增')}
      </button>
      {editing && (
        <button className="button button-secondary" type="button" onClick={onCancel}>
          取消
        </button>
      )}
    </div>
  );
}
