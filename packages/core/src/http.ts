import { ProxyAgent, request, type Dispatcher } from "undici";
import type { ProxyOptions } from "./types.js";

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  proxy?: ProxyOptions;
  timeoutMs?: number;
}

export interface FetchResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

const proxyAgents = new Map<string, ProxyAgent>();

export async function fetchBytes(
  url: string,
  options: FetchOptions = {},
): Promise<FetchResult> {
  const dispatcher = getDispatcher(options.proxy);
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), options.timeoutMs ?? 120000);
  try {
    const response = await request(url, {
      method: options.method || "GET",
      headers: options.headers,
      body: options.body,
      dispatcher,
      signal: abort.signal,
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) {
      chunks.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
    }
    const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const body = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(response.headers)) {
      headers[key] = Array.isArray(value) ? value.join(", ") : String(value);
    }
    return {
      status: response.statusCode,
      statusText: "",
      headers,
      body,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchJson<T>(
  url: string,
  options: FetchOptions = {},
): Promise<T> {
  const response = await fetchBytes(url, options);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}: ${new TextDecoder().decode(response.body).slice(0, 400)}`);
  }
  return JSON.parse(new TextDecoder().decode(response.body)) as T;
}

function getDispatcher(proxy?: ProxyOptions): Dispatcher | undefined {
  if (!proxy || proxy.mode === "direct") {
    return undefined;
  }
  const url = proxy.mode === "manual" ? proxy.url : getSystemProxy();
  if (!url) {
    return undefined;
  }
  let agent = proxyAgents.get(url);
  if (!agent) {
    agent = new ProxyAgent(url);
    proxyAgents.set(url, agent);
  }
  return agent;
}

function getSystemProxy(): string {
  return (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ""
  );
}
