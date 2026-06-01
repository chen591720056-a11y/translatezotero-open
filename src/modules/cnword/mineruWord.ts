import { config } from "../../../package.json";
import { getPref, setPref } from "../../utils/prefs";
import type { TranslateTask } from "../../utils/task";
import {
  assertFileSizeAllowed,
  downloadMinerUZip,
  MinerUProgress,
  MinerUSource,
  submitAndWaitMinerU,
} from "./mineruClient";
import { extractMinerUZip, writeMarkdownDocx } from "./docxWriter";
import { translateMarkdownToChinese } from "./markdownTranslate";
import {
  CNWORD_DEBUG_MODE,
  CNWORD_GLOSSARY_VERSION,
  CNWORD_PIPELINE_VERSION,
  CNWORD_PROMPT_VERSION,
  createCNWordQAReport,
  hasBlockingFindings,
  runFinalMarkdownQA,
} from "./qa";
import {
  baseName,
  exists,
  extensionOf,
  fileStat,
  getCacheRoot,
  getExportsRoot,
  joinPath,
  readBytes,
  readJSONOrRepair,
  removePath,
  safeFilename,
  sha256Hex,
  writeTextAtomic,
} from "./storage";

export interface MinerUDocumentRecord {
  schemaVersion: "cnword-v5";
  key: string;
  source: string;
  sourceKind: "url" | "file";
  outputPath: string;
  title: string;
  service: string;
  batchId?: string;
  fullZipUrl?: string;
  createdAt: string;
  updatedAt: string;
  cacheHitCount?: number;
  lastCacheHitAt?: string;
}

export interface ChineseWordItemSummary {
  status: "missing" | "ready" | "blocked" | "stale";
  title: string;
  outputPath?: string;
  qaPath?: string;
  updatedAt?: string;
  service?: string;
  cacheHitCount: number;
  lastCacheHitAt?: string;
  qa: {
    critical: number;
    warnings: number;
    notes: number;
  };
  stats?: ReturnType<typeof createCNWordQAReport>["stats"];
  historyCount: number;
}

type ProjectGlossaryMap = Record<string, string>;

interface PendingItemSource {
  path: string;
  name: string;
  parentItem?: Zotero.Item;
}

const RECORDS_FILE = "mineru-documents.json";
const PIPELINE_VERSION = CNWORD_PIPELINE_VERSION;
let recordsTail: Promise<unknown> = Promise.resolve();

class MinerUWordQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;

  enqueue<T>(task: (queueSize: number) => Promise<T>): Promise<T> {
    this.pending += 1;
    const queueSize = this.pending;
    const run = this.tail.then(() => task(queueSize), () => task(queueSize));
    this.tail = run.finally(() => {
      this.pending -= 1;
    });
    return run;
  }

  get size(): number {
    return this.pending;
  }
}

const queue = new MinerUWordQueue();

export async function generateChineseWordForUrl(
  url: string,
  force = false,
): Promise<string> {
  const source = await makeUrlSource(url);
  return queue.enqueue((queueSize) =>
    runMinerUWordJob(source, { force, queueSize }),
  );
}

export async function generateChineseWordForItems(
  items: Zotero.Item[],
  force = false,
): Promise<void> {
  for (const item of items) {
    const pendingSource = await makeItemSource(item);
    if (!pendingSource) {
      showStatus("MinerU CN Word", "No local attachment file found for selected item.", true);
      continue;
    }
    void queue
      .enqueue(async (queueSize) => {
        const source = await hydrateItemSource(pendingSource);
        return runMinerUWordJob(source, {
          force,
          queueSize,
          parentItem: pendingSource.parentItem,
        });
      })
      .catch((error) => {
        showStatus("MinerU CN Word", String(error), true);
      });
  }
}

export async function promptUrlAndGenerateChineseWord(force = false) {
  const win = Zotero.getMainWindow();
  const prompt = (win as any).prompt || (globalThis as any).prompt;
  const url = prompt?.("MinerU URL", "https://");
  if (!url || !/^https?:\/\//i.test(url.trim())) {
    return;
  }
  void generateChineseWordForUrl(url.trim(), force).catch((error) => {
    showStatus("MinerU CN Word", String(error), true);
  });
}

export async function openChineseWordExportDirectory(): Promise<void> {
  try {
    const directory = await getExportsRoot();
    await revealPath(directory);
    showStatus("MinerU CN Word", `Opened export directory: ${directory}`);
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function openChineseWordHistoryRecords(): Promise<void> {
  try {
    await launchPath(await getRecordsPath());
    showStatus("MinerU CN Word", "Opened Chinese Word history records.");
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function openLatestChineseWordForItem(item: Zotero.Item): Promise<void> {
  try {
    const record = await getLatestChineseWordRecordForItem(item, { requireOutput: true });
    if (!record) {
      showStatus("MinerU CN Word", "No Chinese Word output found for the selected item.", true);
      return;
    }
    await launchPath(record.outputPath);
    showStatus("MinerU CN Word", `Opened Word output: ${record.outputPath}`);
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function openLatestChineseWordQAReportForItem(
  item: Zotero.Item,
): Promise<void> {
  try {
    const record = await getLatestChineseWordRecordForItem(item, { requireQA: true });
    if (!record) {
      showStatus("MinerU CN Word", "No QA report found for the selected item.", true);
      return;
    }
    await launchPath(getChineseWordQAPath(record.outputPath));
    showStatus("MinerU CN Word", `Opened QA report: ${getChineseWordQAPath(record.outputPath)}`);
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function copyLatestChineseWordPathForItem(
  item: Zotero.Item,
): Promise<void> {
  try {
    const record = await getLatestChineseWordRecordForItem(item, { requireOutput: true });
    if (!record) {
      showStatus("MinerU CN Word", "No Chinese Word output found for the selected item.", true);
      return;
    }
    copyTextToClipboard(record.outputPath);
    showStatus("MinerU CN Word", `Copied Word path: ${record.outputPath}`);
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function getChineseWordItemSummary(
  item: Zotero.Item,
): Promise<ChineseWordItemSummary> {
  const pendingSource = await makeItemSource(item);
  const title = String((item as any).getField?.("title") || pendingSource?.name || "Untitled");
  if (!pendingSource) {
    return emptySummary(title);
  }
  const sourcePath = normalizeFilePath(pendingSource.path);
  const records = await withRecordsLock(async () => Object.values(await readRecords()));
  const matches = records
    .filter(
      (record) =>
        record.sourceKind === "file" && normalizeFilePath(record.source) === sourcePath,
    )
    .sort((a, b) => recordTimestamp(b) - recordTimestamp(a));
  const latest = matches[0];
  if (!latest) {
    return { ...emptySummary(title), historyCount: 0 };
  }
  const outputExists = await exists(latest.outputPath);
  const qaPath = getQAPath(latest.outputPath);
  const qaReport = await readQAReportSafe(qaPath);
  const critical = qaReport?.criticalFindings.length || 0;
  return {
    status: critical > 0 ? "blocked" : outputExists ? "ready" : "stale",
    title: latest.title || title,
    outputPath: latest.outputPath,
    qaPath,
    updatedAt: latest.updatedAt,
    service: latest.service,
    cacheHitCount: latest.cacheHitCount || 0,
    lastCacheHitAt: latest.lastCacheHitAt,
    qa: {
      critical,
      warnings: qaReport?.warnings.length || 0,
      notes: qaReport?.notes.length || 0,
    },
    stats: qaReport?.stats,
    historyCount: matches.length,
  };
}

export async function configureChineseWordProjectGlossary(
  item?: Zotero.Item,
): Promise<void> {
  const win = Zotero.getMainWindow();
  const prompt = (win as any).prompt || (globalThis as any).prompt;
  const scope = getProjectGlossaryScope(item);
  const current = getProjectGlossaryMap()[scope.key] || "";
  const value = prompt?.(
    `Chinese Word glossary for ${scope.label}`,
    current || String(getPref("cnWordGlossaryPath") || ""),
  );
  if (value === null || typeof value === "undefined") {
    return;
  }
  const map = getProjectGlossaryMap();
  const trimmed = String(value).trim();
  if (trimmed) {
    map[scope.key] = trimmed;
  } else {
    delete map[scope.key];
  }
  setPref("cnWordProjectGlossaries", JSON.stringify(map));
  showStatus(
    "MinerU CN Word",
    trimmed
      ? `Saved ${scope.label} glossary: ${trimmed}`
      : `Cleared ${scope.label} glossary override.`,
  );
}

export async function rerunChineseWordFigureOcrForItem(
  item: Zotero.Item,
): Promise<void> {
  showStatus(
    "MinerU CN Word",
    "Figure OCR local rerun requested. Rebuilding this item with fresh MinerU output.",
  );
  await generateChineseWordForItems([item], true);
}

export async function openChineseWordVersionCompareForItem(
  item: Zotero.Item,
): Promise<void> {
  try {
    const records = await getHistoryForItem(item);
    if (records.length < 2) {
      showStatus("MinerU CN Word", "Need at least two Word versions to compare.", true);
      return;
    }
    const latest = records[0];
    const previous = records[1];
    const reportPath = `${latest.outputPath}.compare.html`;
    await writeTextAtomic(
      reportPath,
      makeVersionCompareHtml(latest, previous),
    );
    await launchPath(reportPath);
    showStatus("MinerU CN Word", `Opened version comparison: ${reportPath}`);
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function openChineseWordPrivacyAuditForItem(
  item: Zotero.Item,
): Promise<void> {
  try {
    const record = await getLatestChineseWordRecordForItem(item, { requireOutput: true });
    if (!record) {
      showStatus("MinerU CN Word", "No Chinese Word output found for privacy audit.", true);
      return;
    }
    const auditPath = `${record.outputPath}.privacy-audit.html`;
    await writeTextAtomic(auditPath, makePrivacyAuditHtml(record));
    await launchPath(auditPath);
    showStatus("MinerU CN Word", `Opened privacy audit: ${auditPath}`);
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function exportChineseWordMarkdownHtmlForItem(
  item: Zotero.Item,
): Promise<void> {
  try {
    const record = await getLatestChineseWordRecordForItem(item, { requireOutput: true });
    if (!record) {
      showStatus("MinerU CN Word", "No Chinese Word output found to export.", true);
      return;
    }
    const markdownPath = `${record.outputPath}.summary.md`;
    const htmlPath = `${record.outputPath}.summary.html`;
    const markdown = makeRecordMarkdown(record);
    await writeTextAtomic(markdownPath, markdown);
    await writeTextAtomic(htmlPath, makeRecordHtml(record, markdown));
    await launchPath(htmlPath);
    showStatus("MinerU CN Word", `Exported Markdown/HTML: ${htmlPath}`);
  } catch (error) {
    showStatus("MinerU CN Word", String(error), true);
  }
}

export async function getLatestChineseWordRecordForItem(
  item: Zotero.Item,
  options: { requireOutput?: boolean; requireQA?: boolean } = {},
): Promise<MinerUDocumentRecord | null> {
  const pendingSource = await makeItemSource(item);
  if (!pendingSource) {
    return null;
  }
  const sourcePath = normalizeFilePath(pendingSource.path);
  const records = await withRecordsLock(async () => Object.values(await readRecords()));
  const matches: MinerUDocumentRecord[] = [];
  for (const record of records) {
    if (record.sourceKind !== "file" || normalizeFilePath(record.source) !== sourcePath) {
      continue;
    }
    if (options.requireOutput && !(await exists(record.outputPath))) {
      continue;
    }
    if (options.requireQA && !(await exists(getQAPath(record.outputPath)))) {
      continue;
    }
    matches.push(record);
  }
  matches.sort((a, b) => recordTimestamp(b) - recordTimestamp(a));
  return matches[0] || null;
}

export function getChineseWordQAPath(outputPath: string): string {
  return getQAPath(outputPath);
}

export async function clearMinerUDocumentRecords(): Promise<void> {
  await withRecordsLock(async () => {
    await removePath(joinPath(await getCacheRoot(), RECORDS_FILE));
  });
}

async function runMinerUWordJob(
  source: MinerUSource,
  options: {
    force: boolean;
    queueSize: number;
    parentItem?: Zotero.Item;
  },
): Promise<string> {
  const status = new JobStatus(source.name);
  status.update(`Queued. Jobs waiting/running: ${options.queueSize}.`);
  try {
    const key = await getDocumentKey(source);
    const outputPath = await getOutputPath(source, key);
    const existing = await getDocumentRecord(key);
    if (
      !options.force &&
      existing &&
      existing.service === getTranslateService() &&
      existing.outputPath === outputPath &&
      (await exists(existing.outputPath))
    ) {
      const cacheHitRecord = {
        ...existing,
        cacheHitCount: (existing.cacheHitCount || 0) + 1,
        lastCacheHitAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await putDocumentRecord(cacheHitRecord);
      if (options.parentItem) {
        await writeChineseWordNoteForItem(options.parentItem, cacheHitRecord);
      }
      status.update(`Using cached DOCX: ${existing.outputPath}`);
      return existing.outputPath;
    }

    if (source.kind === "url") {
      status.update("Submitting URL. MinerU limits files to 200 MB and 200 pages.");
    } else {
      assertFileSizeAllowed(source.size);
    }

    const minerUResult = await submitAndWaitMinerU(source, {
      force: options.force,
      onProgress: (progress) => status.update(formatProgress(progress)),
    });

    status.update("Downloading MinerU zip.");
    const zipBuffer = await downloadMinerUZip(minerUResult.fullZipUrl);
    const zipContent = extractMinerUZip(zipBuffer);
    const qaReport = createCNWordQAReport(source.name);
    const qaPath = getQAPath(outputPath);

    status.update("Translating MinerU Markdown to Simplified Chinese.");
    const translatedMarkdown = await translateMarkdownToChinese(
      zipContent.markdown,
      (text) => translateText(text),
      (message) => status.update(message),
      qaReport,
    );

    runFinalMarkdownQA(zipContent.markdown, translatedMarkdown, qaReport);
    if (hasBlockingFindings(qaReport)) {
      await removePath(outputPath);
      await writeQAReport(qaPath, qaReport);
      throw new Error(
        `CN Word QA blocked DOCX output: ${qaReport.criticalFindings
          .map((finding) => finding.rule)
          .join(", ")}. QA report: ${qaPath}`,
      );
    }

    status.update("Generating DOCX with embedded images.");
    await writeMarkdownDocx(translatedMarkdown, zipContent.images, outputPath, {
      qaReport,
    });
    if (hasBlockingFindings(qaReport)) {
      await removePath(outputPath);
      await writeQAReport(qaPath, qaReport);
      throw new Error(
        `CN Word QA blocked DOCX output: ${qaReport.criticalFindings
          .map((finding) => finding.rule)
          .join(", ")}. QA report: ${qaPath}`,
      );
    }
    await writeQAReport(qaPath, qaReport);
    const record: MinerUDocumentRecord = {
      schemaVersion: PIPELINE_VERSION,
      key,
      source: source.kind === "url" ? source.url : source.path,
      sourceKind: source.kind,
      outputPath,
      title: source.name,
      service: getTranslateService(),
      batchId: minerUResult.batchId,
      fullZipUrl: minerUResult.fullZipUrl,
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      cacheHitCount: existing?.cacheHitCount || 0,
      lastCacheHitAt: existing?.lastCacheHitAt,
    };
    await putDocumentRecord(record);

    if (options.parentItem) {
      await attachDocx(options.parentItem, outputPath);
      await writeChineseWordNoteForItem(options.parentItem, record);
    }
    status.update(`Done: ${outputPath}`, true);
    return outputPath;
  } catch (error) {
    status.update(error instanceof Error ? error.message : String(error), true);
    throw error;
  }
}

async function translateText(text: string): Promise<string> {
  const maxAttempts = 5;
  let lastError = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const task = makeCNWordTranslateTask(text);
    await addon.data.translate.services.runTranslationTask(task, {
      noDisplay: true,
      noCache: true,
      noCheckZoteroItemLanguage: true,
    });
    if (task.status === "success" && task.result) {
      return cleanTranslationResult(task.result);
    }
    lastError = task.result || "Translation service failed.";
    if (attempt < maxAttempts) {
      await Zotero.Promise.delay(1500 * attempt * attempt);
    }
  }
  throw new Error(lastError);
}

function makeCNWordTranslateTask(raw: string): TranslateTask {
  return {
    id: `cnword-${Zotero.Utilities.randomString()}-${Date.now()}`,
    type: "custom",
    raw,
    result: "",
    audio: [],
    service: getTranslateService(),
    candidateServices: [],
    itemId: undefined,
    langfrom: getCNWordSourceLanguage(),
    langto: "zh-CN",
    status: "waiting",
    extraTasks: [],
    silent: true,
    callerID: config.addonID,
  };
}

function cleanTranslationResult(result: string): string {
  return result
    .replace(/<\/?(details|summary)>/gi, "")
    .replace(/```(?:mermaid|markdown|html)?/gi, "")
    .replace(/^\s*(翻译结果|译文|Translation)\s*[:：]\s*/i, "")
    .trim();
}

function getCNWordSourceLanguage(): string {
  return String(getPref("sourceLanguage") || "en-US");
}

async function makeUrlSource(url: string): Promise<MinerUSource> {
  const name = safeFilename(safeDecodeURIComponent(url.split("/").pop() || "document.pdf"));
  return {
    kind: "url",
    url,
    name: name.includes(".") ? name : `${name}.pdf`,
    dataId: `url-${(await sha256Hex(url)).slice(0, 24)}`,
  };
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function makeItemSource(item: Zotero.Item): Promise<PendingItemSource | null> {
  const attachment = await findAttachment(item);
  if (!attachment) {
    return null;
  }
  const path = await getAttachmentPath(attachment);
  if (!path) {
    return null;
  }
  const parentItem = getParentItem(item, attachment);
  const name =
    baseName(path) ||
    safeFilename(String((attachment as any).getField?.("title") || "document.pdf"));
  return {
    path,
    name,
    parentItem,
  };
}

async function hydrateItemSource(
  pendingSource: PendingItemSource,
): Promise<MinerUSource> {
  const stat = await fileStat(pendingSource.path);
  assertFileSizeAllowed(Number(stat.size || 0));
  const bytes = await readBytes(pendingSource.path);
  const dataId = `file-${(
    await sha256Hex(`${pendingSource.path}:${stat.size}:${stat.lastModified}`)
  ).slice(0, 24)}`;
  return {
    kind: "file",
    path: pendingSource.path,
    name: pendingSource.name,
    uploadName: makeMinerUUploadName(dataId, pendingSource.name),
    dataId,
    bytes,
    size: stat.size || bytes.byteLength,
  };
}

async function findAttachment(item: Zotero.Item): Promise<Zotero.Item | null> {
  if ((item as any).isAttachment?.()) {
    return item;
  }
  const attachmentIds = ((item as any).getAttachments?.() || []) as number[];
  for (const id of attachmentIds) {
    const attachment = Zotero.Items.get(id);
    const path = await getAttachmentPath(attachment);
    if (path && isSupportedAttachment(path)) {
      return attachment;
    }
  }
  return null;
}

async function getAttachmentPath(item: Zotero.Item): Promise<string | null> {
  const anyItem = item as any;
  const directPath =
    normalizePathValue(await anyItem.getFilePathAsync?.()) ||
    normalizePathValue(anyItem.getFilePath?.());
  if (directPath && (await pathExistsSafe(directPath))) {
    return directPath;
  }

  const rawAttachmentPath = normalizePathValue(anyItem.attachmentPath);
  const resolvedPath = normalizePathValue(
    (Zotero as any).Attachments?.resolveRelativePath?.(rawAttachmentPath),
  );
  const fallbackPath = resolvedPath || rawAttachmentPath;
  if (fallbackPath && isAbsolutePathLike(fallbackPath) && (await pathExistsSafe(fallbackPath))) {
    return fallbackPath;
  }
  return null;
}

function getParentItem(
  selectedItem: Zotero.Item,
  attachment: Zotero.Item,
): Zotero.Item | undefined {
  if ((selectedItem as any).isRegularItem?.()) {
    return selectedItem;
  }
  const parentID = (attachment as any).parentItemID;
  return parentID ? Zotero.Items.get(parentID) : undefined;
}

async function attachDocx(parentItem: Zotero.Item, outputPath: string) {
  if (await hasOutputAttachment(parentItem, outputPath)) {
    return;
  }
  const file = pathToLocalFile(outputPath);
  if (!file || !(Zotero as any).Attachments?.importFromFile) {
    return;
  }
  await (Zotero as any).Attachments.importFromFile({
    file,
    parentItemID: (parentItem as any).id,
  });
}

async function revealPath(path: string): Promise<void> {
  const zoteroFile = (Zotero as any).File;
  const file = pathToLocalFile(path);
  if (!file) {
    throw new Error("Cannot create local file handle for export directory.");
  }
  if (typeof zoteroFile?.reveal === "function") {
    await zoteroFile.reveal(path);
    return;
  }
  if (typeof zoteroFile?.showInFolder === "function") {
    await zoteroFile.showInFolder(path);
    return;
  }
  if (typeof zoteroFile?.launchFile === "function") {
    await zoteroFile.launchFile(path);
    return;
  }
  if (typeof file.reveal === "function") {
    file.reveal();
    return;
  }
  if (typeof file.launch === "function") {
    file.launch();
    return;
  }
  throw new Error("No supported method is available to open the export directory.");
}

async function launchPath(path: string): Promise<void> {
  const zoteroFile = (Zotero as any).File;
  const file = pathToLocalFile(path);
  if (!file) {
    throw new Error("Cannot create local file handle.");
  }
  if (typeof zoteroFile?.launchFile === "function") {
    await zoteroFile.launchFile(path);
    return;
  }
  if (typeof file.launch === "function") {
    file.launch();
    return;
  }
  await revealPath(path);
}

function copyTextToClipboard(text: string): void {
  const utilities = (Zotero as any).Utilities;
  if (typeof utilities?.Internal?.copyTextToClipboard === "function") {
    utilities.Internal.copyTextToClipboard(text);
    return;
  }
  const components = (globalThis as any).Components;
  const helper = components?.classes?.["@mozilla.org/widget/clipboardhelper;1"]?.getService(
    components.interfaces.nsIClipboardHelper,
  );
  if (helper?.copyString) {
    helper.copyString(text);
    return;
  }
  throw new Error("No supported clipboard API is available.");
}

function pathToLocalFile(path: string): any {
  const zoteroFile = (Zotero as any).File;
  const file =
    zoteroFile?.pathToFile?.(path) ||
    (globalThis as any).Components?.classes?.["@mozilla.org/file/local;1"]
      ?.createInstance((globalThis as any).Components.interfaces.nsIFile);
  if (file?.initWithPath && !file.path) {
    file.initWithPath(path);
  }
  return file;
}

async function hasOutputAttachment(
  parentItem: Zotero.Item,
  outputPath: string,
): Promise<boolean> {
  const outputName = baseName(outputPath);
  const normalizedOutput = normalizeFilePath(outputPath);
  const attachmentIds = ((parentItem as any).getAttachments?.() || []) as number[];
  for (const id of attachmentIds) {
    const attachment = Zotero.Items.get(id);
    const title = String((attachment as any).getField?.("title") || "");
    if (title === outputName) {
      return true;
    }
    const path = await getAttachmentPath(attachment);
    if (path && normalizeFilePath(path) === normalizedOutput) {
      return true;
    }
  }
  return false;
}

async function getDocumentKey(source: MinerUSource): Promise<string> {
  const service = getTranslateService();
  const exportRoot = await getExportsRoot();
  const optionsHash = await getCNWordOptionsHash();
  const common = {
    schemaVersion: PIPELINE_VERSION,
    translatorProvider: service,
    glossaryVersion: CNWORD_GLOSSARY_VERSION,
    promptVersion: CNWORD_PROMPT_VERSION,
    optionsHash,
    exportRoot,
  };
  if (source.kind === "url") {
    const sourcePdfHash = await sha256Hex(source.url);
    return sha256Hex(
      JSON.stringify({
        ...common,
        kind: "url",
        url: source.url,
        sourcePdfHash,
      }),
    );
  }
  const stat = await fileStat(source.path);
  const sourcePdfHash = await sha256Hex(source.bytes);
  return sha256Hex(
    JSON.stringify({
      ...common,
      kind: "file",
      path: source.path,
      size: stat.size,
      lastModified: stat.lastModified,
      sourcePdfHash,
    }),
  );
}

async function getCNWordOptionsHash(): Promise<string> {
  return sha256Hex(
    JSON.stringify({
      debugMode: CNWORD_DEBUG_MODE,
      wordMode: getCNWordMode(),
      templatePath: getCNWordTemplatePath(),
      glossaryPath: getCNWordGlossaryPath(),
      figureOcrPolicy: "drop",
      failurePolicy: "keep-original",
      properNamePolicy: "preserve-english",
      tablePolicy: "official-table-only",
      referencePolicy: "preserve-reference-content",
    }),
  );
}

async function getOutputPath(source: MinerUSource, key: string): Promise<string> {
  const root = await getExportsRoot();
  const ext = extensionOf(source.name);
  const base = safeFilename(source.name.replace(new RegExp(`\\.${ext}$`, "i"), ""));
  return joinPath(root, `${base || "document"}-${key.slice(0, 12)}.zh-CN.docx`);
}

function getQAPath(outputPath: string): string {
  return `${outputPath}.qa.json`;
}

async function writeQAReport(
  path: string,
  report: ReturnType<typeof createCNWordQAReport>,
): Promise<void> {
  await writeTextAtomic(path, JSON.stringify(report, null, 2));
}

async function getDocumentRecord(
  key: string,
): Promise<MinerUDocumentRecord | null> {
  return withRecordsLock(async () => {
    const records = await readRecords();
    return records[key] || null;
  });
}

async function putDocumentRecord(record: MinerUDocumentRecord): Promise<void> {
  await withRecordsLock(async () => {
    const records = await readRecords();
    records[record.key] = record;
    await writeTextAtomic(
      await getRecordsPath(),
      JSON.stringify(records, null, 2),
    );
  });
}

async function readRecords(): Promise<Record<string, MinerUDocumentRecord>> {
  const read = await readJSONOrRepair<Record<string, MinerUDocumentRecord>>(
    await getRecordsPath(),
    {},
  );
  return read.value;
}

async function getRecordsPath(): Promise<string> {
  return joinPath(await getCacheRoot(), RECORDS_FILE);
}

function getTranslateService(): string {
  return String(getPref("translateSource") || "");
}

function getCNWordMode(): string {
  const mode = String(getPref("cnWordMode") || "standard");
  return /^(fast|standard|strict)$/.test(mode) ? mode : "standard";
}

function getCNWordTemplatePath(): string {
  return String(getPref("cnWordTemplatePath") || "").trim();
}

function getCNWordGlossaryPath(): string {
  const scopedPath = getScopedGlossaryPath();
  return scopedPath || String(getPref("cnWordGlossaryPath") || "").trim();
}

function isSupportedAttachment(path: string): boolean {
  return /^(pdf|doc|docx|ppt|pptx|xls|xlsx|png|jpe?g|jp2|webp|gif|bmp|html)$/i.test(
    extensionOf(path),
  );
}

function makeMinerUUploadName(dataId: string, originalName: string): string {
  const ext = extensionOf(originalName) || "pdf";
  return `${dataId}.${ext.replace(/[^a-z0-9]+/gi, "").slice(0, 12) || "pdf"}`;
}

function normalizePathValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeFilePath(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

function recordTimestamp(record: MinerUDocumentRecord): number {
  const updated = Date.parse(record.updatedAt || "");
  if (Number.isFinite(updated)) {
    return updated;
  }
  const created = Date.parse(record.createdAt || "");
  return Number.isFinite(created) ? created : 0;
}

function withRecordsLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = recordsTail.then(operation, operation);
  recordsTail = run.catch(() => undefined);
  return run;
}

async function pathExistsSafe(path: string): Promise<boolean> {
  try {
    return await exists(path);
  } catch {
    return false;
  }
}

function isAbsolutePathLike(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\\\");
}

function formatProgress(progress: MinerUProgress): string {
  const suffix =
    typeof progress.queueSize === "number"
      ? ` Queue: ${progress.queueSize}.`
      : "";
  return `${progress.message}${suffix}`;
}

function showStatus(title: string, text: string, error = false) {
  new ztoolkit.ProgressWindow(title)
    .createLine({ text, type: error ? "fail" : "default" })
    .show(error ? 8000 : 5000);
}

function emptySummary(title: string): ChineseWordItemSummary {
  return {
    status: "missing",
    title,
    cacheHitCount: 0,
    qa: { critical: 0, warnings: 0, notes: 0 },
    historyCount: 0,
  };
}

async function getHistoryForItem(item: Zotero.Item): Promise<MinerUDocumentRecord[]> {
  const pendingSource = await makeItemSource(item);
  if (!pendingSource) {
    return [];
  }
  const sourcePath = normalizeFilePath(pendingSource.path);
  const records = await withRecordsLock(async () => Object.values(await readRecords()));
  return records
    .filter(
      (record) =>
        record.sourceKind === "file" && normalizeFilePath(record.source) === sourcePath,
    )
    .sort((a, b) => recordTimestamp(b) - recordTimestamp(a));
}

async function readQAReportSafe(
  path: string,
): Promise<ReturnType<typeof createCNWordQAReport> | null> {
  if (!(await exists(path))) {
    return null;
  }
  const read = await readJSONOrRepair<ReturnType<typeof createCNWordQAReport> | null>(
    path,
    null,
  );
  return read.value;
}

async function writeChineseWordNoteForItem(
  parentItem: Zotero.Item,
  record: MinerUDocumentRecord,
): Promise<void> {
  const noteHtml = makeChineseWordNoteHtml(record);
  const marker = `data-cnword-key="${escapeHtml(record.key)}"`;
  const noteIds = ((parentItem as any).getNotes?.() || []) as number[];
  for (const id of noteIds) {
    const note = Zotero.Items.get(id) as any;
    const existing = String(note?.getNote?.() || "");
    if (existing.includes(marker)) {
      note.setNote(noteHtml);
      await note.saveTx?.();
      return;
    }
  }
  const note = new (Zotero as any).Item("note");
  note.parentItemID = (parentItem as any).id;
  note.libraryID = (parentItem as any).libraryID;
  note.setNote(noteHtml);
  await note.saveTx?.();
}

function makeChineseWordNoteHtml(record: MinerUDocumentRecord): string {
  return [
    `<div data-cnword-key="${escapeHtml(record.key)}">`,
    "<h2>Chinese Word Export</h2>",
    `<p><b>Status:</b> Done</p>`,
    `<p><b>Updated:</b> ${escapeHtml(record.updatedAt)}</p>`,
    `<p><b>Word:</b> ${escapeHtml(record.outputPath)}</p>`,
    `<p><b>QA:</b> ${escapeHtml(getQAPath(record.outputPath))}</p>`,
    `<p><b>Service:</b> ${escapeHtml(record.service || "")}</p>`,
    "</div>",
  ].join("");
}

function getProjectGlossaryScope(item?: Zotero.Item): { key: string; label: string } {
  const collectionId = getSelectedCollectionId();
  if (collectionId) {
    return { key: `collection:${collectionId}`, label: `collection ${collectionId}` };
  }
  const libraryID = Number((item as any)?.libraryID || Zotero.Libraries?.userLibraryID || 0);
  return { key: `library:${libraryID}`, label: `library ${libraryID || "default"}` };
}

function getScopedGlossaryPath(): string {
  const scope = getProjectGlossaryScope();
  return (getProjectGlossaryMap()[scope.key] || "").trim();
}

function getProjectGlossaryMap(): ProjectGlossaryMap {
  try {
    const value = JSON.parse(String(getPref("cnWordProjectGlossaries") || "{}"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function getSelectedCollectionId(): number {
  const pane = ztoolkit.getGlobal("ZoteroPane");
  const collectionsView = pane?.collectionsView as any;
  const collection =
    pane?.getSelectedCollection?.() ||
    collectionsView?.selectedTreeRow?.ref ||
    collectionsView?.selection?.focused;
  return Number(collection?.id || collection?.ref?.id || 0);
}

function makeVersionCompareHtml(
  latest: MinerUDocumentRecord,
  previous: MinerUDocumentRecord,
): string {
  return wrapHtml(
    "Chinese Word Version Compare",
    `<table><tr><th></th><th>Latest</th><th>Previous</th></tr>
<tr><td>Updated</td><td>${escapeHtml(latest.updatedAt)}</td><td>${escapeHtml(previous.updatedAt)}</td></tr>
<tr><td>Word</td><td>${escapeHtml(latest.outputPath)}</td><td>${escapeHtml(previous.outputPath)}</td></tr>
<tr><td>QA</td><td>${escapeHtml(getQAPath(latest.outputPath))}</td><td>${escapeHtml(getQAPath(previous.outputPath))}</td></tr>
<tr><td>Service</td><td>${escapeHtml(latest.service || "")}</td><td>${escapeHtml(previous.service || "")}</td></tr>
</table>`,
  );
}

function makePrivacyAuditHtml(record: MinerUDocumentRecord): string {
  const rows = [
    ["Source kind", record.sourceKind],
    ["Source", record.source],
    ["MinerU batch", record.batchId || ""],
    ["MinerU zip URL stored", record.fullZipUrl ? "yes" : "no"],
    ["Translator service", record.service || ""],
    ["Local Word path", record.outputPath],
    ["Local QA path", getQAPath(record.outputPath)],
  ];
  return wrapHtml(
    "Chinese Word Privacy Audit",
    `<table>${rows
      .map(([key, value]) => `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(value)}</td></tr>`)
      .join("")}</table>`,
  );
}

function makeRecordMarkdown(record: MinerUDocumentRecord): string {
  return [
    `# Chinese Word Export`,
    ``,
    `- Title: ${record.title}`,
    `- Updated: ${record.updatedAt}`,
    `- Word: ${record.outputPath}`,
    `- QA: ${getQAPath(record.outputPath)}`,
    `- Service: ${record.service || ""}`,
    `- Cache hits: ${record.cacheHitCount || 0}`,
  ].join("\n");
}

function makeRecordHtml(record: MinerUDocumentRecord, markdown: string): string {
  return wrapHtml(
    "Chinese Word Markdown Export",
    `<pre>${escapeHtml(markdown)}</pre><p>Source: ${escapeHtml(record.source)}</p>`,
  );
}

function wrapHtml(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(
    title,
  )}</title><style>body{font:14px system-ui,sans-serif;margin:24px;line-height:1.5}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px;text-align:left}pre{white-space:pre-wrap;background:#f6f6f6;padding:12px}</style></head><body><h1>${escapeHtml(
    title,
  )}</h1>${body}</body></html>`;
}

function escapeHtml(value: string): string {
  return String(value).replace(/[&<>"']/g, (char) => {
    const map: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[char] || char;
  });
}

class JobStatus {
  private readonly progressWindow: InstanceType<typeof ztoolkit.ProgressWindow>;

  constructor(name: string) {
    this.progressWindow = new ztoolkit.ProgressWindow("MinerU CN Word", {
      closeTime: -1,
    });
    this.progressWindow.createLine({ text: name, idx: 0 }).show();
  }

  update(message: string, close = false) {
    this.progressWindow
      .changeLine({ text: message, idx: 0, type: close ? "success" : "default" })
      .show(close ? 8000 : undefined);
  }
}
