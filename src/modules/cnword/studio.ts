import { getPref, setPref } from "../../utils/prefs";
import {
  getChineseWordItemSummary,
  getChineseWordQAPath,
  getLatestChineseWordRecordForItem,
  type ChineseWordItemSummary,
} from "./mineruWord";
import {
  getCacheRoot,
  getExportsRoot,
  joinPath,
  readJSONOrRepair,
  writeTextAtomic,
} from "./storage";

export type CNWordBatchTaskKind = "word" | "report" | "note" | "index";

export interface CNWordAutoTags {
  machineLearning: boolean;
  survivalAnalysis: boolean;
  tcga: boolean;
  review: boolean;
  reproducible: boolean;
}

export interface CNWordWorkspaceScope {
  key: string;
  label: string;
  type: "collection" | "library";
  id: number;
  libraryID: number;
  collectionID?: number;
  workspacePath: string;
}

export interface CNWordStudioItemStatus {
  reproducibilityScore: number;
  reportStatus: "missing" | "ready" | "blocked" | "stale";
  indexStatus: "missing" | "ready";
  autoTags: CNWordAutoTags;
  autoTagLabels: string[];
  workspaceLabel: string;
}

interface BatchQueueState {
  schemaVersion: "cnpaper-studio-v1";
  updatedAt: string;
  activeRunId?: string;
  runs: Record<string, BatchRunRecord>;
}

interface BatchRunRecord {
  id: string;
  scopeKey: string;
  scopeLabel: string;
  requestedAt: string;
  updatedAt: string;
  force: boolean;
  kinds: CNWordBatchTaskKind[];
  total: number;
  completed: number;
  failed: number;
  status: "queued" | "running" | "done" | "failed";
  entries: BatchEntryRecord[];
}

interface BatchEntryRecord {
  itemID: number;
  title: string;
  status: "queued" | "running" | "done" | "failed" | "skipped";
  message?: string;
  updatedAt?: string;
}

const BATCH_STATE_FILE = "cnpaper-studio-batch-queue.json";
const WORKSPACE_MAP_PREF = "cnWordWorkspaceMap";
const AUTO_TAGS_PREF = "cnWordEnableAutoTags";
const TAG_PREFIX = "CN Studio:";

const AUTO_TAG_RULES: Array<{
  key: keyof CNWordAutoTags;
  label: string;
  patterns: RegExp[];
}> = [
  {
    key: "machineLearning",
    label: `${TAG_PREFIX} machine learning`,
    patterns: [
      /\bmachine learning\b/i,
      /\bdeep learning\b/i,
      /\brandom forest\b/i,
      /\bsvm\b/i,
      /\bxgboost\b/i,
      /\blasso\b/i,
      /\bneural network\b/i,
      /\bcnn\b/i,
      /\btransformer\b/i,
      /机器学习|深度学习|随机森林|支持向量机|神经网络/,
    ],
  },
  {
    key: "survivalAnalysis",
    label: `${TAG_PREFIX} survival analysis`,
    patterns: [
      /\bsurvival analysis\b/i,
      /\bcox\b/i,
      /\bkaplan[- ]meier\b/i,
      /\boverall survival\b/i,
      /\bprogression[- ]free survival\b/i,
      /\bhazard ratio\b/i,
      /\bprognostic\b/i,
      /生存分析|预后|风险模型|风险评分/,
    ],
  },
  {
    key: "tcga",
    label: `${TAG_PREFIX} TCGA`,
    patterns: [
      /\bTCGA\b/i,
      /\bThe Cancer Genome Atlas\b/i,
      /\bGDC\b/i,
      /\bUCSC Xena\b/i,
      /\bLinkedOmics\b/i,
      /癌症基因组图谱/,
    ],
  },
  {
    key: "review",
    label: `${TAG_PREFIX} review`,
    patterns: [
      /\breview\b/i,
      /\bsystematic review\b/i,
      /\bmeta[- ]analysis\b/i,
      /\bscoping review\b/i,
      /综述|系统评价|荟萃分析/,
    ],
  },
  {
    key: "reproducible",
    label: `${TAG_PREFIX} reproducible`,
    patterns: [
      /\breproducib/i,
      /\breplicat/i,
      /\bgithub\b/i,
      /\bcode availability\b/i,
      /\bdata availability\b/i,
      /\bsupplementary code\b/i,
      /\bworkflow\b/i,
      /可复现|代码可用|数据可用|复现/,
    ],
  },
];

export async function runCNWordCollectionBatch(
  items: Zotero.Item[],
  kinds: CNWordBatchTaskKind[],
  options: { force?: boolean } = {},
): Promise<void> {
  const uniqueItems = uniqueRegularItems(items);
  if (!uniqueItems.length) {
    showStatus("CN Paper Studio", "No regular items found for batch processing.", true);
    return;
  }
  const scope = await getCNWordWorkspaceScope(uniqueItems[0]);
  const run: BatchRunRecord = {
    id: `batch-${Date.now()}-${Zotero.Utilities.randomString(6)}`,
    scopeKey: scope.key,
    scopeLabel: scope.label,
    requestedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    force: Boolean(options.force),
    kinds,
    total: uniqueItems.length,
    completed: 0,
    failed: 0,
    status: "queued",
    entries: uniqueItems.map((item) => ({
      itemID: Number((item as any).id || 0),
      title: getItemTitle(item),
      status: "queued",
    })),
  };

  await updateBatchState((state) => {
    state.activeRunId = run.id;
    state.runs[run.id] = run;
  });
  showStatus(
    "CN Paper Studio",
    `Queued ${uniqueItems.length} item(s) for ${scope.label}: ${kinds.join(", ")}.`,
  );

  void processBatchRun(run.id, uniqueItems).catch((error) => {
    showStatus("CN Paper Studio", String(error), true);
  });
}

export async function openCNWordBatchQueue(): Promise<void> {
  try {
    const state = await readBatchState();
    const outputPath = joinPath(await getCacheRoot(), "cnpaper-studio-batch-queue.html");
    await writeTextAtomic(outputPath, makeBatchQueueHtml(state));
    await launchPath(outputPath);
    showStatus("CN Paper Studio", "Opened CN Paper Studio batch queue.");
  } catch (error) {
    showStatus("CN Paper Studio", String(error), true);
  }
}

export async function applyCNWordAutoTagsForItems(
  items: Zotero.Item[],
): Promise<void> {
  if (getPref(AUTO_TAGS_PREF as any) === false) {
    showStatus("CN Paper Studio", "Automatic CN Paper Studio tags are disabled.");
    return;
  }
  const uniqueItems = uniqueRegularItems(items);
  let changed = 0;
  for (const item of uniqueItems) {
    const labels = getCNWordAutoTagLabels(item);
    for (const label of labels) {
      if (addTagIfMissing(item, label)) {
        changed += 1;
      }
    }
    if (labels.length) {
      await saveItem(item);
    }
  }
  showStatus(
    "CN Paper Studio",
    changed
      ? `Applied ${changed} automatic tag(s) to ${uniqueItems.length} item(s).`
      : "No new automatic tags were needed.",
  );
}

export async function configureCNWordWorkspaceMapping(
  item?: Zotero.Item,
): Promise<void> {
  try {
    const scope = await getCNWordWorkspaceScope(item);
    const map = getWorkspaceMap();
    const current = map[scope.key] || scope.workspacePath;
    const win = Zotero.getMainWindow();
    const prompt = (win as any).prompt || (globalThis as any).prompt;
    const value = prompt?.(`CN Paper Studio workspace for ${scope.label}`, current);
    if (value === null || typeof value === "undefined") {
      return;
    }
    const trimmed = String(value).trim();
    if (trimmed) {
      map[scope.key] = trimmed;
    } else {
      delete map[scope.key];
    }
    setPref(WORKSPACE_MAP_PREF as any, JSON.stringify(map));
    showStatus(
      "CN Paper Studio",
      trimmed
        ? `Mapped ${scope.label} workspace: ${trimmed}`
        : `Cleared workspace mapping for ${scope.label}.`,
    );
  } catch (error) {
    showStatus("CN Paper Studio", String(error), true);
  }
}

export async function openCNWordWorkspaceForItem(
  item?: Zotero.Item,
): Promise<void> {
  try {
    const scope = await getCNWordWorkspaceScope(item);
    await ensureWorkspaceIndex(scope, []);
    await launchPath(scope.workspacePath);
    showStatus("CN Paper Studio", `Opened workspace: ${scope.workspacePath}`);
  } catch (error) {
    showStatus("CN Paper Studio", String(error), true);
  }
}

export async function getCNWordWorkspaceScope(
  item?: Zotero.Item,
): Promise<CNWordWorkspaceScope> {
  const collection = getSelectedCollection();
  const libraryID = Number(
    collection?.libraryID ||
      (item as any)?.libraryID ||
      Zotero.Libraries?.userLibraryID ||
      0,
  );
  if (collection?.id) {
    return makeScope(
      "collection",
      Number(collection.id),
      libraryID,
      getCollectionLabel(collection),
    );
  }
  return makeScope("library", libraryID || 0, libraryID, getLibraryLabel(libraryID));
}

export async function getCNWordStudioItemStatus(
  item: Zotero.Item,
): Promise<CNWordStudioItemStatus> {
  const summary = await getChineseWordItemSummary(item);
  const autoTags = detectCNWordAutoTags(item);
  const scope = await getCNWordWorkspaceScope(item);
  return {
    reproducibilityScore: getCNWordReproducibilityScore(item, summary, autoTags),
    reportStatus: summary.status,
    indexStatus: summary.outputPath ? "ready" : "missing",
    autoTags,
    autoTagLabels: getAutoTagLabels(autoTags),
    workspaceLabel: scope.label,
  };
}

export function detectCNWordAutoTags(item: Zotero.Item): CNWordAutoTags {
  const corpus = getItemCorpus(item);
  return AUTO_TAG_RULES.reduce(
    (tags, rule) => ({
      ...tags,
      [rule.key]: rule.patterns.some((pattern) => pattern.test(corpus)),
    }),
    {
      machineLearning: false,
      survivalAnalysis: false,
      tcga: false,
      review: false,
      reproducible: false,
    } as CNWordAutoTags,
  );
}

export function getCNWordAutoTagLabels(item: Zotero.Item): string[] {
  return getAutoTagLabels(detectCNWordAutoTags(item));
}

export async function openCNWordReviewMatrixForItems(
  items: Zotero.Item[],
): Promise<void> {
  const uniqueItems = uniqueRegularItems(items);
  if (!uniqueItems.length) {
    showStatus("CN Paper Studio", "No regular items selected for review matrix.", true);
    return;
  }
  try {
    const scope = await getCNWordWorkspaceScope(uniqueItems[0]);
    const path = await writeReviewMatrix(scope, uniqueItems);
    await launchPath(path);
    showStatus("CN Paper Studio", `Opened review matrix: ${path}`);
  } catch (error) {
    showStatus("CN Paper Studio", String(error), true);
  }
}

export async function openCNWordReproductionPlanForItems(
  items: Zotero.Item[],
): Promise<void> {
  const uniqueItems = uniqueRegularItems(items);
  if (!uniqueItems.length) {
    showStatus("CN Paper Studio", "No regular items selected for reproduction plan.", true);
    return;
  }
  try {
    const scope = await getCNWordWorkspaceScope(uniqueItems[0]);
    const path = await writeReproductionPlan(scope, uniqueItems);
    await launchPath(path);
    showStatus("CN Paper Studio", `Opened reproduction plan: ${path}`);
  } catch (error) {
    showStatus("CN Paper Studio", String(error), true);
  }
}

export async function openCNWordPrivacyAuditForItems(
  items: Zotero.Item[],
): Promise<void> {
  const uniqueItems = uniqueRegularItems(items);
  if (!uniqueItems.length) {
    showStatus("CN Paper Studio", "No regular items selected for privacy audit.", true);
    return;
  }
  try {
    const scope = await getCNWordWorkspaceScope(uniqueItems[0]);
    const path = await writePrivacyAudit(scope, uniqueItems);
    await launchPath(path);
    showStatus("CN Paper Studio", `Opened privacy audit: ${path}`);
  } catch (error) {
    showStatus("CN Paper Studio", String(error), true);
  }
}

export async function writeCNWordDeepReadReportsForItems(
  items: Zotero.Item[],
): Promise<void> {
  const uniqueItems = uniqueRegularItems(items);
  if (!uniqueItems.length) {
    showStatus("CN Paper Studio", "No regular items selected for deep-read reports.", true);
    return;
  }
  const scope = await getCNWordWorkspaceScope(uniqueItems[0]);
  let count = 0;
  for (const item of uniqueItems) {
    await writeDeepReadReport(scope, item);
    count += 1;
  }
  showStatus("CN Paper Studio", `Wrote ${count} deep-read report(s) to ${scope.label}.`);
}

export async function writeCNWordIndexForItems(
  items: Zotero.Item[],
): Promise<void> {
  const uniqueItems = uniqueRegularItems(items);
  if (!uniqueItems.length) {
    showStatus("CN Paper Studio", "No regular items selected for indexing.", true);
    return;
  }
  const scope = await getCNWordWorkspaceScope(uniqueItems[0]);
  await ensureWorkspaceIndex(scope, uniqueItems);
  showStatus("CN Paper Studio", `Updated CN Paper Studio index for ${scope.label}.`);
}

export async function writeCNWordNotesForItems(
  items: Zotero.Item[],
): Promise<void> {
  const uniqueItems = uniqueRegularItems(items);
  let count = 0;
  for (const item of uniqueItems) {
    await writeStudioNoteForItem(item);
    count += 1;
  }
  showStatus("CN Paper Studio", `Updated ${count} CN Paper Studio note(s).`);
}

export function getCNWordReproducibilityScore(
  item: Zotero.Item,
  summary?: ChineseWordItemSummary,
  tags = detectCNWordAutoTags(item),
): number {
  const corpus = getItemCorpus(item);
  let score = 20;
  if (tags.reproducible) score += 25;
  if (tags.tcga) score += 12;
  if (tags.survivalAnalysis) score += 10;
  if (tags.machineLearning) score += 8;
  if (summary?.status === "ready") score += 12;
  if ((summary?.qa.critical || 0) === 0 && summary?.updatedAt) score += 6;
  if (/github|gitlab|source code|code availability|available at|doi\.org|geo|sra|arrayexpress/i.test(corpus)) {
    score += 10;
  }
  if (/not available|no code|upon request|proprietary|restricted/i.test(corpus)) {
    score -= 15;
  }
  return clamp(score, 0, 100);
}

async function processBatchRun(runId: string, items: Zotero.Item[]): Promise<void> {
  await updateBatchState((state) => {
    const run = state.runs[runId];
    if (run) {
      run.status = "running";
      run.updatedAt = new Date().toISOString();
    }
  });

  for (const item of items) {
    await updateBatchEntry(runId, item, "running");
    try {
      const state = await readBatchState();
      const run = state.runs[runId];
      if (!run) {
        return;
      }
      const scope = await getCNWordWorkspaceScope(item);
      if (run.kinds.includes("report")) {
        await writeDeepReadReport(scope, item);
      }
      if (run.kinds.includes("note")) {
        await writeStudioNoteForItem(item);
      }
      if (run.kinds.includes("index")) {
        await ensureWorkspaceIndex(scope, items);
      }
      if (run.kinds.includes("word")) {
        await import("./mineruWord").then(({ generateChineseWordForItems }) =>
          generateChineseWordForItems([item], run.force),
        );
      }
      await applyCNWordAutoTagsForItems([item]);
      await updateBatchEntry(runId, item, "done");
    } catch (error) {
      await updateBatchEntry(
        runId,
        item,
        "failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  await updateBatchState((state) => {
    const run = state.runs[runId];
    if (!run) {
      return;
    }
    run.status = run.failed ? "failed" : "done";
    run.updatedAt = new Date().toISOString();
  });
}

async function updateBatchEntry(
  runId: string,
  item: Zotero.Item,
  status: BatchEntryRecord["status"],
  message?: string,
): Promise<void> {
  await updateBatchState((state) => {
    const run = state.runs[runId];
    if (!run) {
      return;
    }
    const entry = run.entries.find((candidate) => candidate.itemID === Number((item as any).id));
    if (!entry) {
      return;
    }
    const previous = entry.status;
    entry.status = status;
    entry.message = message;
    entry.updatedAt = new Date().toISOString();
    if (previous !== "done" && status === "done") {
      run.completed += 1;
    }
    if (previous !== "failed" && status === "failed") {
      run.failed += 1;
    }
    run.updatedAt = new Date().toISOString();
  });
}

async function writeDeepReadReport(
  scope: CNWordWorkspaceScope,
  item: Zotero.Item,
): Promise<string> {
  const summary = await getChineseWordItemSummary(item);
  const tags = detectCNWordAutoTags(item);
  const score = getCNWordReproducibilityScore(item, summary, tags);
  const record = await getLatestChineseWordRecordForItem(item);
  const path = joinPath(
    scope.workspacePath,
    "reports",
    `${safeFileStem(getItemTitle(item))}-${Number((item as any).id)}.deep-read.md`,
  );
  await writeTextAtomic(
    path,
    [
      `# ${getItemTitle(item)}`,
      "",
      `- Zotero item: ${Number((item as any).id || 0)}`,
      `- Workspace: ${scope.label}`,
      `- CN Word status: ${summary.status}`,
      `- Reproducibility score: ${score}/100`,
      `- Auto tags: ${getAutoTagLabels(tags).join(", ") || "none"}`,
      `- Word: ${summary.outputPath || "missing"}`,
      `- QA: ${summary.qaPath || (record ? getChineseWordQAPath(record.outputPath) : "missing")}`,
      "",
      "## Abstract",
      "",
      getItemAbstract(item) || "_No abstract available._",
      "",
      "## Reading Notes",
      "",
      "- Research question:",
      "- Data and cohort:",
      "- Methods:",
      "- Main findings:",
      "- Limitations:",
      "- Reproduction checkpoints:",
    ].join("\n"),
  );
  setStudioExtraField(item, "cnWordReportStatus", summary.status);
  await saveItem(item);
  return path;
}

async function writeStudioNoteForItem(item: Zotero.Item): Promise<void> {
  const summary = await getChineseWordItemSummary(item);
  const tags = detectCNWordAutoTags(item);
  const score = getCNWordReproducibilityScore(item, summary, tags);
  const marker = "data-cnword-studio-note=\"v1\"";
  const noteHtml = [
    `<div ${marker}>`,
    "<h2>CN Paper Studio</h2>",
    `<p><b>Report status:</b> ${escapeHtml(summary.status)}</p>`,
    `<p><b>Index status:</b> ${escapeHtml(summary.outputPath ? "ready" : "missing")}</p>`,
    `<p><b>Reproducibility score:</b> ${score}/100</p>`,
    `<p><b>Auto tags:</b> ${escapeHtml(getAutoTagLabels(tags).join(", ") || "none")}</p>`,
    `<p><b>Word:</b> ${escapeHtml(summary.outputPath || "missing")}</p>`,
    `<p><b>QA:</b> ${escapeHtml(summary.qaPath || "missing")}</p>`,
    "</div>",
  ].join("");
  const noteIds = ((item as any).getNotes?.() || []) as number[];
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
  note.parentItemID = (item as any).id;
  note.libraryID = (item as any).libraryID;
  note.setNote(noteHtml);
  await note.saveTx?.();
}

async function ensureWorkspaceIndex(
  scope: CNWordWorkspaceScope,
  items: Zotero.Item[],
): Promise<string> {
  const path = joinPath(scope.workspacePath, "cnpaper-index.md");
  const rows = await Promise.all(
    uniqueRegularItems(items).map(async (item) => {
      const summary = await getChineseWordItemSummary(item);
      const tags = detectCNWordAutoTags(item);
      const score = getCNWordReproducibilityScore(item, summary, tags);
      return `| ${escapeMarkdown(getItemTitle(item))} | ${summary.status} | ${score} | ${escapeMarkdown(
        getAutoTagLabels(tags).join(", "),
      )} | ${escapeMarkdown(summary.outputPath || "")} |`;
    }),
  );
  await writeTextAtomic(
    path,
    [
      `# CN Paper Studio Index: ${scope.label}`,
      "",
      `Updated: ${new Date().toISOString()}`,
      "",
      "| Title | Report | Repro score | Auto tags | Word |",
      "| --- | --- | ---: | --- | --- |",
      ...(rows.length ? rows : ["| _No items indexed yet_ | missing | 0 |  |  |"]),
      "",
    ].join("\n"),
  );
  for (const item of uniqueRegularItems(items)) {
    setStudioExtraField(item, "cnWordIndexStatus", "ready");
    await saveItem(item);
  }
  return path;
}

async function writeReviewMatrix(
  scope: CNWordWorkspaceScope,
  items: Zotero.Item[],
): Promise<string> {
  const path = joinPath(scope.workspacePath, "review-matrix.md");
  const rows = await Promise.all(
    uniqueRegularItems(items).map(async (item) => {
      const summary = await getChineseWordItemSummary(item);
      const tags = detectCNWordAutoTags(item);
      return `| ${escapeMarkdown(getItemTitle(item))} | ${escapeMarkdown(
        getItemYear(item),
      )} | ${summary.status} | ${escapeMarkdown(getAutoTagLabels(tags).join(", "))} | ${escapeMarkdown(
        getItemAbstract(item).slice(0, 220),
      )} |`;
    }),
  );
  await writeTextAtomic(
    path,
    [
      `# Review Matrix: ${scope.label}`,
      "",
      "| Paper | Year | Report | Signals | Evidence / Notes |",
      "| --- | --- | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n"),
  );
  return path;
}

async function writeReproductionPlan(
  scope: CNWordWorkspaceScope,
  items: Zotero.Item[],
): Promise<string> {
  const path = joinPath(scope.workspacePath, "reproduction-plan.md");
  const rows = await Promise.all(
    uniqueRegularItems(items).map(async (item) => {
      const summary = await getChineseWordItemSummary(item);
      const tags = detectCNWordAutoTags(item);
      const score = getCNWordReproducibilityScore(item, summary, tags);
      return [
        `## ${getItemTitle(item)}`,
        "",
        `- Zotero item: ${Number((item as any).id || 0)}`,
        `- Reproducibility score: ${score}/100`,
        `- Data signals: ${[
          tags.tcga ? "TCGA" : "",
          tags.survivalAnalysis ? "survival analysis" : "",
          tags.machineLearning ? "machine learning" : "",
          tags.reproducible ? "code/data availability" : "",
        ]
          .filter(Boolean)
          .join(", ") || "none detected"}`,
        `- CN Word: ${summary.outputPath || "missing"}`,
        "- Data acquisition:",
        "- Environment:",
        "- Preprocessing:",
        "- Model/statistics:",
        "- Validation:",
        "- Expected blockers:",
        "",
      ].join("\n");
    }),
  );
  await writeTextAtomic(
    path,
    [`# Reproduction Plan: ${scope.label}`, "", ...rows].join("\n"),
  );
  return path;
}

async function writePrivacyAudit(
  scope: CNWordWorkspaceScope,
  items: Zotero.Item[],
): Promise<string> {
  const path = joinPath(scope.workspacePath, "privacy-audit.md");
  const rows = await Promise.all(
    uniqueRegularItems(items).map(async (item) => {
      const record = await getLatestChineseWordRecordForItem(item);
      return `| ${escapeMarkdown(getItemTitle(item))} | ${escapeMarkdown(
        String((item as any).libraryID || ""),
      )} | ${escapeMarkdown(record?.sourceKind || "missing")} | ${escapeMarkdown(
        record?.service || "",
      )} | ${escapeMarkdown(record?.batchId || "")} | ${escapeMarkdown(
        record?.fullZipUrl ? "yes" : "no",
      )} | ${escapeMarkdown(record?.outputPath || "")} |`;
    }),
  );
  await writeTextAtomic(
    path,
    [
      `# Privacy Audit: ${scope.label}`,
      "",
      "This audit lists local source/output paths, external service identifiers, and whether a MinerU zip URL is stored.",
      "",
      "| Paper | Library | Source kind | Translator | MinerU batch | Zip URL stored | Local output |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n"),
  );
  return path;
}

async function makeScope(
  type: CNWordWorkspaceScope["type"],
  id: number,
  libraryID: number,
  label: string,
): Promise<CNWordWorkspaceScope> {
  const key = `${type}:${id || libraryID || "default"}`;
  const mappedPath = getWorkspaceMap()[key];
  const workspacePath =
    mappedPath ||
    joinPath(
      await getExportsRoot(),
      "workspaces",
      `${type}-${safeFileStem(label)}-${id || libraryID || "default"}`,
    );
  return {
    key,
    label,
    type,
    id,
    libraryID,
    collectionID: type === "collection" ? id : undefined,
    workspacePath,
  };
}

function getWorkspaceMap(): Record<string, string> {
  try {
    const value = JSON.parse(String(getPref(WORKSPACE_MAP_PREF as any) || "{}"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

async function readBatchState(): Promise<BatchQueueState> {
  const read = await readJSONOrRepair<BatchQueueState>(await getBatchStatePath(), {
    schemaVersion: "cnpaper-studio-v1",
    updatedAt: new Date().toISOString(),
    runs: {},
  });
  return read.value;
}

async function updateBatchState(
  mutator: (state: BatchQueueState) => void,
): Promise<void> {
  const state = await readBatchState();
  mutator(state);
  state.updatedAt = new Date().toISOString();
  await writeTextAtomic(await getBatchStatePath(), JSON.stringify(state, null, 2));
}

async function getBatchStatePath(): Promise<string> {
  return joinPath(await getCacheRoot(), BATCH_STATE_FILE);
}

function makeBatchQueueHtml(state: BatchQueueState): string {
  const runs = Object.values(state.runs).sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );
  const body = runs.length
    ? runs
        .map(
          (run) => `<section>
<h2>${escapeHtml(run.scopeLabel)} - ${escapeHtml(run.status)}</h2>
<p>${escapeHtml(run.completed)}/${escapeHtml(run.total)} done, ${escapeHtml(
            run.failed,
          )} failed. Tasks: ${escapeHtml(run.kinds.join(", "))}.</p>
<table><tr><th>Item</th><th>Status</th><th>Message</th><th>Updated</th></tr>${run.entries
            .map(
              (entry) =>
                `<tr><td>${escapeHtml(entry.title)}</td><td>${escapeHtml(
                  entry.status,
                )}</td><td>${escapeHtml(entry.message || "")}</td><td>${escapeHtml(
                  entry.updatedAt || "",
                )}</td></tr>`,
            )
            .join("")}</table>
</section>`,
        )
        .join("")
    : "<p>No CN Paper Studio batch runs yet.</p>";
  return wrapHtml("CN Paper Studio Batch Queue", body);
}

function uniqueRegularItems(items: Zotero.Item[]): Zotero.Item[] {
  const seen = new Set<number>();
  const result: Zotero.Item[] = [];
  for (const item of items.filter(Boolean)) {
    const regularItem = getRegularItem(item);
    const id = Number((regularItem as any)?.id || 0);
    if (!regularItem || seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(regularItem);
  }
  return result;
}

function getRegularItem(item: Zotero.Item): Zotero.Item | null {
  if ((item as any).isRegularItem?.()) {
    return item;
  }
  const parentID = (item as any).parentItemID;
  if (parentID) {
    const parent = Zotero.Items.get(parentID);
    if ((parent as any)?.isRegularItem?.()) {
      return parent;
    }
  }
  return null;
}

function getSelectedCollection(): any {
  const pane = ztoolkit.getGlobal("ZoteroPane");
  const collectionsView = pane?.collectionsView as any;
  const collection =
    pane?.getSelectedCollection?.() ||
    collectionsView?.selectedTreeRow?.ref ||
    collectionsView?.selection?.focused?.ref ||
    collectionsView?.selection?.focused;
  return collection?.id ? collection : null;
}

function getCollectionLabel(collection: any): string {
  return String(
    collection?.name ||
      collection?.getName?.() ||
      collection?.treeViewID ||
      `collection ${collection?.id || ""}`,
  );
}

function getLibraryLabel(libraryID: number): string {
  const library = libraryID ? Zotero.Libraries?.get?.(libraryID) : null;
  return String((library as any)?.name || `library ${libraryID || "default"}`);
}

function getItemCorpus(item: Zotero.Item): string {
  return [
    getItemTitle(item),
    getItemAbstract(item),
    String((item as any).getField?.("publicationTitle") || ""),
    String((item as any).getField?.("seriesTitle") || ""),
    String((item as any).getField?.("DOI") || ""),
    ...(((item as any).getTags?.() || []) as Array<{ tag?: string }>).map(
      (tag) => tag.tag || "",
    ),
  ].join("\n");
}

function getItemTitle(item: Zotero.Item): string {
  return String((item as any).getField?.("title") || "Untitled");
}

function getItemAbstract(item: Zotero.Item): string {
  return String((item as any).getField?.("abstractNote") || "");
}

function getItemYear(item: Zotero.Item): string {
  const date = String((item as any).getField?.("date") || "");
  const year = date.match(/\b(19|20)\d{2}\b/)?.[0];
  return year || "";
}

function getAutoTagLabels(tags: CNWordAutoTags): string[] {
  return AUTO_TAG_RULES.filter((rule) => tags[rule.key]).map((rule) => rule.label);
}

function addTagIfMissing(item: Zotero.Item, tag: string): boolean {
  const anyItem = item as any;
  const existing = ((anyItem.getTags?.() || []) as Array<{ tag?: string }>).some(
    (candidate) => candidate.tag === tag,
  );
  if (existing) {
    return false;
  }
  anyItem.addTag?.(tag, 1);
  return true;
}

function setStudioExtraField(item: Zotero.Item, key: string, value: string): void {
  ztoolkit.ExtraField.setExtraField(item, key, value);
}

async function saveItem(item: Zotero.Item): Promise<void> {
  const anyItem = item as any;
  if (typeof anyItem.saveTx === "function") {
    await anyItem.saveTx();
  } else if (typeof anyItem.save === "function") {
    await anyItem.save();
  }
}

async function launchPath(path: string): Promise<void> {
  const zoteroFile = (Zotero as any).File;
  if (typeof zoteroFile?.launchFile === "function") {
    await zoteroFile.launchFile(path);
    return;
  }
  if (typeof zoteroFile?.reveal === "function") {
    await zoteroFile.reveal(path);
    return;
  }
  const file = zoteroFile?.pathToFile?.(path);
  if (typeof file?.launch === "function") {
    file.launch();
    return;
  }
  throw new Error("No supported method is available to open the generated file.");
}

function showStatus(title: string, text: string, error = false) {
  new ztoolkit.ProgressWindow(title)
    .createLine({ text, type: error ? "fail" : "default" })
    .show(error ? 8000 : 5000);
}

function wrapHtml(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(
    title,
  )}</title><style>body{font:14px system-ui,sans-serif;margin:24px;line-height:1.5}section{margin-bottom:28px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px;text-align:left;vertical-align:top}code,pre{background:#f6f6f6;padding:2px 4px}</style></head><body><h1>${escapeHtml(
    title,
  )}</h1>${body}</body></html>`;
}

function escapeHtml(value: unknown): string {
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

function escapeMarkdown(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function safeFileStem(value: string): string {
  return (
    value
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .replace(/\s+/g, "_")
      .slice(0, 90)
      .replace(/^\.+$/, "_") || "workspace"
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
