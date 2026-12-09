import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ASSISTANT_SETUP_COPY, assistantConfig } from '../../shared/assistant';
import type {
  AgentConfig,
  HarnessConfig,
  ModelProviderSource,
  ProviderInfo,
  ProviderModelInfo,
  SecretMetadata,
  ThinkingLevel,
} from '../../shared/types';
import { ApiError, requestJson, toUserMessage } from '../api';
import { useSourceCatalogs } from './useSourceCatalogs';
import { AppLink, useNavigationBlocker } from '../app/navigation';
import { useResource } from '../app/resource';
import { AsyncRegion } from './AsyncRegion';
import { useAppDialog } from './AppDialogProvider';
import { useAppMessage } from './AppMessageProvider';
import { Button } from './Button';
import { ComboBox, Field, SelectBox } from './FormControls';

type Deployment = { configuration: HarnessConfig; providerSecrets: Record<string, SecretMetadata> };
const thinkingOrder: ThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
function bestThinking(model: ProviderModelInfo): ThinkingLevel {
  return thinkingOrder.filter((level) => model.thinkingLevels.includes(level)).at(-1) ?? 'off';
}

/** Fixed, model-free setup: only the missing connection/model, never the full settings page. */
export function AssistantConnectionSetup() {
  const notify = useAppMessage(),
    dialog = useAppDialog();
  const load = useCallback(async (signal: AbortSignal) => {
    const [deployment, workspace, catalog] = await Promise.all([
      requestJson<Deployment>('/api/deployment', { signal }),
      requestJson<{ activeRuns: unknown[] }>('/api/workspace', { signal }),
      requestJson<{ providers: ProviderInfo[] }>('/api/provider/providers', { signal }),
    ]);
    return { deployment, workspace, catalog };
  }, []);
  const resource = useResource('assistant-connection', load, (cause) =>
    toUserMessage(cause, '无法读取模型服务'),
  );
  const [snapshot, setPendingSnapshot] = useState<{
    basedOn: typeof resource.value;
    deployment: Deployment;
  } | null>(null);
  const setSnapshot = (deployment: Deployment) =>
    setPendingSnapshot({ basedOn: resource.value, deployment });
  const [sourceId, setSourceId] = useState<string | null>(null),
    [newService, setNewService] = useState(false);
  const [newSource, setNewSource] = useState<ModelProviderSource>(() => ({
    id: `source-${crypto.randomUUID()}`,
    name: '',
    provider: '',
    baseUrl: '',
    verifiedAt: null,
    models: [],
  }));
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [agentDraft, setAgentDraft] = useState<AgentConfig | null>(null);
  const errorFocus = useRef<HTMLParagraphElement>(null);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [verifiedSelection, setVerifiedSelection] = useState('');
  const [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    if (error) errorFocus.current?.focus();
  }, [error]);
  useNavigationBlocker(
    useCallback(
      () =>
        busy
          ? false
          : dirty
            ? {
                title: '放弃未确认的设置？',
                message: '模型选择或凭据尚未保存，离开后这些输入将丢失。',
                confirmLabel: '放弃修改',
                cancelLabel: '继续编辑',
                danger: true,
              }
            : null,
      [busy, dirty],
    ),
  );
  const data =
    snapshot?.basedOn === resource.value ? snapshot?.deployment : resource.value?.deployment;
  const config = data?.configuration;
  const sources = config?.modelProviders ?? [];
  const hasCredential = (id: string) => Boolean(data?.providerSecrets?.[id]?.configured);
  const creating = newService || sources.length === 0;
  const existingSource =
    sources.find((item) => item.id === sourceId) ??
    sources.find((item) => hasCredential(item.id)) ??
    sources[0];
  const source = creating ? newSource : existingSource;
  const agent =
    agentDraft ?? (config ? assistantConfig(config) : { model: '', thinking: 'max' as const });
  const catalogs = useSourceCatalogs(sources.filter((item) => hasCredential(item.id)));
  const catalog = source ? catalogs.forSource(source) : undefined;
  const models =
    source && hasCredential(source.id)
      ? (catalog?.models.length ? catalog.models : source.models).filter((model) => model.available)
      : [];
  const loadingCatalog = Boolean(
    source && !creating && hasCredential(source.id) && catalogs.loading && !models.length,
  );
  const selected = models.find(
    (model) =>
      model.id === agent.model && (!agent.providerSourceId || agent.providerSourceId === source.id),
  );
  const chooseModel = (model: ProviderModelInfo, from = source) => {
    if (!from) return;
    setSourceId(from.id);
    setNewService(false);
    setAgentDraft({ model: model.id, providerSourceId: from.id, thinking: bestThinking(model) });
    setDirty(true);
    setError('');
    setVerifiedSelection('');
  };
  const stage = !source?.provider
    ? 'service'
    : !hasCredential(source.id)
      ? 'credentials'
      : models.length === 0
        ? 'service'
        : 'model';
  const copy = ASSISTANT_SETUP_COPY[stage];
  const modelStep = models.length > 0;
  const locked = Boolean(resource.value?.workspace.activeRuns.length);
  const disabled = Boolean(busy) || locked;
  const main = config?.agents.main;
  const mainSource = sources.find((item) => item.id === (main?.providerSourceId || sources[0]?.id));
  const mainCatalog = mainSource ? catalogs.forSource(mainSource) : undefined;
  const mainModel =
    mainSource && hasCredential(mainSource.id)
      ? (mainCatalog?.models.length ? mainCatalog.models : mainSource.models).find(
          (model) => model.available && model.id === main?.model,
        )
      : undefined;
  const thinking =
    selected && selected.thinkingLevels.includes(agent.thinking)
      ? agent.thinking
      : selected
        ? bestThinking(selected)
        : 'max';

  async function connect() {
    if (!config || !source || !source.provider || disabled) return;
    const apiKey = credentials[source.id];
    if (!hasCredential(source.id) && !apiKey?.trim()) {
      setError('请在专用凭据输入框填写 API Key，不要发送到聊天。');
      return;
    }
    if (!creating && hasCredential(source.id) && !apiKey) {
      catalogs.reload();
      return;
    }
    setBusy('service');
    setError('');
    let saved = false;
    try {
      let next: Deployment = data!;
      if (!sources.some((item) => item.id === source.id)) {
        const response = await requestJson<{ configuration: HarnessConfig }>('/api/deployment', {
          method: 'PUT',
          body: JSON.stringify({ modelProviders: [...sources, source] }),
        });
        saved = true;
        next = { ...next, configuration: response.configuration };
        setSnapshot(next);
      }
      if (apiKey) {
        const response = await requestJson<{ configuration: HarnessConfig }>(
          `/api/provider/sources/${encodeURIComponent(source.id)}/secret`,
          { method: 'PUT', body: JSON.stringify({ value: apiKey }) },
        );
        next = {
          ...next,
          configuration: response.configuration,
          providerSecrets: {
            ...next.providerSecrets,
            [source.id]: { configured: true, masked: '••••' },
          },
        };
        setSnapshot(next);
        setCredentials((current) => ({ ...current, [source.id]: '' }));
      }
      setSourceId(source.id);
      setNewService(false);
      setEditingCredentials(false);
      setVerifiedSelection('');
      setDirty(Boolean(agentDraft));
      notify.success('模型服务与凭据已保存；现在可选择模型，尚未验证连接或发起 AI 调用');
      resource.reload();
      catalogs.reload();
      window.dispatchEvent(
        new CustomEvent('catchnet:configuration-changed', { detail: { kind: 'global' } }),
      );
    } catch (cause) {
      const message = `${saved ? '服务设置已保存，但凭据尚未完成保存。未保存的输入仍保留。' : ''}${toUserMessage(cause, '服务或凭据未保存，请重试')}`;
      setError(message);
      notify.error(message);
    } finally {
      setBusy('');
    }
  }
  async function verifySelected() {
    if (!source || !selected || disabled || credentials[source.id]) return;
    if (
      !(await dialog.confirm({
        title: `验证“${selected.name}”？`,
        message:
          '只向你选定的这个模型发送一次简短连接探测，最多 15 秒、不自动重试，可能产生费用。不会保存待确认的助手模型选择，也不启动分析或测试。',
        confirmLabel: '验证所选模型',
      }))
    )
      return;
    setBusy('verify');
    setError('');
    setVerifiedSelection('');
    try {
      const response = await requestJson<{ configuration: HarnessConfig }>(
        `/api/provider/sources/${encodeURIComponent(source.id)}/verify`,
        { method: 'POST', body: JSON.stringify({ modelId: selected.id }) },
      );
      setSnapshot({ ...data!, configuration: response.configuration });
      setVerifiedSelection(`${source.id}:${selected.id}`);
      notify.success('所选模型连接验证通过；尚未发起分析');
      resource.reload();
    } catch (cause) {
      const message = toUserMessage(cause, '所选模型验证失败；模型选择仍保留');
      setError(message);
      notify.error(message);
      if (cause instanceof ApiError && cause.code === 'AUTHENTICATION_FAILED')
        setEditingCredentials(true);
    } finally {
      setBusy('');
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!modelStep) {
      await connect();
      return;
    }
    if (!selected || !source || disabled) return;
    setBusy('model');
    setError('');
    try {
      await requestJson('/api/deployment', {
        method: 'PUT',
        body: JSON.stringify({
          agents: { assistant: { model: selected.id, providerSourceId: source.id, thinking } },
        }),
      });
      setDirty(false);
      notify.success('助手模型已保存，可以开始对话；尚未发起 AI 分析');
      window.dispatchEvent(
        new CustomEvent('catchnet:configuration-changed', { detail: { kind: 'global' } }),
      );
    } catch (cause) {
      const message = toUserMessage(cause, '助手模型未保存，请重试');
      setError(message);
      notify.error(message);
    } finally {
      setBusy('');
    }
  }
  return (
    <section className="assistant-connection-setup" aria-label="助手连接引导">
      <div className="assistant-setup-toolbar">
        <span>开始前的小确认</span>
        <AppLink
          className="button button-link button-compact"
          to={{ name: 'global-settings', section: 'models' }}
        >
          手动设置 <span aria-hidden="true">↗</span>
        </AppLink>
      </div>
      <AsyncRegion
        loading={resource.loading && !resource.value}
        error={!resource.value ? resource.error : ''}
        onRetry={resource.reload}
      >
        {config && source && (
          <>
            <h3>
              {modelStep
                ? '选一个模型，就能开始对话'
                : !creating && hasCredential(source.id)
                  ? '继续选择助手模型'
                  : copy.title}
            </h3>
            <p>
              {modelStep
                ? '服务与凭据已保存。接下来选择罗网助手模型，不会改动测试团队。'
                : !creating && hasCredential(source.id)
                  ? '服务和凭据已保存，接下来读取内置候选目录，不会调用模型或验证账号。'
                  : `${copy.message}凭据单独加密保存，不会进入对话；测试团队可以稍后配置。`}
            </p>
            {locked && (
              <p role="status" className="notice notice-warning">
                测试正在执行，结束后才能修改模型设置。
              </p>
            )}
            {error && (
              <p ref={errorFocus} tabIndex={-1} role="alert" className="notice notice-error">
                {error}
              </p>
            )}
            <form className="assistant-setup-form" onSubmit={submit}>
              {sources.length > 1 && !creating ? (
                <Field label="使用哪个模型服务">
                  <SelectBox
                    ariaLabel="助手模型服务"
                    disabled={disabled}
                    value={source.id}
                    options={sources.map((item) => ({
                      value: item.id,
                      label: item.name || item.provider,
                    }))}
                    onChange={(id) => {
                      setSourceId(id);
                      setAgentDraft({ model: '', thinking: 'max' });
                      setDirty(true);
                    }}
                  />
                </Field>
              ) : (
                !creating && (
                  <p className="assistant-source-fact">
                    已有服务 <strong>{source.name || source.provider}</strong>
                  </p>
                )
              )}
              {creating && (
                <>
                  <Field label="你使用的 AI 服务">
                    <ComboBox
                      ariaLabel="助手 AI 服务"
                      value={newSource.provider}
                      disabled={disabled}
                      allowCustom={false}
                      options={(resource.value?.catalog.providers ?? []).map((item) => ({
                        value: item.id,
                        label: item.name,
                      }))}
                      onChange={(id) => {
                        const provider = resource.value?.catalog.providers.find(
                          (item) => item.id === id,
                        );
                        if (provider) {
                          setNewSource((current) => ({
                            ...current,
                            provider: id,
                            name: provider.name,
                            baseUrl: provider.baseUrl ?? '',
                          }));
                          setDirty(true);
                        }
                      }}
                    />
                  </Field>
                  <Field label="服务地址">
                    <input
                      aria-label="助手服务地址"
                      value={newSource.baseUrl}
                      placeholder="使用服务商提供的 API 地址"
                      disabled={disabled}
                      onChange={(event) => {
                        setNewSource((current) => ({ ...current, baseUrl: event.target.value }));
                        setDirty(true);
                      }}
                    />
                  </Field>
                </>
              )}
              {(!hasCredential(source.id) || editingCredentials) && (
                <Field label="API Key" hint="仅在此处填写，不要粘贴到聊天中。">
                  <input
                    type="password"
                    aria-label="助手服务 API Key"
                    autoComplete="new-password"
                    value={credentials[source.id] ?? ''}
                    disabled={disabled}
                    onChange={(event) => {
                      const value = event.target.value;
                      setCredentials((current) => ({ ...current, [source.id]: value }));
                      setDirty(true);
                    }}
                  />
                </Field>
              )}
              {hasCredential(source.id) && editingCredentials && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={disabled || !credentials[source.id]?.trim()}
                  onClick={() => void connect()}
                >
                  保存新凭据
                </Button>
              )}
              {hasCredential(source.id) && !editingCredentials && (
                <Button
                  type="button"
                  variant="link"
                  disabled={disabled}
                  onClick={() => setEditingCredentials(true)}
                >
                  更换服务凭据
                </Button>
              )}
              {loadingCatalog && <p role="status">正在读取内置候选模型目录，不会调用模型…</p>}
              {catalog?.error && !models.length && (
                <p role="alert" className="notice notice-error">
                  {catalog.error}
                </p>
              )}
              {modelStep && (
                <>
                  {mainModel && mainSource && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={disabled}
                      onClick={() => chooseModel(mainModel, mainSource)}
                    >
                      沿用测试组长的模型：{mainModel.name}
                    </Button>
                  )}
                  <Field label="罗网助手使用哪个模型">
                    <ComboBox
                      ariaLabel="罗网助手模型"
                      allowCustom={false}
                      disabled={disabled}
                      value={selected?.id ?? ''}
                      displayValue={selected?.name ?? ''}
                      placeholder="选择一个模型"
                      options={models.map((model) => ({
                        value: model.id,
                        label: model.name,
                        detail: model.input.includes('image') ? '可读文字和图片' : '可读文字',
                      }))}
                      onChange={(id) => {
                        const model = models.find((item) => item.id === id);
                        if (model) chooseModel(model);
                      }}
                    />
                  </Field>
                  <p className="assistant-catalog-note">
                    这是内置候选目录，账号是否可用需单独验证；读取目录不会调用模型。
                  </p>
                  {selected && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={disabled || Boolean(credentials[source.id])}
                      onClick={() => void verifySelected()}
                    >
                      {busy === 'verify' ? '正在验证所选模型…' : '验证所选模型（可选）'}
                    </Button>
                  )}
                  {verifiedSelection === `${source.id}:${selected?.id}` && (
                    <p role="status">这个模型的连接已验证，尚未发起分析。</p>
                  )}
                  {selected && (
                    <details className="assistant-setup-options">
                      <summary>更多选项</summary>
                      <Field label="思考等级">
                        <SelectBox
                          ariaLabel="罗网助手思考等级"
                          disabled={disabled || selected.thinkingLevels.length < 2}
                          value={thinking}
                          options={(selected.thinkingLevels.length
                            ? selected.thinkingLevels
                            : ['off']
                          ).map((level) => ({ value: level, label: level }))}
                          onChange={(value) => {
                            setAgentDraft({ ...agent, thinking: value as ThinkingLevel });
                            setDirty(true);
                          }}
                        />
                      </Field>
                    </details>
                  )}
                </>
              )}
              <div className="assistant-setup-confirm">
                <Button
                  type="submit"
                  variant="primary"
                  busy={Boolean(busy)}
                  disabled={
                    locked ||
                    loadingCatalog ||
                    Boolean(credentials[source.id] && modelStep) ||
                    (modelStep ? !selected : !source.provider)
                  }
                >
                  {busy
                    ? busy === 'verify'
                      ? '正在验证…'
                      : '正在保存…'
                    : modelStep
                      ? '确认，开始对话'
                      : loadingCatalog
                        ? '正在读取候选模型…'
                        : !creating && hasCredential(source.id)
                          ? '重新读取候选模型'
                          : '保存服务，选择模型'}
                </Button>
                <p>
                  {modelStep
                    ? '只保存这次选择，不会立即调用 AI；后续可随时更换。'
                    : '只保存服务与凭据、读取内置候选目录，不发起模型请求。'}
                </p>
              </div>
              {!creating && (
                <Button
                  type="button"
                  variant="link"
                  disabled={disabled}
                  onClick={() => {
                    setNewService(true);
                    setDirty(true);
                  }}
                >
                  使用其他模型服务
                </Button>
              )}
              {creating && sources.length > 0 && (
                <Button
                  type="button"
                  variant="link"
                  disabled={disabled}
                  onClick={() => setNewService(false)}
                >
                  返回已有模型服务
                </Button>
              )}
            </form>
          </>
        )}
      </AsyncRegion>
    </section>
  );
}
