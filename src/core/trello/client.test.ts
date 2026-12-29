import { afterEach, describe, expect, it, vi } from 'vitest';
import { TrelloClient, TrelloError } from './client';

const credentials = async () => ({ key: 'app-key', token: 'app-token' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TrelloClient', () => {
  it('envia credenciais e parâmetros no GET', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials);
    await client.get('/boards/1/lists', { fields: 'id,name' });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe('/1/boards/1/lists');
    expect(parsed.searchParams.get('key')).toBe('app-key');
    expect(parsed.searchParams.get('token')).toBe('app-token');
    expect(parsed.searchParams.get('fields')).toBe('id,name');
    expect(init.method).toBe('GET');
  });

  it('envia credenciais e corpo no POST sem expor token na URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"id":"card"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials);
    await client.post('/cards', { name: 'Teste', desc: 'linha 1\nlinha 2' });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).not.toContain('app-token');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('key')).toBe('app-key');
    expect(body.get('token')).toBe('app-token');
    expect(body.get('name')).toBe('Teste');
    expect(body.get('desc')).toBe('linha 1\nlinha 2');
  });

  it('usa Bearer no GET quando há accessToken, sem key/token na URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(async () => ({ accessToken: 'oauth-token' }));
    await client.get('/members/me', { fields: 'id' });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const parsed = new URL(String(url));
    expect(parsed.searchParams.get('key')).toBeNull();
    expect(parsed.searchParams.get('token')).toBeNull();
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer oauth-token');
  });

  it('usa Bearer no POST sem expor token no corpo', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"id":"card"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(async () => ({ accessToken: 'oauth-token' }));
    await client.post('/cards', { name: 'Teste' });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).not.toContain('oauth-token');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('key')).toBeNull();
    expect(body.get('token')).toBeNull();
    expect(body.get('name')).toBe('Teste');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer oauth-token');
  });

  it('mapeia 401 para erro de autenticação sem retry', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('invalid token', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials);
    await expect(client.get('/members/me')).rejects.toMatchObject({ code: 'auth' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('mapeia 400 para erro de validação', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('invalid value', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials);
    await expect(client.put('/cards/1', { name: '' })).rejects.toBeInstanceOf(TrelloError);
  });

  it('exige credenciais antes de chamar o fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(async () => ({ key: '', token: '' }));
    await expect(client.get('/boards')).rejects.toMatchObject({ code: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('coalesce GETs idênticos em voo', async () => {
    let resolveFetch: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchMock = vi.fn().mockReturnValue(pending);
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials);
    const first = client.get('/boards');
    const second = client.get('/boards');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    resolveFetch(new Response('{"ok":true}', { status: 200 }));
    await expect(Promise.all([first, second])).resolves.toEqual([{ ok: true }, { ok: true }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renova Bearer uma única vez em 401 e repete a requisição com novo token', async () => {
    let token = 'expired-token';
    const onUnauthorized = vi.fn(async () => {
      token = 'fresh-token';
      return true;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(async () => ({ accessToken: token }), { onUnauthorized });
    await expect(client.get('/members/me')).resolves.toEqual({ ok: true });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer expired-token',
    });
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer fresh-token',
    });
  });

  it('não entra em loop se o 401 persistir após renovar Bearer', async () => {
    const onUnauthorized = vi.fn(async () => true);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('still unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(async () => ({ accessToken: 'token' }), { onUnauthorized });
    await expect(client.get('/members/me')).rejects.toMatchObject({ code: 'auth' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('não repete em 401 quando onUnauthorized retorna false', async () => {
    const onUnauthorized = vi.fn(async () => false);
    const fetchMock = vi.fn().mockResolvedValue(new Response('unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(async () => ({ accessToken: 'expired' }), { onUnauthorized });
    await expect(client.get('/members/me')).rejects.toMatchObject({ code: 'auth' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('não chama onUnauthorized em 401 com key/token manual', async () => {
    const onUnauthorized = vi.fn(async () => true);
    const fetchMock = vi.fn().mockResolvedValue(new Response('unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials, { onUnauthorized });
    await expect(client.get('/members/me')).rejects.toMatchObject({ code: 'auth' });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renova Bearer uma única vez em 401 no postMultipart', async () => {
    let token = 'old';
    const onUnauthorized = vi.fn(async () => {
      token = 'new';
      return true;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"id":"att-1"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(async () => ({ accessToken: token }), { onUnauthorized });
    const result = await client.postMultipart('/cards/1/attachments', {
      bytes: new Uint8Array([1, 2, 3]),
      name: 'doc.pdf',
      mimeType: 'application/pdf',
    });

    expect(result).toEqual({ id: 'att-1' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer new',
    });
  });

  it('respeita limite de concorrência e executa prioridade high antes de low', async () => {
    const order: string[] = [];
    const resolvers: Array<() => void> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      order.push(path);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      return new Response('{"ok":true}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials, { maxConcurrent: 1, maxRequestsPerWindow: 20 });
    const p1 = client.get('/first', {}, 'normal');
    const pLow = client.get('/low', {}, 'low');
    const pHigh = client.get('/high', {}, 'high');

    await vi.waitFor(() => expect(order).toEqual(['/1/first']));
    resolvers.shift()?.();
    await vi.waitFor(() => expect(order).toEqual(['/1/first', '/1/high']));
    resolvers.shift()?.();
    await vi.waitFor(() => expect(order).toEqual(['/1/first', '/1/high', '/1/low']));
    resolvers.shift()?.();

    await Promise.all([p1, pLow, pHigh]);
  });

  it('aplica throttling pela janela deslizante', async () => {
    const times: number[] = [];
    const fetchMock = vi.fn(async () => {
      times.push(Date.now());
      return new Response('{"ok":true}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials, {
      maxConcurrent: 5,
      maxRequestsPerWindow: 2,
      windowMs: 120,
    });
    await Promise.all([client.get('/a'), client.get('/b'), client.get('/c')]);

    expect(times).toHaveLength(3);
    expect(times[2]! - times[0]!).toBeGreaterThanOrEqual(100);
  });

  it('propaga cooldown global após HTTP 429', async () => {
    const timestamps: number[] = [];
    let first = true;
    const fetchMock = vi.fn(async () => {
      timestamps.push(Date.now());
      if (first) {
        first = false;
        return new Response('rate limit', {
          status: 429,
          headers: { 'retry-after': '0.15' },
        });
      }
      return new Response('{"ok":true}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials, { maxConcurrent: 1 });
    const p1 = client.get('/one');
    const p2 = client.get('/two');
    await Promise.all([p1, p2]);

    expect(timestamps.length).toBeGreaterThanOrEqual(3);
    expect(timestamps[1]! - timestamps[0]!).toBeGreaterThanOrEqual(120);
  });

  it('fatia batchGet em grupos de até 10 URLs e preserva status mistos', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const parsed = new URL(String(input));
      expect(parsed.pathname).toBe('/1/batch');
      const urls = (parsed.searchParams.get('urls') ?? '').split(',');
      calls.push(String(urls.length));
      const payload = urls.map((url, idx) =>
        url.endsWith('missing') ? { 404: 'not found' } : { 200: { url, idx } },
      );
      return new Response(JSON.stringify(payload), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new TrelloClient(credentials);
    const urls = Array.from({ length: 12 }, (_, idx) =>
      idx === 3 ? '/cards/missing' : `/cards/c-${idx}`,
    );
    const results = await client.batchGet<{ url: string }>(urls);

    expect(calls).toEqual(['10', '2']);
    expect(results).toHaveLength(12);
    expect(results[0]).toEqual({ ok: true, status: 200, data: { url: '/cards/c-0', idx: 0 } });
    expect(results[3]).toEqual({ ok: false, status: 404, data: undefined });
    expect(results[11]).toEqual({ ok: true, status: 200, data: { url: '/cards/c-11', idx: 1 } });
  });
});
