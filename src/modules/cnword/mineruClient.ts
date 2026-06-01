import { getPref } from "../../utils/prefs";
import {
  ensureDirectory,
  exists,
  getCacheRoot,
  joinPath,
  readBytes,
  removePath,
} from "./storage";

const API_BASE = "https://mineru.net/api/v4";
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const POLL_INTERVAL_MS = 5000;
const MAX_POLL_COUNT = 360;

export type MinerUSource =
  | {
      kind: "url";
      url: string;
      name: string;
      dataId: string;
    }
  | {
      kind: "file";
      path: string;
      name: string;
      uploadName: string;
      dataId: string;
      bytes: Uint8Array;
      size: number;
    };

export interface MinerUProgress {
  phase:
    | "queued"
    | "submitting"
    | "uploading"
    | "waiting"
    | "running"
    | "converting"
    | "downloading";
  message: string;
  queueSize?: number;
}

export interface MinerUResult {
  batchId: string;
  fileName: string;
  fullZipUrl: string;
  state: string;
}

interface MinerUResponse<T> {
  code: number | string;
  msg?: string;
  data?: T;
  trace_id?: string;
}

interface BatchSubmitData {
  batch_id: string;
  file_urls?: string[];
}

interface BatchResultData {
  batch_id: string;
  extract_result: Array<{
    file_name: string;
    state: string;
    err_msg?: string;
    full_zip_url?: string;
    data_id?: string;
    extract_progress?: {
      extracted_pages?: number;
      total_pages?: number;
      start_time?: string;
    };
  }>;
}

export function getMinerUToken(): string {
  return String(getPref("mineruToken") || "").trim();
}

export function assertMinerUReady(): void {
  if (!getMinerUToken()) {
    throw new Error("MinerU Token is not configured.");
  }
}

export function assertFileSizeAllowed(size: number): void {
  if (size > MAX_FILE_BYTES) {
    throw new Error("MinerU supports files up to 200 MB. Split or compress this file before submitting.");
  }
}

export async function submitAndWaitMinerU(
  source: MinerUSource,
  options: {
    force: boolean;
    onProgress?: (progress: MinerUProgress) => void;
  },
): Promise<MinerUResult> {
  assertMinerUReady();
  if (source.kind === "file") {
    assertFileSizeAllowed(source.size);
  }
  const batchId =
    source.kind === "url"
      ? await submitUrl(source, options)
      : await submitLocalFile(source, options);
  return pollBatchResult(batchId, source, options.onProgress);
}

export async function downloadMinerUZip(url: string): Promise<ArrayBuffer> {
  const errors: string[] = [];
  try {
    return await downloadWithZoteroHTTP(url);
  } catch (error) {
    errors.push(`Zotero.HTTP ${formatNetworkError(error)}`);
  }
  try {
    return await downloadWithXHR(url);
  } catch (error) {
    errors.push(`XHR ${formatNetworkError(error)}`);
  }
  try {
    return await downloadWithFetch(url);
  } catch (error) {
    errors.push(`fetch ${formatNetworkError(error)}`);
  }
  try {
    return await downloadWithZoteroFile(url);
  } catch (error) {
    errors.push(`Zotero.File.download ${formatNetworkError(error)}`);
  }
  try {
    return await downloadWithWindowsCurl(url);
  } catch (error) {
    errors.push(`curl.exe ${formatNetworkError(error)}`);
  }
  try {
    return await downloadWithPowerShell(url);
  } catch (error) {
    errors.push(`PowerShell ${formatNetworkError(error)}`);
  }
  throw new Error(
    `Failed to download MinerU zip from ${getHost(url)}. ${errors.join(" | ")}`,
  );
}

async function submitUrl(
  source: Extract<MinerUSource, { kind: "url" }>,
  options: { force: boolean; onProgress?: (progress: MinerUProgress) => void },
): Promise<string> {
  options.onProgress?.({
    phase: "submitting",
    message:
      "Submitting URL to MinerU. MinerU limits files to 200 MB and 200 pages.",
  });
  const response = await minerURequest<BatchSubmitData>(
    `${API_BASE}/extract/task/batch`,
    {
      method: "POST",
      body: JSON.stringify({
        files: [{ url: source.url, data_id: source.dataId }],
        ...commonExtractOptions(options.force),
      }),
    },
  );
  return response.batch_id;
}

async function submitLocalFile(
  source: Extract<MinerUSource, { kind: "file" }>,
  options: { force: boolean; onProgress?: (progress: MinerUProgress) => void },
): Promise<string> {
  options.onProgress?.({
    phase: "submitting",
    message: "Requesting MinerU upload URL.",
  });
  const response = await minerURequest<BatchSubmitData>(
    `${API_BASE}/file-urls/batch`,
    {
      method: "POST",
      body: JSON.stringify({
        files: [{ name: source.uploadName, data_id: source.dataId }],
        ...commonExtractOptions(options.force),
      }),
    },
  );
  const uploadUrl = response.file_urls?.[0];
  if (!uploadUrl) {
    throw new Error("MinerU did not return a file upload URL.");
  }

  options.onProgress?.({
    phase: "uploading",
    message: `Uploading ${source.name} to MinerU.`,
  });
  try {
    await uploadSignedUrl(uploadUrl, source.bytes);
  } catch (error) {
    throw new Error(
      `MinerU upload failed: ${formatNetworkError(error)}`,
    );
  }
  return response.batch_id;
}

async function pollBatchResult(
  batchId: string,
  source: MinerUSource,
  onProgress?: (progress: MinerUProgress) => void,
): Promise<MinerUResult> {
  for (let attempt = 0; attempt < MAX_POLL_COUNT; attempt += 1) {
    onProgress?.({
      phase: "waiting",
      message: `等待 MinerU 结果：第 ${attempt + 1}/${MAX_POLL_COUNT} 次检查（不是页数）。`,
    });
    if (attempt > 0) {
      await Zotero.Promise.delay(POLL_INTERVAL_MS);
    }
    const data = await minerURequest<BatchResultData>(
      `${API_BASE}/extract-results/batch/${encodeURIComponent(batchId)}`,
      { method: "GET" },
    );
    const result =
      data.extract_result.find((item) => item.data_id === source.dataId) ||
      data.extract_result[0];
    if (!result) {
      continue;
    }
    const state = result.state;
    if (state === "done" && result.full_zip_url) {
      return {
        batchId,
        fileName: result.file_name || source.name,
        fullZipUrl: result.full_zip_url,
        state,
      };
    }
    if (state === "failed") {
      throw new Error(
        `MinerU failed: ${result.err_msg || "unknown error"} (${result.file_name || source.name})`,
      );
    }
    const progress = result.extract_progress;
    onProgress?.({
      phase: state === "converting" ? "converting" : "running",
      message: progress?.total_pages
        ? `MinerU ${state}: ${progress.extracted_pages || 0}/${progress.total_pages} pages.`
        : `MinerU ${state}.`,
    });
  }
  throw new Error("Timed out waiting for MinerU result.");
}

async function minerURequest<T>(
  url: string,
  options: { method: string; body?: string },
): Promise<T> {
  const response = await Zotero.HTTP.request(options.method, url, {
    headers: {
      Accept: "*/*",
      "Content-Type": "application/json",
      Authorization: `Bearer ${getMinerUToken()}`,
    },
    body: options.body,
    responseType: "json",
    foreground: true,
    timeout: 120000,
  });
  const payload = response.response as MinerUResponse<T>;
  if (Number(payload.code) !== 0) {
    throw new Error(
      `MinerU API error ${payload.code}: ${payload.msg || "unknown error"}`,
    );
  }
  if (!payload.data) {
    throw new Error("MinerU API returned no data.");
  }
  return payload.data;
}

function normalizeArrayBuffer(value: unknown): ArrayBuffer {
  if (value instanceof ArrayBuffer) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  if (typeof value === "string") {
    const bytes = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i += 1) {
      bytes[i] = value.charCodeAt(i) & 0xff;
    }
    return bytes.buffer;
  }
  throw new Error("unexpected binary response type");
}

async function downloadWithZoteroHTTP(url: string): Promise<ArrayBuffer> {
  const response = await Zotero.HTTP.request("GET", url, {
    responseType: "arraybuffer",
    timeout: 0,
    foreground: true,
  });
  return normalizeArrayBuffer(response.response);
}

function downloadWithXHR(url: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url, true);
    xhr.responseType = "arraybuffer";
    xhr.timeout = 0;
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(normalizeArrayBuffer(xhr.response));
      } else {
        reject(xhr);
      }
    };
    xhr.onerror = () => reject(xhr);
    xhr.ontimeout = () => reject(xhr);
    xhr.send();
  });
}

async function downloadWithFetch(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return response.arrayBuffer();
}

async function downloadWithZoteroFile(url: string): Promise<ArrayBuffer> {
  const dir = joinPath(await getCacheRoot(), "downloads");
  await ensureDirectory(dir);
  const path = joinPath(
    dir,
    `mineru-${Date.now()}-${Zotero.Utilities.randomString()}.zip`,
  );
  try {
    await (Zotero as any).File.download(url, path);
    const bytes = await readBytes(path);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  } finally {
    await removePath(path);
  }
}

async function downloadWithWindowsCurl(url: string): Promise<ArrayBuffer> {
  const curlPath = await getWindowsCurlPath();
  const dir = joinPath(await getCacheRoot(), "downloads");
  await ensureDirectory(dir);
  const path = joinPath(
    dir,
    `mineru-curl-${Date.now()}-${Zotero.Utilities.randomString()}.zip`,
  );
  const stderrPath = `${path}.stderr.txt`;
  const baseArgs = [
    "-L",
    "--fail",
    "--show-error",
    "--retry",
    "3",
    "--retry-delay",
    "2",
    "--connect-timeout",
    "30",
    "--max-time",
    "1800",
    "--user-agent",
    "Mozilla/5.0 ZoteroPDFTranslateCNWord/1.0",
    "--stderr",
    stderrPath,
    "--output",
    path,
  ];
  const strategies = [
    {
      label: "default",
      args: ["--ssl-no-revoke", ...baseArgs, url],
    },
    {
      label: "ipv4-http1-tls12",
      args: [
        "--ipv4",
        "--http1.1",
        "--tlsv1.2",
        "--tls-max",
        "1.2",
        "--ssl-no-revoke",
        ...baseArgs,
        url,
      ],
    },
    {
      label: "ipv4-http1-tls12-insecure",
      args: [
        "--ipv4",
        "--http1.1",
        "--tlsv1.2",
        "--tls-max",
        "1.2",
        "--ssl-no-revoke",
        "--insecure",
        ...baseArgs,
        url,
      ],
    },
    {
      label: "http-fallback",
      args: ["--ipv4", "--http1.1", "--ssl-no-revoke", ...baseArgs, forceHTTP(url)],
    },
  ];
  const errors: string[] = [];
  try {
    for (const strategy of strategies) {
      await removePath(path);
      await removePath(stderrPath);
      try {
        await runProcess(curlPath, strategy.args);
        return await readFileAsArrayBuffer(path);
      } catch (error) {
        const stderr = await readOptionalText(stderrPath);
        errors.push(
          `${strategy.label}: ${formatNetworkError(error)}${stderr ? `; ${stderr}` : ""}`,
        );
      }
    }
    throw new Error(errors.join(" || "));
  } finally {
    await removePath(path);
    await removePath(stderrPath);
  }
}

async function downloadWithPowerShell(url: string): Promise<ArrayBuffer> {
  const powershellPath = await getPowerShellPath();
  const dir = joinPath(await getCacheRoot(), "downloads");
  await ensureDirectory(dir);
  const path = joinPath(
    dir,
    `mineru-powershell-${Date.now()}-${Zotero.Utilities.randomString()}.zip`,
  );
  const stderrPath = `${path}.stderr.txt`;
  const script =
    "$ErrorActionPreference='Stop';" +
    "try {" +
    "[System.Net.ServicePointManager]::SecurityProtocol=[System.Net.SecurityProtocolType]::Tls12;" +
    "[System.Net.ServicePointManager]::ServerCertificateValidationCallback={$true};" +
    "$wc=New-Object System.Net.WebClient;" +
    "$wc.Headers.Add('User-Agent','Mozilla/5.0 ZoteroPDFTranslateCNWord/1.0');" +
    "$wc.DownloadFile($args[0],$args[1]);" +
    "exit 0" +
    "} catch {" +
    "$_.Exception.ToString() | Out-File -Encoding UTF8 $args[2];" +
    "exit 1" +
    "}";
  try {
    await runProcess(powershellPath, [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
      url,
      path,
      stderrPath,
    ]);
    return await readFileAsArrayBuffer(path);
  } catch (error) {
    const stderr = await readOptionalText(stderrPath);
    throw new Error(`${formatNetworkError(error)}${stderr ? `; ${stderr}` : ""}`);
  } finally {
    await removePath(path);
    await removePath(stderrPath);
  }
}

async function uploadSignedUrl(url: string, bytes: Uint8Array): Promise<void> {
  try {
    await uploadSignedUrlWithXHR(url, bytes);
  } catch (error) {
    const xhr = error as XMLHttpRequest | undefined;
    if (xhr && xhr.status && xhr.status !== 0) {
      throw error;
    }
    await Zotero.HTTP.request("PUT", url, {
      body: bytes,
      responseType: "text",
      successCodes: [200],
      timeout: 0,
      foreground: true,
    });
  }
}

function uploadSignedUrlWithXHR(url: string, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.responseType = "text";
    xhr.timeout = 0;
    xhr.onload = () => {
      if (xhr.status === 200) {
        resolve();
      } else {
        reject(xhr);
      }
    };
    xhr.onerror = () => reject(xhr);
    xhr.ontimeout = () => reject(xhr);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    xhr.send(copy.buffer);
  });
}

function formatNetworkError(error: unknown): string {
  const xhr = error as XMLHttpRequest | undefined;
  if (xhr && typeof xhr.status === "number") {
    const detail = getXHRTextDetail(xhr);
    return `HTTP ${xhr.status} ${xhr.statusText || ""}${detail}`.trim();
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function getXHRTextDetail(xhr: XMLHttpRequest): string {
  try {
    if (xhr.responseType && xhr.responseType !== "text") {
      return "";
    }
    const text = xhr.responseText;
    return text && text.trim() ? `: ${text.trim().slice(0, 300)}` : "";
  } catch {
    return "";
  }
}

async function getWindowsCurlPath(): Promise<string> {
  const systemRoot =
    ((globalThis as any).Services || ztoolkit.getGlobal("Services"))?.env?.get(
      "SystemRoot",
    ) || "C:\\Windows";
  const candidates = [
    joinPath(systemRoot, "System32", "curl.exe"),
    joinPath(systemRoot, "Sysnative", "curl.exe"),
    "C:\\Windows\\System32\\curl.exe",
  ];
  for (const path of candidates) {
    if (await exists(path)) {
      return path;
    }
  }
  throw new Error("Windows curl.exe was not found.");
}

async function getPowerShellPath(): Promise<string> {
  const systemRoot =
    ((globalThis as any).Services || ztoolkit.getGlobal("Services"))?.env?.get(
      "SystemRoot",
    ) || "C:\\Windows";
  const candidates = [
    joinPath(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    joinPath(systemRoot, "Sysnative", "WindowsPowerShell", "v1.0", "powershell.exe"),
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  ];
  for (const path of candidates) {
    if (await exists(path)) {
      return path;
    }
  }
  throw new Error("powershell.exe was not found.");
}

async function readFileAsArrayBuffer(path: string): Promise<ArrayBuffer> {
  const bytes = await readBytes(path);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function readOptionalText(path: string): Promise<string> {
  try {
    if (!(await exists(path))) {
      return "";
    }
    const bytes = await readBytes(path);
    return new TextDecoder().decode(bytes).trim().slice(0, 600);
  } catch {
    return "";
  }
}

function runProcess(exePath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const components = (globalThis as any).Components;
    const file = components.classes["@mozilla.org/file/local;1"].createInstance(
      components.interfaces.nsIFile,
    );
    file.initWithPath(exePath);
    const process = components.classes[
      "@mozilla.org/process/util;1"
    ].createInstance(components.interfaces.nsIProcess);
    process.init(file);
    process.noShell = true;
    process.startHidden = true;
    const timeout = setTimeout(() => {
      try {
        process.kill();
      } catch {
        // Process may already have exited.
      }
      reject(new Error("process timed out"));
    }, 31 * 60 * 1000);
    const observer = {
      observe() {
        clearTimeout(timeout);
        if (process.exitValue === 0) {
          resolve();
        } else {
          reject(new Error(`process exited with code ${process.exitValue}`));
        }
      },
    };
    process.runwAsync(args, args.length, observer, false);
  });
}

function getHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 120);
  }
}

function forceHTTP(url: string): string {
  return url.replace(/^https:/i, "http:");
}

function commonExtractOptions(force: boolean) {
  return {
    model_version: "vlm",
    enable_formula: true,
    enable_table: true,
    is_ocr: false,
    extra_formats: ["docx"],
    no_cache: force,
  };
}
