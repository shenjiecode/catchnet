import { useCallback, useEffect, useRef, useState } from 'react';
import type { AssistantScope } from '../../shared/assistant';
import {
  assistantFields,
  ASSISTANT_VALUE_LABELS,
  type AssistantValue,
} from '../../shared/assistant-fields';
import { ApiError, requestJson, toUserMessage } from '../api';
import { useNavigationBlocker } from '../app/navigation';
import { ConnectionResourcesSettings } from '../pages/ConnectionResourcesSettings';
import { SystemSettingsPage } from '../pages/SystemSettingsPage';
import { useResource } from '../app/resource';
import type { ConnectionResourcesResponse, ProjectDetailResponse } from '../project-types';
import { ProjectManagedFilesSettings } from '../pages/project/ProjectManagedFilesSettings';
import { AssistantConnectionSetup } from './AssistantConnectionSetup';
import { Button } from './Button';
import { Field, NumberInput, SelectBox } from './FormControls';
import { useAppMessage } from './AppMessageProvider';
import { useAppDialog } from './AppDialogProvider';
import {
  saveAssistantFields,
  saveAssistantOssCredentials,
  ASSISTANT_OSS_CREDENTIAL_FIELDS,
  type PreparedAssistantFieldSave,
} from './save-assistant-fields';

/** Only catalogue fields and existing owner components. The model cannot supply rendering/API code. */
export function AssistantFields({
  scope,
  fields,
  taskId,
  resourceId,
  disabled,
  onBusyChange,
  onDirtyChange,
  onSaved,
}: {
  scope: AssistantScope;
  fields: string[];
  taskId: string;
  resourceId?: string;
  disabled: boolean;
  onBusyChange?: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: () => void;
}) {
  const prefix =
    scope.kind === 'global'
      ? '/api/assistant/global'
      : `/api/projects/${scope.projectId}/environment-generation`;
  const factsUrl =
    scope.kind === 'global'
      ? '/api/assistant/fields'
      : `/api/projects/${scope.projectId}/assistant-fields`;
  const load = useCallback(
    (signal: AbortSignal) =>
      requestJson<{ revision: string; values: Record<string, unknown> }>(factsUrl, { signal }),
    [factsUrl],
  );
  const facts = useResource(`assistant-fields:${factsUrl}:${taskId}`, load, (c) =>
    toUserMessage(c, '无法读取当前设置'),
  );
  const catalogue = assistantFields(scope),
    keys = fields.filter((key) => Object.hasOwn(catalogue, key));
  const credentialFields =
    scope.kind === 'global' && fields.includes('oss-credentials')
      ? ASSISTANT_OSS_CREDENTIAL_FIELDS
      : [];
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, AssistantValue>>({}),
    [pending, setPending] = useState<PreparedAssistantFieldSave | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const notify = useAppMessage(),
    dialog = useAppDialog();
  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const dirty = Object.keys(edits).length > 0 || Object.values(credentials).some(Boolean);
  const dirtyReporter = useRef(onDirtyChange);
  dirtyReporter.current = onDirtyChange;
  useEffect(() => {
    dirtyReporter.current?.(dirty);
    return () => dirtyReporter.current?.(false);
  }, [dirty]);
  const currentValues = Object.fromEntries(keys.map((key) => [key, facts.value?.values[key]]));
  const values = Object.keys(edits).length ? edits : currentValues;
  const changes = Object.entries(values)
    .filter((entry): entry is [string, AssistantValue] => {
      const value = entry[1];
      return (
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (Array.isArray(value) && value.every((v) => typeof v === 'string'))
      );
    })
    .map(([field, value]) => ({ field, value }));
  const hasCredentials = Object.values(credentials).some(Boolean);
  const canSave =
    Boolean(facts.value) &&
    ((changes.length > 0 && changes.length === Object.keys(values).length) ||
      (!Object.keys(values).length && hasCredentials));
  useNavigationBlocker(
    busy
      ? () => false
      : dirty
        ? () => ({
            title: '离开未保存输入？',
            message: '这些设置尚未保存，离开将放弃输入。',
            confirmLabel: '离开',
            cancelLabel: '继续编辑',
            danger: true,
          })
        : null,
  );
  async function save() {
    if (disabled || busy || !facts.value || !canSave) return;
    setBusy(true);
    setError('');
    let configurationSaved = false,
      credentialSaved = false;
    try {
      if (changes.length) {
        const saved = await saveAssistantFields(
          `${prefix}/${taskId}`,
          facts.value.revision,
          changes,
          dialog.confirm,
          { pending, onPrepared: setPending },
        );
        if (!saved) return;
        configurationSaved = true;
        setEdits({});
        setPending(null);
      }
      // Secret values go only to existing Secret Store owners, never to a proposal or model.
      if (credentialFields.length)
        await saveAssistantOssCredentials(credentials, (key) => {
          credentialSaved = true;
          setCredentials((current) => ({ ...current, [key]: '' }));
        });
      facts.reload();
      notify.success('设置已保存');
      window.dispatchEvent(new CustomEvent('catchnet:configuration-changed', { detail: scope }));
      onSaved();
    } catch (cause) {
      if (
        configurationSaved ||
        credentialSaved ||
        (cause instanceof ApiError && cause.code === 'ASSISTANT_PROPOSAL_STALE')
      )
        facts.reload();
      const partial = configurationSaved || credentialSaved ? '部分设置已保存，其余输入保留。' : '';
      const message = partial + toUserMessage(cause, '保存未完成，输入已保留，请重试');
      setError(message);
      notify.error(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="assistant-fields" aria-label="助手请求的配置字段">
      {(keys.length > 0 || credentialFields.length > 0) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {facts.error && (
            <p role="alert">
              {facts.error}
              <Button type="button" variant="link" onClick={facts.reload}>
                重试
              </Button>
            </p>
          )}
          {keys.map((key) => {
            const field = catalogue[key],
              value = edits[key] ?? facts.value?.values[key];
            return (
              <Field key={key} label={field.label}>
                {field.kind === 'boolean' ? (
                  <input
                    type="checkbox"
                    checked={value === true}
                    disabled={disabled || busy || !facts.value}
                    onChange={(e) => setEdits({ ...edits, [key]: e.target.checked })}
                  />
                ) : field.kind === 'number' ? (
                  <NumberInput
                    ariaLabel={field.label}
                    value={typeof value === 'number' ? value : (field.min ?? 0)}
                    min={field.min}
                    max={field.max}
                    disabled={disabled || busy || !facts.value}
                    onChange={(v) => setEdits({ ...edits, [key]: v })}
                  />
                ) : field.kind === 'choice' ? (
                  <SelectBox
                    ariaLabel={field.label}
                    value={String(value ?? '')}
                    options={(field.options ?? []).map((v) => ({
                      value: v,
                      label: ASSISTANT_VALUE_LABELS[key]?.[v] ?? v,
                    }))}
                    disabled={disabled || busy || !facts.value}
                    onChange={(v) => setEdits({ ...edits, [key]: v })}
                  />
                ) : (
                  <textarea
                    rows={2}
                    maxLength={4096}
                    value={Array.isArray(value) ? value.join('\n') : String(value ?? '')}
                    disabled={disabled || busy || !facts.value}
                    onChange={(e) =>
                      setEdits({
                        ...edits,
                        [key]:
                          field.kind === 'lines'
                            ? e.target.value.split('\n').filter(Boolean)
                            : e.target.value,
                      })
                    }
                  />
                )}
              </Field>
            );
          })}
          {credentialFields.map(({ key, label }) => (
            <Field key={key} label={label}>
              <input
                type="password"
                autoComplete="new-password"
                value={credentials[key] ?? ''}
                disabled={disabled || busy}
                onChange={(e) =>
                  setCredentials((current) => ({ ...current, [key]: e.target.value }))
                }
              />
            </Field>
          ))}
          <Button type="submit" variant="primary" disabled={disabled || busy || !canSave}>
            {busy ? '保存中…' : dirty || credentialFields.length ? '保存设置' : '确认当前设置'}
          </Button>
        </form>
      )}
      {fields
        .filter(
          (key) =>
            !Object.hasOwn(catalogue, key) &&
            !(scope.kind === 'global' && key === 'oss-credentials'),
        )
        .map((key) => (
          <ControlledInput
            key={key}
            scope={scope}
            field={key}
            resourceId={resourceId}
            onBusyChange={onBusyChange}
            disabled={disabled || busy}
            onSaved={() => {
              facts.reload();
              onSaved();
            }}
          />
        ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function ControlledInput({
  scope,
  field,
  resourceId,
  disabled,
  onBusyChange,
  onSaved,
}: {
  scope: AssistantScope;
  field: string;
  resourceId?: string;
  disabled: boolean;
  onBusyChange?: (busy: boolean) => void;
  onSaved: () => void;
}) {
  if (scope.kind === 'global') {
    if (field === 'connect-ai') return <AssistantConnectionSetup />;
    if (field === 'github-credentials' || field === 'execution-servers')
      return (
        <ConnectionResourcesSettings
          kind={field === 'github-credentials' ? 'github' : 'servers'}
          embedded
          resourceId={resourceId}
          onBusyChange={onBusyChange}
          disabled={disabled}
          onSaved={onSaved}
        />
      );
    if (field === 'system-settings')
      return <SystemSettingsPage embedded disabled={disabled} onSaved={onSaved} />;
    return <p role="alert">不支持的受控字段</p>;
  }
  if (field === 'test-account')
    return <TestAccount projectId={scope.projectId} disabled={disabled} onSaved={onSaved} />;
  if (field === 'cleanup-token')
    return (
      <SecretInput
        label="清理接口 Token"
        endpoint={`/api/projects/${scope.projectId}/secrets/testDataCleanupToken`}
        disabled={disabled}
        onSaved={onSaved}
      />
    );
  if (field === 'configuration-files' || field === 'data-files')
    return (
      <FilesInput
        projectId={scope.projectId}
        data={field === 'data-files'}
        disabled={disabled}
        onSaved={onSaved}
      />
    );
  if (field === 'execution-server' || field === 'github-credential')
    return (
      <ResourceInput
        projectId={scope.projectId}
        server={field === 'execution-server'}
        disabled={disabled}
        onSaved={onSaved}
      />
    );
  return <p role="alert">不支持的受控字段</p>;
}
function SecretInput({
  label,
  endpoint,
  disabled,
  onSaved,
}: {
  label: string;
  endpoint: string;
  disabled: boolean;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const notify = useAppMessage();
  useNavigationBlocker(
    busy
      ? () => false
      : value
        ? () => ({
            title: '离开安全输入？',
            message: '尚未保存的凭据将丢失。',
            confirmLabel: '离开',
            danger: true,
          })
        : null,
  );
  async function save() {
    setBusy(true);
    setError('');
    try {
      await requestJson(endpoint, { method: 'PUT', body: JSON.stringify({ value }) });
      setValue('');
      notify.success(`${label}已保存；不代表连接可用`);
      onSaved();
    } catch (cause) {
      const m = toUserMessage(cause, '凭据保存失败');
      setError(m);
      notify.error(m);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label={label}>
        <input
          type="password"
          autoComplete="new-password"
          value={value}
          disabled={disabled || busy}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
      <p>只写入受控 Secret Store，不发送给 AI。</p>
      <Button type="submit" variant="secondary" disabled={disabled || busy || !value}>
        保存{label}
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
function TestAccount({
  projectId,
  disabled,
  onSaved,
}: {
  projectId: string;
  disabled: boolean;
  onSaved: () => void;
}) {
  const [username, setUsername] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const notify = useAppMessage();
  useNavigationBlocker(
    busy
      ? () => false
      : username || password
        ? () => ({
            title: '离开测试账号输入？',
            message: '尚未保存的账号信息将丢失。',
            confirmLabel: '离开',
            danger: true,
          })
        : null,
  );
  async function save() {
    setBusy(true);
    try {
      await requestJson(`/api/projects/${projectId}/test-account`, {
        method: 'PUT',
        body: JSON.stringify({ testUsername: username, testPassword: password }),
      });
      setUsername('');
      setPassword('');
      setError('');
      notify.success('测试账号已保存，尚未证明可登录');
      onSaved();
    } catch (cause) {
      const m = toUserMessage(cause, '测试账号保存失败');
      setError(m);
      notify.error(m);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="测试账号">
        <input
          type="password"
          autoComplete="new-password"
          value={username}
          disabled={disabled || busy}
          onChange={(e) => setUsername(e.target.value)}
        />
      </Field>
      <Field label="测试密码">
        <input
          type="password"
          autoComplete="new-password"
          value={password}
          disabled={disabled || busy}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <p>仅使用非生产测试身份，账号与密码一起安全保存；不会进入聊天。</p>
      <Button
        type="submit"
        variant="secondary"
        disabled={disabled || busy || !username || !password}
      >
        保存测试账号
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
function FilesInput({
  projectId,
  data,
  disabled,
  onSaved,
}: {
  projectId: string;
  data: boolean;
  disabled: boolean;
  onSaved: () => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      requestJson<ProjectDetailResponse>(`/api/projects/${projectId}`, { signal }),
    [projectId],
  );
  const resource = useResource(`assistant-files:${projectId}`, load, (c) =>
    toUserMessage(c, '文件元数据读取失败'),
  );
  if (!resource.value)
    return (
      <p role={resource.error ? 'alert' : 'status'}>{resource.error || '正在读取文件元数据…'}</p>
    );
  return (
    <ProjectManagedFilesSettings
      projectId={projectId}
      files={resource.value.managedFiles.filter((f) => (f.purpose === 'data') === data)}
      disabled={disabled}
      defaultPurpose={data ? 'data' : 'config'}
      title={data ? '测试数据文件' : '配置文件'}
      embedded
      onChanged={() => {
        resource.reload();
        onSaved();
      }}
    />
  );
}
function ResourceInput({
  projectId,
  server,
  disabled,
  onSaved,
}: {
  projectId: string;
  server: boolean;
  disabled: boolean;
  onSaved: () => void;
}) {
  const [value, setValue] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const notify = useAppMessage();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [detail, resources] = await Promise.all([
        requestJson<ProjectDetailResponse>(`/api/projects/${projectId}`, { signal }),
        requestJson<ConnectionResourcesResponse>('/api/connection-resources', { signal }),
      ]);
      return { detail, resources };
    },
    [projectId],
  );
  const resource = useResource(`assistant-resources:${projectId}`, load, (c) =>
    toUserMessage(c, '连接资源读取失败'),
  );
  useEffect(() => setValue(null), [server]);
  useNavigationBlocker(
    busy
      ? () => false
      : value !== null
        ? () => ({
            title: '离开资源选择？',
            message: '资源选择尚未保存。',
            confirmLabel: '离开',
            danger: true,
          })
        : null,
  );
  const options = server
    ? resource.value?.resources.executionServers
    : resource.value?.resources.githubCredentials;
  const key = server ? 'executionServerId' : 'githubCredentialId';
  async function save() {
    if (disabled || busy || value === null) return;
    setBusy(true);
    setError('');
    try {
      await requestJson(`/api/projects/${projectId}/resources`, {
        method: 'PUT',
        body: JSON.stringify({ [key]: value || null }),
      });
      setValue(null);
      resource.reload();
      notify.success('项目资源绑定已保存');
      onSaved();
    } catch (c) {
      const m = toUserMessage(c, '资源绑定失败');
      setError(m);
      notify.error(m);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <Field label={server ? '执行位置' : 'GitHub 凭据'}>
        <SelectBox
          ariaLabel={server ? '执行位置' : 'GitHub 凭据'}
          disabled={disabled || busy || !resource.value}
          value={value ?? resource.value?.detail.resources[key] ?? ''}
          options={[
            { value: '', label: server ? '罗网本机' : '不绑定共享凭据' },
            ...(options ?? []).map((r) => ({ value: r.id, label: r.name })),
          ]}
          onChange={setValue}
        />
      </Field>
      <Button
        type="button"
        variant="secondary"
        disabled={disabled || busy || value === null}
        onClick={() => void save()}
      >
        保存资源绑定
      </Button>
      {(error || resource.error) && <p role="alert">{error || resource.error}</p>}
    </div>
  );
}
