import { basename } from "node:path";
import { fetchBytes, fetchJson } from "./http.js";
import { sha256Hex } from "./storage.js";
import type { MinerUOptions, PipelineProgress } from "./types.js";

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
    };
  }>;
}

export function assertMinerUReady(options: MinerUOptions): void {
  if (!options.token?.trim()) {
    throw new Error("MinerU Token is not configured.");
  }
}

export function assertFileSizeAllowed(size: number): void {
  if (size > MAX_FILE_BYTES) {
    throw new Error("MinerU supports files up to 200 MB. Split or compress this file before submitting.");
  }
}

export async function makeFileSource(path: string, bytes: Uint8Array): Promise<MinerUSource> {
  const name = basename(path);
  const hash = sha256Hex(bytes);
  const ext = name.includes(".") ? name.split(".").pop() || "pdf" : "pdf";
  return {
    kind: "file",
    path,
    name,
    uploadName: `file-${hash.slice(0, 24)}.${ext.replace(/[^a-z0-9]+/gi, "") || "pdf"}`,
    dataId: `file-${hash.slice(0, 24)}`,
    bytes,
    size: bytes.byteLength,
  };
}

export async function makeUrlSource(url: string): Promise<MinerUSource> {
  const name = safeDecodeURIComponent(url.split("/").pop() || "document.pdf");
  return {
    kind: "url",
    url,
    name: name.includes(".") ? name : `${name}.pdf`,
    dataId: `url-${sha256Hex(url).slice(0, 24)}`,
  };
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export async function submitAndWaitMinerU(
  source: MinerUSource,
  options: MinerUOptions,
  onProgress?: (progress: PipelineProgress) => void,
): Promise<MinerUResult> {
  assertMinerUReady(options);
  if (source.kind === "file") {
    assertFileSizeAllowed(source.size);
  }
  const batchId =
    source.kind === "url"
      ? await submitUrl(source, options, onProgress)
      : await submitLocalFile(source, options, onProgress);
  return pollBatchResult(batchId, source, options, onProgress);
}

export async function downloadMinerUZip(
  url: string,
  options: MinerUOptions,
): Promise<ArrayBuffer> {
  const response = await fetchBytes(url, {
    proxy: options.proxy,
    timeoutMs: 30 * 60 * 1000,
    headers: {
      "User-Agent": "CNPaperTranslator/0.1",
    },
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`下载 MinerU 解析结果失败：HTTP ${response.status}`);
  }
  return response.body.buffer.slice(
    response.body.byteOffset,
    response.body.byteOffset + response.body.byteLength,
  ) as ArrayBuffer;
}

async function submitUrl(
  source: Extract<MinerUSource, { kind: "url" }>,
  options: MinerUOptions,
  onProgress?: (progress: PipelineProgress) => void,
): Promise<string> {
  onProgress?.({
    phase: "submitting",
    message: "Submitting URL to MinerU. MinerU limits files to 200 MB and 200 pages.",
  });
  const response = await minerURequest<BatchSubmitData>(
    `${API_BASE}/extract/task/batch`,
    {
      method: "POST",
      body: JSON.stringify({
        files: [{ url: source.url, data_id: source.dataId }],
        ...commonExtractOptions(Boolean(options.force)),
      }),
    },
    options,
  );
  return response.batch_id;
}

async function submitLocalFile(
  source: Extract<MinerUSource, { kind: "file" }>,
  options: MinerUOptions,
  onProgress?: (progress: PipelineProgress) => void,
): Promise<string> {
  onProgress?.({ phase: "submitting", message: "Requesting MinerU upload URL." });
  const response = await minerURequest<BatchSubmitData>(
    `${API_BASE}/file-urls/batch`,
    {
      method: "POST",
      body: JSON.stringify({
        files: [{ name: source.uploadName, data_id: source.dataId }],
        ...commonExtractOptions(Boolean(options.force)),
      }),
    },
    options,
  );
  const uploadUrl = response.file_urls?.[0];
  if (!uploadUrl) {
    throw new Error("MinerU did not return a file upload URL.");
  }
  onProgress?.({ phase: "uploading", message: `正在上传到 MinerU：${source.name}` });
  const upload = await fetchBytes(uploadUrl, {
    method: "PUT",
    body: source.bytes,
    proxy: options.proxy,
    timeoutMs: 30 * 60 * 1000,
  });
  if (upload.status !== 200) {
    throw new Error(`MinerU upload failed: HTTP ${upload.status}`);
  }
  return response.batch_id;
}

async function pollBatchResult(
  batchId: string,
  source: MinerUSource,
  options: MinerUOptions,
  onProgress?: (progress: PipelineProgress) => void,
): Promise<MinerUResult> {
  for (let attempt = 0; attempt < MAX_POLL_COUNT; attempt += 1) {
    onProgress?.({
      phase: "waiting",
      message: `正在等待 MinerU 解析结果：第 ${attempt + 1}/${MAX_POLL_COUNT} 次检查。`,
      current: attempt + 1,
      total: MAX_POLL_COUNT,
    });
    if (attempt > 0) {
      await delay(POLL_INTERVAL_MS);
    }
    const data = await minerURequest<BatchResultData>(
      `${API_BASE}/extract-results/batch/${encodeURIComponent(batchId)}`,
      { method: "GET" },
      options,
    );
    const result =
      data.extract_result.find((item) => item.data_id === source.dataId) ||
      data.extract_result[0];
    if (!result) {
      continue;
    }
    if (result.state === "done" && result.full_zip_url) {
      return {
        batchId,
        fileName: result.file_name || source.name,
        fullZipUrl: result.full_zip_url,
        state: result.state,
      };
    }
    if (result.state === "failed") {
      throw new Error(`MinerU failed: ${result.err_msg || "unknown error"} (${result.file_name || source.name})`);
    }
    const progress = result.extract_progress;
    onProgress?.({
      phase: result.state === "converting" ? "converting" : "running",
      message: progress?.total_pages
        ? `MinerU ${result.state}: ${progress.extracted_pages || 0}/${progress.total_pages} pages.`
        : `MinerU ${result.state}.`,
    });
  }
  throw new Error("Timed out waiting for MinerU result.");
}

async function minerURequest<T>(
  url: string,
  requestOptions: { method: string; body?: string },
  options: MinerUOptions,
): Promise<T> {
  const payload = await fetchJson<MinerUResponse<T>>(url, {
    method: requestOptions.method,
    body: requestOptions.body,
    proxy: options.proxy,
    headers: {
      Accept: "*/*",
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.token}`,
    },
    timeoutMs: 120000,
  });
  if (Number(payload.code) !== 0) {
    throw new Error(`MinerU API error ${payload.code}: ${payload.msg || "unknown error"}`);
  }
  if (!payload.data) {
    throw new Error("MinerU API returned no data.");
  }
  return payload.data;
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
