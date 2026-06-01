import { join } from "node:path";
import {
  CNWORD_GLOSSARY_VERSION,
  CNWORD_PIPELINE_VERSION,
  CNWORD_PROMPT_VERSION,
} from "./qa.js";
import { ensureDirectory, exists, readJSON, sha256Hex, writeTextAtomic } from "./storage.js";
import type { PipelineHistoryEntry, PipelineOptions } from "./types.js";

export interface CacheRecord {
  schemaVersion: string;
  key: string;
  sourceHash: string;
  inputPath: string;
  outputPath: string;
  qaPath: string;
  logPath: string;
  zipPath?: string;
  markdownPath?: string;
  translatedMarkdownPath?: string;
  mineruBatchId?: string;
  outputMode?: string;
  templatePreset?: string;
  glossaryHash?: string;
  qaSummary?: PipelineHistoryEntry["qaSummary"];
  artifacts?: PipelineHistoryEntry["artifacts"];
  createdAt: string;
  updatedAt: string;
}

const RECORDS_FILE = "records.json";
const HISTORY_FILE = "history.json";

export async function makePipelineCacheKey(
  sourceHash: string,
  options: PipelineOptions,
): Promise<string> {
  return sha256Hex(
    JSON.stringify({
      sourceHash,
      pipelineVersion: CNWORD_PIPELINE_VERSION,
      glossaryVersion: CNWORD_GLOSSARY_VERSION,
      promptVersion: CNWORD_PROMPT_VERSION,
      mineru: {
        model_version: "vlm",
        enable_formula: true,
        enable_table: true,
        is_ocr: false,
        extra_formats: ["docx"],
      },
      translator: {
        kind: options.translator.kind,
        endpoint: options.translator.endpoint || "",
        model: options.translator.model || "",
      },
      output: {
        strictQA: options.strictQA !== false,
        keepIntermediate: Boolean(options.keepIntermediate),
        outputMode: options.outputMode || "zh-only",
        templatePreset: options.templatePreset || "translation-only",
        structureHeadings: options.enableStructureHeadings !== false,
        glossaryHash: glossaryHash(options),
      },
    }),
  );
}

export async function getCacheRecord(
  cacheDir: string,
  key: string,
): Promise<CacheRecord | null> {
  const records = await readRecords(cacheDir);
  return records[key] || null;
}

export async function putCacheRecord(
  cacheDir: string,
  record: CacheRecord,
): Promise<void> {
  const records = await readRecords(cacheDir);
  records[record.key] = record;
  await ensureDirectory(cacheDir);
  await writeTextAtomic(join(cacheDir, RECORDS_FILE), JSON.stringify(records, null, 2));
}

export async function isUsableCacheRecord(record: CacheRecord | null): Promise<boolean> {
  return Boolean(record && (await exists(record.outputPath)) && (await exists(record.qaPath)));
}

export async function putHistoryEntry(
  cacheDir: string,
  entry: PipelineHistoryEntry,
): Promise<void> {
  const history = await readHistory(cacheDir);
  const next = [entry, ...history.filter((item) => item.id !== entry.id)].slice(0, 500);
  await ensureDirectory(cacheDir);
  await writeTextAtomic(join(cacheDir, HISTORY_FILE), JSON.stringify(next, null, 2));
}

export async function readHistory(cacheDir: string): Promise<PipelineHistoryEntry[]> {
  await ensureDirectory(cacheDir);
  return readJSON<PipelineHistoryEntry[]>(join(cacheDir, HISTORY_FILE), []);
}

async function readRecords(cacheDir: string): Promise<Record<string, CacheRecord>> {
  await ensureDirectory(cacheDir);
  return readJSON<Record<string, CacheRecord>>(join(cacheDir, RECORDS_FILE), {});
}

function glossaryHash(options: PipelineOptions): string {
  const entries = options.glossary || [];
  return sha256Hex(
    JSON.stringify(
      entries
        .map((entry) => [entry.source.trim().toLowerCase(), entry.target.trim()])
        .filter(([source, target]) => source && target)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
}
