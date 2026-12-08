export type ApiErrorKind =
  | 'auth_redirect'
  | 'static_host'
  | 'warmup'
  | 'http_error'
  | 'invalid_json';

export class ApiFetchError extends Error {
  kind: ApiErrorKind;
  status: number;

  constructor(message: string, kind: ApiErrorKind, status = 0) {
    super(message);
    this.name = 'ApiFetchError';
    this.kind = kind;
    this.status = status;
  }
}

export function classifyHtmlResponse(
  html: string,
  status: number,
  responseUrl = ''
): { kind: ApiErrorKind; message: string } {
  const lower = html.toLowerCase();
  const urlLower = responseUrl.toLowerCase();

  if (
    lower.includes('__cookie_check') ||
    lower.includes('applet-auth-bridge') ||
    lower.includes('storageaccess') ||
    lower.includes('__aistudio_auth_token') ||
    urlLower.includes('__cookie_check') ||
    urlLower.includes('applet-auth-bridge')
  ) {
    return {
      kind: 'auth_redirect',
      message:
        'Preview session cookie expired or needs refresh. Click "Refresh Session" (or reload the page) to restore backend API access.',
    };
  }

  if (
    lower.includes('warmup') ||
    lower.includes('starting up') ||
    lower.includes('waking up')
  ) {
    return {
      kind: 'warmup',
      message:
        'Backend server is warming up. Please wait a second and try again.',
    };
  }

  if (lower.includes('<title>scoutsheet') || lower.includes('id="root"')) {
    return {
      kind: 'static_host',
      message:
        'This URL is serving static frontend files without the Node backend (/api/*). Open the live Dev Server preview or run "npm run dev".',
    };
  }

  return {
    kind: 'http_error',
    message: `Server returned HTML instead of JSON (HTTP ${status}). Try refreshing the page or restarting the server.`,
  };
}

export async function apiFetchJson<T>(
  input: string,
  init: RequestInit = {},
  retryOnWarmup = true
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const response = await fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });

  const rawText = await response.text();
  const trimmed = rawText.trimStart();

  if (trimmed.startsWith('<')) {
    const classified = classifyHtmlResponse(
      rawText,
      response.status,
      response.url
    );
    if (classified.kind === 'warmup' && retryOnWarmup) {
      await new Promise((resolve) => setTimeout(resolve, 1400));
      return apiFetchJson<T>(input, init, false);
    }
    throw new ApiFetchError(classified.message, classified.kind, response.status);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ApiFetchError(
      `Invalid JSON response from server (HTTP ${response.status}). Please retry.`,
      'invalid_json',
      response.status
    );
  }

  if (!response.ok) {
    const errorMsg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request failed (HTTP ${response.status})`;
    throw new ApiFetchError(errorMsg, 'http_error', response.status);
  }

  return parsed as T;
}
