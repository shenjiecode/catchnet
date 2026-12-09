import { useCallback, useEffect } from 'react';
import type { ModelProviderSource, ProviderModelInfo } from '../../shared/types';
import { requestJson, toUserMessage } from '../api';
import { useResource } from '../app/resource';

type SourceIdentity = Pick<ModelProviderSource, 'id' | 'provider' | 'baseUrl'>;
type Entry = SourceIdentity & { models: ProviderModelInfo[]; error?: string };
export function useSourceCatalogs(sources: readonly ModelProviderSource[]) {
  const key = JSON.stringify(
    sources.map(({ id, provider, baseUrl }) => ({ id, provider, baseUrl })),
  );
  const load = useCallback(
    async (signal: AbortSignal) => {
      const identities = JSON.parse(key) as SourceIdentity[];
      const entries = await Promise.all(
        identities.map(async (source) => {
          try {
            const result = await requestJson<{
              sourceId: string;
              provider: string;
              baseUrl: string;
              models: ProviderModelInfo[];
            }>(`/api/provider/sources/${encodeURIComponent(source.id)}/catalog`, { signal });
            if (
              result.sourceId !== source.id ||
              result.provider !== source.provider ||
              result.baseUrl !== source.baseUrl ||
              !Array.isArray(result.models)
            )
              throw new Error('服务设置已变化，请先保存服务后再读取候选模型');
            return [source.id, { ...source, models: result.models }] as const;
          } catch (cause) {
            return [
              source.id,
              { ...source, models: [], error: toUserMessage(cause, '候选模型目录读取失败') },
            ] as const;
          }
        }),
      );
      return { key, entries: Object.fromEntries(entries) as Record<string, Entry> };
    },
    [key],
  );
  const resource = useResource(`provider-source-catalogs:${key}`, load, (cause) =>
    toUserMessage(cause, '候选模型目录读取失败'),
  );
  const reload = resource.reload;
  useEffect(() => {
    window.addEventListener('catchnet:configuration-changed', reload);
    return () => window.removeEventListener('catchnet:configuration-changed', reload);
  }, [reload]);
  const entries = resource.value?.key === key ? resource.value.entries : {};
  return {
    loading: resource.loading,
    reload: resource.reload,
    forSource(source: ModelProviderSource) {
      const entry = entries[source.id];
      return entry && entry.provider === source.provider && entry.baseUrl === source.baseUrl
        ? entry
        : undefined;
    },
  };
}
