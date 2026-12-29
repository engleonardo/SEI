const API_BASE = 'https://api.trello.com/1';

export type TrelloErrorCode =
  | 'not_configured'
  | 'auth'
  | 'permission'
  | 'not_found'
  | 'rate_limit'
  | 'network'
  | 'server'
  | 'validation'
  | 'unknown';

export class TrelloError extends Error {
  readonly code: TrelloErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(code: TrelloErrorCode, message: string, status?: number, retryAfterMs?: number) {
    super(message);
    this.name = 'TrelloError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface TrelloCredentials {
  key?: string;
  token?: string;
  /** Token OAuth 2.0 (Bearer). Quando presente, tem prioridade sobre key/token. */
  accessToken?: string;
}

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 20_000;

function sanitizeMessage(value: string): string {
  return value
    .replace(/key=[^&\s]+/gi, 'key=***')
    .replace(/token=[^&\s]+/gi, 'token=***')
    .slice(0, 300)
    .trim();
}

function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get('retry-after');
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function errorFromResponse(status: number, body: string, response: Response): TrelloError {
  const message = sanitizeMessage(body) || `Erro HTTP ${status} na API do Trello.`;
  if (status === 401 || status === 403) {
    return new TrelloError('auth', 'Credenciais do Trello inválidas ou sem permissão.', status);
  }
  if (status === 404) return new TrelloError('not_found', 'Item não encontrado no Trello.', status);
  if (status === 429) {
    return new TrelloError(
      'rate_limit',
      'Limite de requisições do Trello atingido. Tente novamente em alguns segundos.',
      status,
      retryAfterMs(response),
    );
  }
  if (status >= 500) return new TrelloError('server', 'Servidor do Trello indisponível.', status);
  if (status === 400 || status === 422) return new TrelloError('validation', message, status);
  return new TrelloError('unknown', message, status);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasCredentials(credentials: TrelloCredentials): boolean {
  return Boolean(credentials.accessToken || (credentials.key && credentials.token));
}

function authHeaders(credentials: TrelloCredentials): Record<string, string> {
  return credentials.accessToken ? { Authorization: `Bearer ${credentials.accessToken}` } : {};
}

export interface TrelloClientOptions {
  /** Chamado uma única vez em HTTP 401 com Bearer para renovar o token OAuth. */
  onUnauthorized?: () => Promise<boolean>;
}

export class TrelloClient {
  private readonly credentials: () => Promise<TrelloCredentials>;
  private readonly onUnauthorized?: () => Promise<boolean>;
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(credentials: () => Promise<TrelloCredentials>, options: TrelloClientOptions = {}) {
    this.credentials = credentials;
    this.onUnauthorized = options.onUnauthorized;
  }

  get<T>(path: string, params: QueryParams = {}): Promise<T> {
    const key = `${path}?${new URLSearchParams(
      Object.entries(params)
        .filter(([, value]) => value !== undefined && value !== null)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, value]) => [name, String(value)]),
    ).toString()}`;

    const pending = this.inFlight.get(key);
    if (pending) return pending as Promise<T>;

    const promise = this.request<T>('GET', path, params)
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return promise;
  }

  post<T>(path: string, body: QueryParams = {}): Promise<T> {
    return this.request<T>('POST', path, {}, body);
  }

  /**
   * Upload multipart (anexos). Não usa retry para não duplicar o arquivo no
   * Trello caso a resposta se perca (exceto um único retry após refresh OAuth
   * em resposta HTTP 401).
   */
  async postMultipart<T>(
    path: string,
    file: { bytes: Uint8Array; name: string; mimeType: string },
  ): Promise<T> {
    let credentials = await this.credentials();
    if (!hasCredentials(credentials)) {
      throw new TrelloError(
        'not_configured',
        'Entre com o Trello ou configure a APP-KEY e o TOKEN nas opções da extensão.',
      );
    }

    let authRetried = false;

    while (true) {
      const url = new URL(`${API_BASE}${path}`);
      if (!credentials.accessToken) {
        url.searchParams.set('key', credentials.key ?? '');
        url.searchParams.set('token', credentials.token ?? '');
      }

      const form = new FormData();
      form.append('file', new Blob([file.bytes as BlobPart], { type: file.mimeType }), file.name);
      form.append('name', file.name);
      form.append('mimeType', file.mimeType);

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60_000);
      try {
        const response = await fetch(url, {
          method: 'POST',
          body: form,
          headers: authHeaders(credentials),
          signal: controller.signal,
          credentials: 'omit',
        });
        if (response.ok) {
          const text = await response.text();
          return (text ? JSON.parse(text) : undefined) as T;
        }
        if (
          response.status === 401 &&
          credentials.accessToken &&
          !authRetried &&
          this.onUnauthorized
        ) {
          authRetried = true;
          clearTimeout(timeout);
          const refreshed = await this.onUnauthorized().catch(() => false);
          if (refreshed) {
            const next = await this.credentials();
            if (next.accessToken) {
              credentials = next;
              continue;
            }
          }
        }
        const text = await response.text().catch(() => '');
        throw errorFromResponse(response.status, text, response);
      } catch (error) {
        if (error instanceof TrelloError) throw error;
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw new TrelloError('network', 'Tempo esgotado ao enviar o arquivo.');
        }
        throw new TrelloError('network', 'Falha de rede ao enviar o arquivo.');
      } finally {
        clearTimeout(timeout);
      }
    }
  }

  put<T>(path: string, body: QueryParams = {}): Promise<T> {
    return this.request<T>('PUT', path, {}, body);
  }

  delete<T>(path: string, params: QueryParams = {}): Promise<T> {
    return this.request<T>('DELETE', path, params);
  }

  private async request<T>(
    method: HttpMethod,
    path: string,
    params: QueryParams = {},
    body?: QueryParams,
  ): Promise<T> {
    let credentials = await this.credentials();
    if (!hasCredentials(credentials)) {
      throw new TrelloError(
        'not_configured',
        'Entre com o Trello ou configure a APP-KEY e o TOKEN nas opções da extensão.',
      );
    }

    let lastError: TrelloError | null = null;
    let authRetried = false;
    // POST não é idempotente: repetir após timeout/5xx pode duplicar
    // comentários, checklists e cartões. Só repete quando o servidor recusou
    // explicitamente por rate limit.
    const canRetry = method !== 'POST';

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const url = new URL(`${API_BASE}${path}`);
      for (const [name, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      try {
        let response: Response;
        if (method === 'GET' || method === 'DELETE') {
          if (!credentials.accessToken) {
            url.searchParams.set('key', credentials.key ?? '');
            url.searchParams.set('token', credentials.token ?? '');
          }
          response = await fetch(url, {
            method,
            signal: controller.signal,
            credentials: 'omit',
            headers: authHeaders(credentials),
          });
        } else {
          const form = new URLSearchParams();
          for (const [name, value] of Object.entries(body ?? {})) {
            if (value !== undefined && value !== null) form.set(name, String(value));
          }
          if (!credentials.accessToken) {
            form.set('key', credentials.key ?? '');
            form.set('token', credentials.token ?? '');
          }
          response = await fetch(url, {
            method,
            body: form,
            signal: controller.signal,
            credentials: 'omit',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              ...authHeaders(credentials),
            },
          });
        }

        if (response.ok) {
          if (response.status === 204) return undefined as T;
          const text = await response.text();
          if (!text) return undefined as T;
          try {
            return JSON.parse(text) as T;
          } catch {
            return text as T;
          }
        }

        if (
          response.status === 401 &&
          credentials.accessToken &&
          !authRetried &&
          this.onUnauthorized
        ) {
          authRetried = true;
          clearTimeout(timeout);
          const refreshed = await this.onUnauthorized().catch(() => false);
          if (refreshed) {
            const next = await this.credentials();
            if (next.accessToken) {
              credentials = next;
              attempt -= 1;
              continue;
            }
          }
        }

        const text = await response.text().catch(() => '');
        const error = errorFromResponse(response.status, text, response);
        lastError = error;

        if (
          (error.code === 'rate_limit' || (error.code === 'server' && canRetry)) &&
          attempt < MAX_ATTEMPTS
        ) {
          const delay = error.retryAfterMs ?? Math.min(8_000, 2 ** (attempt - 1) * 1_000);
          await sleep(delay);
          continue;
        }

        throw error;
      } catch (error) {
        if (error instanceof TrelloError) throw error;

        if (error instanceof DOMException && error.name === 'AbortError') {
          lastError = new TrelloError('network', 'A requisição ao Trello excedeu o tempo limite.');
        } else {
          lastError = new TrelloError(
            'network',
            'Não foi possível conectar ao Trello. Verifique sua internet.',
          );
        }

        if (canRetry && attempt < MAX_ATTEMPTS) {
          await sleep(Math.min(8_000, 2 ** (attempt - 1) * 1_000));
          continue;
        }
        throw lastError;
      } finally {
        clearTimeout(timeout);
      }
    }

    throw lastError ?? new TrelloError('unknown', 'Falha inesperada ao falar com o Trello.');
  }
}
