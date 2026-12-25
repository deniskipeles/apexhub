const DOCS_PATH = '/api/v1/webhook/apexkit-docs';
const DEFAULT_LIMIT = 3;
const MAX_LIMIT = 20;
const MAX_QUERY_LENGTH = 4000;
const UPSTREAM_TIMEOUT_MS = 20_000;

interface SearchPayload {
  query: string;
  limit: number;
}

function resolveConfig(event: any) {
  let config: any = {};
  try {
    config = useRuntimeConfig(event) || {};
  } catch (_) {}
  const cfEnv = event.context?.cloudflare?.env || {};

  const apiUrl = (
    cfEnv.VITE_API_URL ||
    cfEnv.API_URL ||
    config.apiUrl ||
    process.env.VITE_API_URL ||
    process.env.API_URL ||
    'http://127.0.0.1:5000'
  ).replace(/\/+$/, '');

  const tenantId = String(
    cfEnv.VITE_TENANT_ID ||
    cfEnv.TENANT_ID ||
    config.tenantId ||
    process.env.VITE_TENANT_ID ||
    process.env.TENANT_ID ||
    ''
  ).trim();

  return { apiUrl, tenantId };
}

function resolveUpstreams(event: any): string[] {
  const { apiUrl, tenantId } = resolveConfig(event);
  const urls: string[] = [];
  if (tenantId) urls.push(`${apiUrl}/tenant/${tenantId}${DOCS_PATH}`);
  urls.push(`${apiUrl}${DOCS_PATH}`);
  return urls;
}

function parseLimit(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT;
  const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  if (value < 1 || value > MAX_LIMIT) return null;
  return value;
}

function buildPayload(rawQuery: unknown, rawLimit: unknown): SearchPayload | string {
  if (typeof rawQuery !== 'string') return '`query` must be a non-empty string';
  const query = rawQuery.trim();
  if (!query) return '`query` must be a non-empty string';
  if (query.length > MAX_QUERY_LENGTH) return `\`query\` must be at most ${MAX_QUERY_LENGTH} characters`;

  const limit = parseLimit(rawLimit);
  if (limit === null) return `\`limit\` must be an integer between 1 and ${MAX_LIMIT}`;

  return { query, limit };
}

async function callUpstream(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const body = await res.text();
    if (!res.ok) throw new Error(`${url} responded ${res.status}`);
    return { contentType: res.headers.get('content-type') || 'text/plain; charset=utf-8', body };
  } finally {
    clearTimeout(timer);
  }
}

function describeError(err: any): string {
  return err?.message || String(err);
}

function jsonResponse(status: number, data: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
  });
}

function badRequest(message: string) {
  return jsonResponse(400, { error: message });
}

function upstreamUnavailable(scope: string, failures: string[]) {
  console.warn(`[official-docs] ${scope} failed: ${failures.join(' | ')}`);
  return jsonResponse(502, { error: 'Official docs service is unavailable' });
}

function readRequestUrl(event: any): string {
  try {
    if (event.request?.url) return String(event.request.url);
  } catch (_) {}
  const raw = event.path || event.node?.req?.url || event.req?.url || '/';
  const host = event.node?.req?.headers?.host || 'localhost';
  return raw.startsWith('http') ? raw : `http://${host}${raw}`;
}

async function usageText(event: any) {
  const failures: string[] = [];
  for (const url of resolveUpstreams(event)) {
    try {
      const { contentType, body } = await callUpstream(url, { headers: { Accept: 'text/plain' } });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=300' }
      });
    } catch (err) {
      failures.push(describeError(err));
    }
  }
  return upstreamUnavailable('usage lookup', failures);
}

async function search(event: any, rawQuery: unknown, rawLimit: unknown) {
  const payload = buildPayload(rawQuery, rawLimit);
  if (typeof payload === 'string') return badRequest(payload);

  const failures: string[] = [];
  for (const url of resolveUpstreams(event)) {
    try {
      const { contentType, body } = await callUpstream(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload)
      });
      try {
        return jsonResponse(200, JSON.parse(body));
      } catch {
        return new Response(body, { status: 200, headers: { 'Content-Type': contentType } });
      }
    } catch (err) {
      failures.push(describeError(err));
    }
  }
  return upstreamUnavailable('search', failures);
}

async function readJsonBody(event: any): Promise<{ value?: any; error?: string }> {
  let text = '';
  try {
    if (typeof event.request?.text === 'function') {
      text = await event.request.text();
    } else {
      const req = event.node?.req || event.req;
      if (!req) return { error: 'Request body must be a JSON object with a `query` field' };
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      text = Buffer.concat(chunks).toString('utf-8');
    }
  } catch {
    return { error: 'Request body must be valid JSON' };
  }

  if (!text.trim()) return { error: 'Request body must be a JSON object with a `query` field' };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { error: 'Request body must be valid JSON' };
  }
}

export default defineEventHandler(async (event: any) => {
  const method = String(event.method || event.node?.req?.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { Allow: 'GET, HEAD, POST, OPTIONS' } });
  }

  if (method === 'GET' || method === 'HEAD') {
    const params = new URL(readRequestUrl(event)).searchParams;
    const query = params.get('query');
    if (query && query.trim()) return search(event, query, params.get('limit'));
    return usageText(event);
  }

  if (method === 'POST') {
    const parsed = await readJsonBody(event);
    if (parsed.error) return badRequest(parsed.error);
    const body = parsed.value;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return badRequest('Request body must be a JSON object with a `query` field');
    }
    return search(event, body.query, body.limit);
  }

  return jsonResponse(405, { error: `Method ${method} is not allowed` }, { Allow: 'GET, HEAD, POST, OPTIONS' });
});
