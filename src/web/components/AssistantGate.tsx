import { useCallback, useEffect, type ReactNode } from 'react';
import { requestJson, toUserMessage } from '../api';
import { useResource } from '../app/resource';
import { AssistantConnectionSetup } from './AssistantConnectionSetup';
import { Button } from './Button';

export function AssistantGate({
  children,
  fallbackFooter,
}: {
  children: ReactNode;
  fallbackFooter?: ReactNode;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      requestJson<{ configured: boolean; message: string }>('/api/assistant/status', { signal }),
    [],
  );
  const status = useResource('assistant-availability', load, (cause) =>
    toUserMessage(cause, '无法读取助手配置'),
  );
  const reload = status.reload;
  useEffect(() => {
    window.addEventListener('catchnet:configuration-changed', reload);
    return () => window.removeEventListener('catchnet:configuration-changed', reload);
  }, [reload]);
  if (status.loading && !status.value) return <p role="status">正在读取助手配置…</p>;
  if (status.error && !status.value)
    return (
      <div role="alert">
        <p>{status.error}</p>
        <Button variant="secondary" onClick={status.reload}>
          重试读取配置
        </Button>
        <AssistantConnectionSetup />
      </div>
    );
  if (!status.value?.configured)
    return (
      <>
        <AssistantConnectionSetup />
        {fallbackFooter}
      </>
    );
  return <>{children}</>;
}
