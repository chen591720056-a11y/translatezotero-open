import { dirname, join, parse } from "node:path";
import { extractMinerUZip, writeMarkdownDocx } from "./docxWriter.js";
import {
  getCacheRecord,
  isUsableCacheRecord,
  makePipelineCacheKey,
  putCacheRecord,
  putHistoryEntry,
} from "./cache.js";
import { MemoryLogger, createNoopLogger } from "./logging.js";
import {
  downloadMinerUZip,
  makeFileSource,
  submitAndWaitMinerU,
} from "./mineruClient.js";
import {
  CNWORD_PIPELINE_VERSION,
  createCNWordQAReport,
  addFidelityQA,
  hasBlockingFindings,
  runFinalMarkdownQA,
} from "./qa.js";
import {
  baseName,
  ensureDirectory,
  exists,
  fileSha256,
  readBytes,
  readJSON,
  readText,
  removePath,
  safeFilename,
  sha256Hex,
  writeBytesAtomic,
  writeTextAtomic,
} from "./storage.js";
import { assertTranslatorCanProduceChinese, createTranslator } from "./translator.js";
import { writePipelineArtifacts } from "./artifacts.js";
import { sanitizeForLocalArtifacts } from "./reportEngine.js";
import type {
  GlossaryEntry,
  PipelineHistoryEntry,
  PipelineOptions,
  PipelineProgress,
  PipelineResult,
  WordOutputMode,
  WordTemplatePreset,
} from "./types.js";
import { translateMarkdownToChinese } from "./markdownTranslate.js";

export async function translatePdf(options: PipelineOptions): Promise<PipelineResult> {
  const logger = options.logger || createNoopLogger();
  const memoryLog = new MemoryLogger();
  const emit = (progress: PipelineProgress) => {
    options.onProgress?.(progress);
    logger.info(progress.message, { phase: progress.phase });
    memoryLog.info(progress.message, { phase: progress.phase });
  };

  await ensureDirectory(options.outputDir);
  await ensureDirectory(options.cacheDir);
  const glossary = await resolveGlossary(options);
  const normalizedOptions: PipelineOptions = {
    ...options,
    glossary,
    outputMode: normalizeOutputMode(options.outputMode),
    templatePreset: normalizeTemplatePreset(options.templatePreset),
    resume: options.resume !== false,
    enableStructureHeadings: options.enableStructureHeadings !== false,
  };
  emit({ phase: "hashing", message: `正在计算文件指纹：${options.inputPath}` });
  const sourceHash = await fileSha256(options.inputPath);
  const cacheKey = await makePipelineCacheKey(sourceHash, normalizedOptions);
  const outputBase = safeFilename(parse(baseName(options.inputPath)).name || cacheKey.slice(0, 8));
  const modeSuffix = normalizedOptions.outputMode === "zh-only" ? "zh-CN" : normalizedOptions.outputMode;
  const outputPath = join(
    options.outputDir,
    `${outputBase}-${cacheKey.slice(0, 12)}.${modeSuffix}.docx`,
  );
  const qaPath = `${outputPath}.qa.json`;
  const logPath = `${outputPath}.log`;
  const taskDir = join(options.cacheDir, "tasks", cacheKey);
  const zipPath = join(taskDir, "mineru-full.zip");
  const markdownPath = join(taskDir, "full.md");
  const translatedMarkdownPath = join(taskDir, "translated.zh-CN.md");

  try {
    if (!options.force) {
      emit({ phase: "cache", message: "正在检查本地缓存。" });
      const cached = await getCacheRecord(options.cacheDir, cacheKey);
      if (await isUsableCacheRecord(cached)) {
        emit({ phase: "done", message: `已命中缓存：${cached?.outputPath}` });
        await memoryLog.write(logPath);
        const cachedArtifacts = await maybeWriteCachedArtifacts({
          normalizedOptions,
          sourceFile: options.inputPath,
          outputPath: cached?.outputPath || outputPath,
          taskDir,
          history: await readHistoryForArtifacts(options.cacheDir),
          translatorName: translatorLabel(normalizedOptions),
          mineruBatchId: cached?.mineruBatchId,
          markdownPath: cached?.markdownPath,
          translatedMarkdownPath: cached?.translatedMarkdownPath,
        });
        await writeHistory(normalizedOptions, {
          id: cacheKey,
          inputPath: options.inputPath,
          outputPath: cached?.outputPath,
          qaPath: cached?.qaPath || qaPath,
          logPath,
          cacheKey,
          status: "cached",
          sourceHash,
          mineruBatchId: cached?.mineruBatchId,
          cacheHit: true,
          checkpoint: {
            zipPath: cached?.zipPath,
            markdownPath: cached?.markdownPath,
            translatedMarkdownPath: cached?.translatedMarkdownPath,
          },
          qaSummary: cached?.qaSummary,
          artifacts: cachedArtifacts,
          privacyAuditPath: cachedArtifacts?.privacyAuditPath,
          readingReportPath: cachedArtifacts?.readingReportPath,
          ragIndexPath: cachedArtifacts?.ragIndexPath,
        });
        return {
          status: "cached",
          outputPath: cached?.outputPath,
          qaPath: cached?.qaPath || qaPath,
          logPath,
          cacheKey,
        };
      }
    }

    const translator = createTranslator(options.translator);
    if (options.translator.kind !== "passthrough") {
      emit({ phase: "translating", message: "正在检查翻译接口是否能输出中文。" });
      await assertTranslatorCanProduceChinese(translator);
    }

    const bytes = await readBytes(options.inputPath);
    const source = await makeFileSource(options.inputPath, bytes);
    const mineru = { ...options.mineru, force: options.force };

    await ensureDirectory(taskDir);
    let mineruBatchId = "";
    let zipBuffer: Uint8Array;
    const checkpoint = await readCheckpoint(taskDir);
    if (normalizedOptions.resume && !options.force && (await exists(zipPath))) {
      emit({ phase: "cache", message: "已复用 MinerU 解析压缩包断点。" });
      zipBuffer = await readBytes(zipPath);
      mineruBatchId = checkpoint.mineruBatchId || "";
    } else {
      const mineruResult = await submitAndWaitMinerU(source, mineru, emit);
      mineruBatchId = mineruResult.batchId;
      emit({ phase: "downloading", message: "正在下载 MinerU 解析结果。" });
      const downloaded = await downloadMinerUZip(mineruResult.fullZipUrl, mineru);
      zipBuffer = new Uint8Array(downloaded);
      await writeBytesAtomic(zipPath, zipBuffer);
      await writeCheckpoint(taskDir, { mineruBatchId, fullZipUrl: mineruResult.fullZipUrl });
    }

    emit({ phase: "extracting", message: "正在解压解析文本和图片。" });
    const zipContent = extractMinerUZip(toArrayBuffer(zipBuffer));
    if (normalizedOptions.resume && !options.force && (await exists(markdownPath))) {
      zipContent.markdown = await readText(markdownPath);
    } else {
      await writeTextAtomic(markdownPath, zipContent.markdown);
    }

    const qaReport = createCNWordQAReport(baseName(options.inputPath));
    qaReport.stats.fidelity.sourceImages = Object.keys(zipContent.images).length;
    emit({ phase: "translating", message: "正在翻译为简体中文。" });
    const translatedMarkdown =
      normalizedOptions.resume && !options.force && (await exists(translatedMarkdownPath))
        ? await readText(translatedMarkdownPath)
        : await translateMarkdownToChinese(
            zipContent.markdown,
            translator,
            (message) => emit({ phase: "translating", message }),
            qaReport,
            {
              outputMode: normalizedOptions.outputMode,
              glossary,
              enableStructureHeadings: normalizedOptions.enableStructureHeadings,
            },
          );
    await writeTextAtomic(translatedMarkdownPath, translatedMarkdown);

    emit({ phase: "qa", message: "正在执行最终质量检查。" });
    runFinalMarkdownQA(zipContent.markdown, translatedMarkdown, qaReport);
    addFidelityQA(qaReport);
    await writeTextAtomic(qaPath, JSON.stringify(qaReport, null, 2));
    if (hasBlockingFindings(qaReport) && options.strictQA !== false) {
      await removePath(outputPath);
      emit({ phase: "failed", message: `质量检查已阻断 Word 输出：${qaReport.criticalFindings.map((f) => f.rule).join(", ")}。` });
      await memoryLog.write(logPath);
      await writeHistory(normalizedOptions, {
        id: cacheKey,
        inputPath: options.inputPath,
        qaPath,
        logPath,
        cacheKey,
        status: "blocked",
        sourceHash,
        mineruBatchId,
        cacheHit: false,
        checkpoint: { zipPath, markdownPath, translatedMarkdownPath },
        qaSummary: makeQASummary(qaReport),
      });
      return { status: "blocked", qaPath, logPath, cacheKey, markdownPath, translatedMarkdownPath };
    }

    emit({ phase: "docx", message: "正在生成包含图片的中文 Word。" });
    await writeMarkdownDocx(translatedMarkdown, zipContent.images, outputPath, {
      qaReport,
      templatePreset: normalizedOptions.templatePreset,
    });
    addFidelityQA(qaReport);
    await writeTextAtomic(qaPath, JSON.stringify(qaReport, null, 2));
    if (hasBlockingFindings(qaReport) && options.strictQA !== false) {
      await removePath(outputPath);
      emit({ phase: "failed", message: `Word 质量检查已阻断输出：${qaReport.criticalFindings.map((f) => f.rule).join(", ")}。` });
      await memoryLog.write(logPath);
      await writeHistory(normalizedOptions, {
        id: cacheKey,
        inputPath: options.inputPath,
        qaPath,
        logPath,
        cacheKey,
        status: "blocked",
        sourceHash,
        mineruBatchId,
        cacheHit: false,
        checkpoint: { zipPath, markdownPath, translatedMarkdownPath },
        qaSummary: makeQASummary(qaReport),
      });
      return { status: "blocked", qaPath, logPath, cacheKey, markdownPath, translatedMarkdownPath };
    }

    const historyForArtifacts = await readHistoryForArtifacts(options.cacheDir);
    const artifacts = await writePipelineArtifacts({
      sourceFile: options.inputPath,
      sourceMarkdown: zipContent.markdown,
      translatedMarkdown,
      outputPath,
      taskDir,
      history: historyForArtifacts,
      translatorName: translatorLabel(normalizedOptions),
      mineruBatchId,
    });
    await putCacheRecord(options.cacheDir, {
      schemaVersion: CNWORD_PIPELINE_VERSION,
      key: cacheKey,
      sourceHash,
      inputPath: options.inputPath,
      outputPath,
      qaPath,
      logPath,
      zipPath,
      markdownPath,
      translatedMarkdownPath,
      mineruBatchId,
      outputMode: normalizedOptions.outputMode,
      templatePreset: normalizedOptions.templatePreset,
      glossaryHash: makeConfigHash(glossary),
      qaSummary: makeQASummary(qaReport),
      artifacts,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await writeHistory(normalizedOptions, {
      id: cacheKey,
      inputPath: options.inputPath,
      outputPath,
      qaPath,
      logPath,
      cacheKey,
      status: "done",
      sourceHash,
      mineruBatchId,
      cacheHit: false,
      checkpoint: { zipPath, markdownPath, translatedMarkdownPath },
      qaSummary: makeQASummary(qaReport),
      artifacts,
      privacyAuditPath: artifacts.privacyAuditPath,
      readingReportPath: artifacts.readingReportPath,
      ragIndexPath: artifacts.ragIndexPath,
    });
    emit({ phase: "done", message: `已完成：${outputPath}` });
    await memoryLog.write(logPath);
    if (!options.keepIntermediate) {
      await removePath(zipPath);
    }
    return {
      status: "done",
      outputPath,
      qaPath,
      logPath,
      markdownPath: options.keepIntermediate ? markdownPath : undefined,
      translatedMarkdownPath: options.keepIntermediate ? translatedMarkdownPath : undefined,
      cacheKey,
      historyPath: join(options.cacheDir, "history.json"),
      mineruBatchId,
      artifacts,
    };
  } catch (error) {
    memoryLog.error(error instanceof Error ? error.message : String(error));
    await ensureDirectory(dirname(logPath));
    await memoryLog.write(logPath);
    throw error;
  }
}

export function makeDefaultCacheDir(appDataDir: string): string {
  return join(appDataDir, "中文文献翻译器", "cache");
}

export function makeDefaultOutputDir(homeDir: string): string {
  return join(homeDir, "Documents", "中文文献");
}

export function makeConfigHash(value: unknown): string {
  return sha256Hex(JSON.stringify(value));
}

export async function ensureOutputDir(path: string): Promise<void> {
  if (!(await exists(path))) {
    await ensureDirectory(path);
  }
}

async function resolveGlossary(options: PipelineOptions): Promise<GlossaryEntry[]> {
  const inline = normalizeGlossary(options.glossary || []);
  if (!options.glossaryPath) {
    return inline;
  }
  try {
    const text = await readText(options.glossaryPath);
    return normalizeGlossary([...inline, ...parseGlossaryText(text)]);
  } catch {
    return inline;
  }
}

function parseGlossaryText(text: string): GlossaryEntry[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const parts = line.includes("=") ? line.split("=") : line.split(",");
      return { source: parts[0]?.trim() || "", target: parts.slice(1).join("=").trim() };
    });
}

function normalizeGlossary(entries: GlossaryEntry[]): GlossaryEntry[] {
  const seen = new Set<string>();
  const normalized: GlossaryEntry[] = [];
  for (const entry of entries) {
    const source = entry.source?.trim();
    const target = entry.target?.trim();
    if (!source || !target) {
      continue;
    }
    const key = source.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push({ source, target });
  }
  return normalized;
}

function normalizeOutputMode(mode: PipelineOptions["outputMode"]): WordOutputMode {
  if (mode === "bilingual-table" || mode === "source-then-zh") {
    return mode;
  }
  return "zh-only";
}

function normalizeTemplatePreset(preset: PipelineOptions["templatePreset"]): WordTemplatePreset {
  if (
    preset === "intensive-reading" ||
    preset === "coursework" ||
    preset === "review-material" ||
    preset === "translation-only"
  ) {
    return preset;
  }
  return "translation-only";
}

interface Checkpoint {
  mineruBatchId?: string;
  fullZipUrl?: string;
}

async function readCheckpoint(taskDir: string): Promise<Checkpoint> {
  return readJSON<Checkpoint>(join(taskDir, "checkpoint.json"), {});
}

async function writeCheckpoint(taskDir: string, checkpoint: Checkpoint): Promise<void> {
  await writeTextAtomic(join(taskDir, "checkpoint.json"), JSON.stringify(checkpoint, null, 2));
}

function makeQASummary(report: ReturnType<typeof createCNWordQAReport>): PipelineHistoryEntry["qaSummary"] {
  return {
    critical: report.criticalFindings.length,
    warnings: report.warnings.length,
    notes: report.notes.length,
    fidelity: report.stats.fidelity,
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function writeHistory(
  options: PipelineOptions,
  partial: Omit<
    PipelineHistoryEntry,
    | "translator"
    | "outputMode"
    | "templatePreset"
    | "glossaryHash"
    | "createdAt"
    | "updatedAt"
  >,
): Promise<void> {
  const now = new Date().toISOString();
  await putHistoryEntry(options.cacheDir, {
    ...partial,
    translator: {
      kind: options.translator.kind,
      endpoint: options.translator.endpoint ? sanitizeForLocalArtifacts(options.translator.endpoint) : undefined,
      model: options.translator.model,
    },
    outputMode: normalizeOutputMode(options.outputMode),
    templatePreset: normalizeTemplatePreset(options.templatePreset),
    glossaryHash: makeConfigHash(options.glossary || []),
    createdAt: now,
    updatedAt: now,
  });
}

async function readHistoryForArtifacts(cacheDir: string): Promise<PipelineHistoryEntry[]> {
  return readJSON<PipelineHistoryEntry[]>(join(cacheDir, "history.json"), []);
}

async function maybeWriteCachedArtifacts(options: {
  normalizedOptions: PipelineOptions;
  sourceFile: string;
  outputPath: string;
  taskDir: string;
  history: PipelineHistoryEntry[];
  translatorName: string;
  mineruBatchId?: string;
  markdownPath?: string;
  translatedMarkdownPath?: string;
}): Promise<PipelineHistoryEntry["artifacts"] | undefined> {
  if (!options.markdownPath || !options.translatedMarkdownPath) {
    return undefined;
  }
  if (!(await exists(options.markdownPath)) || !(await exists(options.translatedMarkdownPath))) {
    return undefined;
  }
  return writePipelineArtifacts({
    sourceFile: options.sourceFile,
    sourceMarkdown: await readText(options.markdownPath),
    translatedMarkdown: await readText(options.translatedMarkdownPath),
    outputPath: options.outputPath,
    taskDir: options.taskDir,
    history: options.history,
    translatorName: options.translatorName,
    mineruBatchId: options.mineruBatchId,
  });
}

function translatorLabel(options: PipelineOptions): string {
  return sanitizeForLocalArtifacts(options.translator.model || options.translator.endpoint || options.translator.kind);
}
