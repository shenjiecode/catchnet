import { displayUserTerms } from '../shared/assistant-presentation';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');
  if (init.body !== undefined) headers.set('content-type', 'application/json');

  const response = await fetch(url, { ...init, headers });
  const text = await response.text();
  let payload: unknown;
  if (text !== '') {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = undefined;
    }
  }

  if (!response.ok) {
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    if (
      response.status === 401 &&
      error?.code !== 'INVALID_CREDENTIALS' &&
      error?.code !== 'INVALID_CURRENT_PASSWORD'
    )
      window.dispatchEvent(new Event('catchnet:unauthorized'));
    const message = typeof error?.message === 'string' ? error.message : '请求失败';
    throw new ApiError(
      message,
      response.status,
      typeof error?.code === 'string' ? error.code : undefined,
    );
  }
  return payload as T;
}

export function toUserMessage(cause: unknown, fallback: string): string {
  return displayUserTerms(cause instanceof Error ? cause.message : fallback);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
