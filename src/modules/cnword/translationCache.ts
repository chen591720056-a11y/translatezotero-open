import { getPref } from "../../utils/prefs";
import type { TranslateTask } from "../../utils/task";
import {
  CNWORD_GLOSSARY_VERSION,
  CNWORD_PIPELINE_VERSION,
  CNWORD_PROMPT_VERSION,
} from "./qa";
import {
  ensureDirectory,
  exists,
  getCacheRoot,
  joinPath,
  readJSONOrRepair,
  removePath,
  sha256Hex,
  writeTextAtomic,
} from "./storage";

const CACHE_SCHEMA_VERSION = "cnword-v5";

interface CachedTranslationRecord {
  schemaVersion: string;
  pipelineVersion?: string;
  glossaryVersion?: string;
  promptVersion?: string;
  key: string;
  raw: string;
  result: string;
  service: string;
  langfrom?: string;
  langto?: string;
  createdAt: string;
  updatedAt: string;
  hitCount: number;
}

export interface TranslationCacheHit {
  result: string;
  repaired?: string;
}

export async function getTranslationCacheHit(
  task: TranslateTask,
): Promise<TranslationCacheHit | null> {
  if (!isPersistentCacheEnabled()) {
    return null;
  }
  const path = await getRecordPath(task);
  if (!(await exists(path))) {
    return null;
  }
  const read = await readJSONOrRepair<CachedTranslationRecord | null>(
    path,
    null,
  );
  if (!read.value) {
    return read.repaired ? { result: "", repaired: read.backupPath } : null;
  }
  if (!isRecordForTask(read.value, task)) {
    return null;
  }
  read.value.hitCount += 1;
  read.value.updatedAt = new Date().toISOString();
  await writeTextAtomic(path, JSON.stringify(read.value, null, 2));
  return {
    result: read.value.result,
    repaired: read.repaired ? read.backupPath : undefined,
  };
}

export async function putTranslationCacheRecord(
  task: TranslateTask,
): Promise<void> {
  if (!isPersistentCacheEnabled() || task.status !== "success" || !task.result) {
    return;
  }
  const key = await getTaskCacheKey(task);
  const path = await getRecordPath(task, key);
  const now = new Date().toISOString();
  const read = await readJSONOrRepair<CachedTranslationRecord | null>(
    path,
    null,
  );
  const record: CachedTranslationRecord = {
    schemaVersion: CACHE_SCHEMA_VERSION,
    key,
    raw: normalizeText(task.raw),
    result: task.result,
    service: task.service,
    langfrom: getTaskLangFrom(task),
    langto: getTaskLangTo(task),
    createdAt: read.value?.createdAt || now,
    updatedAt: now,
    hitCount: read.value?.hitCount || 0,
  };
  await writeTextAtomic(path, JSON.stringify(record, null, 2));
}

export async function clearTranslationCache(): Promise<void> {
  await removePath(joinPath(await getCacheRoot(), "translations"));
  await ensureDirectory(joinPath(await getCacheRoot(), "translations"));
}

export function isPersistentCacheEnabled(): boolean {
  return Boolean(getPref("enablePersistentCache"));
}

async function getRecordPath(
  task: TranslateTask,
  key?: string,
): Promise<string> {
  const resolvedKey = key || (await getTaskCacheKey(task));
  const root = await getCacheRoot();
  const service = safeShard(task.service || "unknown");
  const shard = resolvedKey.slice(0, 2);
  const dir = joinPath(root, "translations", service, shard);
  await ensureDirectory(dir);
  return joinPath(dir, `${resolvedKey}.json`);
}

async function getTaskCacheKey(task: TranslateTask): Promise<string> {
  return sha256Hex(
    JSON.stringify({
      schemaVersion: CACHE_SCHEMA_VERSION,
      pipelineVersion: CNWORD_PIPELINE_VERSION,
      glossaryVersion: CNWORD_GLOSSARY_VERSION,
      promptVersion: CNWORD_PROMPT_VERSION,
      raw: normalizeText(task.raw),
      service: task.service,
      langfrom: getTaskLangFrom(task),
      langto: getTaskLangTo(task),
    }),
  );
}

function isRecordForTask(
  record: CachedTranslationRecord,
  task: TranslateTask,
): boolean {
  return (
    record.schemaVersion === CACHE_SCHEMA_VERSION &&
    record.raw === normalizeText(task.raw) &&
    record.service === task.service &&
    record.langfrom === getTaskLangFrom(task) &&
    record.langto === getTaskLangTo(task)
  );
}

function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function getTaskLangFrom(task: TranslateTask): string {
  return task.langfrom || (getPref("sourceLanguage") as string) || "";
}

function getTaskLangTo(task: TranslateTask): string {
  return task.langto || (getPref("targetLanguage") as string) || "";
}

function safeShard(value: string): string {
  return value.replace(/[^a-z0-9_.-]+/gi, "_") || "unknown";
}
