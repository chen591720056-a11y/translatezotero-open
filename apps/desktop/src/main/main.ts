import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, shell } from "electron";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { basename, dirname, extname, isAbsolute, join, normalize, relative } from "node:path";
import { Worker } from "node:worker_threads";
import { compareTranslations, type TranslationCompareService } from "@cnpaper/core";
import { readSettings, writeSettings, type DesktopSettings } from "./settings.js";

interface QueueTask {
  id: string;
  inputPath: string;
  status: "queued" | "running" | "done" | "blocked" | "failed" | "cancelled";
  appOptions?: DesktopTaskOptions;
}

interface DesktopTaskOptions {
  wordMode?: DesktopSettings["wordMode"];
  templateId?: string;
  glossary?: DesktopSettings["glossary"];
}

interface RagQueryRequest {
  query?: unknown;
  scopePath?: unknown;
}

interface OcrRegionRerunRequest {
  taskId?: unknown;
  inputPath?: unknown;
  page?: unknown;
  region?: unknown;
  note?: unknown;
}

interface CreateProjectRequest {
  name?: unknown;
  description?: unknown;
  rootDir?: unknown;
}

interface ExportArtifactRecord {
  id: string;
  title: string;
  kind: string;
  path: string;
  sourcePath?: string;
  updatedAt?: string;
}

interface RagSnippetRecord {
  id: string;
  title: string;
  sourcePath?: string;
  page?: number;
  text: string;
}

interface RagSearchItem {
  id: string;
  title: string;
  sourcePath: string;
  page?: number;
  text: string;
  score?: number;
}

interface ProjectSummary {
  id: string;
  name: string;
  description?: string;
  rootDir: string;
  createdAt: string;
  updatedAt: string;
  paperCount: number;
  glossaryCount: number;
}

interface ProjectPaper {
  id: string;
  title: string;
  inputPath: string;
  status: string;
  outputPath?: string;
  qaPath?: string;
  logPath?: string;
  notesPath?: string;
  updatedAt?: string;
  tags?: string[];
}

interface ReviewMatrixRow {
  id: string;
  title: string;
  method: string;
  dataset: string;
  metrics: string;
  limitations: string;
  sourcePath?: string;
}

interface ReproducibilityPlanSection {
  id: string;
  title: string;
  status: "ready" | "partial" | "missing";
  detail: string;
}

interface ProjectRecommendation {
  id: string;
  title: string;
  sourcePath: string;
  reason: string;
  score: number;
  overlaps: string[];
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const workers = new Map<string, Worker>();
const queue: QueueTask[] = [];
let running = 0;
let mainWindow: BrowserWindow | null = null;

async function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 960,
    minHeight: 640,
    title: "中文文献翻译器",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.setMenu(null);
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[renderer:load-failed] ${errorCode} ${errorDescription} ${validatedURL}`);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[renderer:gone] ${details.reason}`);
  });

  const rendererIndex = join(__dirname, "../renderer/index.html");
  if (existsSync(rendererIndex)) {
    await mainWindow.loadFile(rendererIndex);
  } else {
    await mainWindow.loadURL("http://127.0.0.1:5173");
  }
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

ipcMain.handle("settings:get", async () => readSettings());
ipcMain.handle("settings:save", async (_event, settings: DesktopSettings) =>
  writeSettings(settings),
);

ipcMain.handle("clipboard:writeText", async (_event, text: unknown) => {
  if (typeof text !== "string") {
    throw new Error("clipboard:writeText expects a string.");
  }
  clipboard.writeText(text);
});

ipcMain.handle("dialog:pickPdf", async () => {
  const options = {
    title: "选择 PDF",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  } as Electron.OpenDialogOptions;
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle("dialog:pickDir", async () => {
  const options = {
    title: "选择目录",
    properties: ["openDirectory", "createDirectory"],
  } as Electron.OpenDialogOptions;
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? "" : result.filePaths[0] || "";
});

ipcMain.handle("projects:list", async () => listProjects());

ipcMain.handle("projects:create", async (_event, request: CreateProjectRequest) => {
  const settings = await readSettings();
  const now = new Date().toISOString();
  const rawName = typeof request?.name === "string" ? request.name.trim() : "";
  const name = rawName || "未命名项目";
  const rootDir =
    typeof request?.rootDir === "string" && request.rootDir.trim()
      ? request.rootDir.trim()
      : join(settings.outputDir, safeFileName(name));
  const project: ProjectSummary = {
    id: `${Date.now()}-${slugFromText(name)}`,
    name,
    description: typeof request?.description === "string" ? request.description.trim() : "",
    rootDir,
    createdAt: now,
    updatedAt: now,
    paperCount: 0,
    glossaryCount: settings.glossary.length,
  };
  await mkdir(project.rootDir, { recursive: true });
  const projects = await listStoredProjects();
  await writeProjectStore([project, ...projects]);
  await writeSettings({ ...settings, activeProjectId: project.id });
  return project;
});

ipcMain.handle("projects:dashboard", async (_event, projectId?: string) => getProjectDashboard(projectId));

ipcMain.handle("projects:recommendations", async (_event, projectId?: string) =>
  listProjectRecommendations(projectId),
);

ipcMain.handle("tasks:start", async (_event, inputPaths: string[], options?: DesktopTaskOptions) => {
  for (const inputPath of inputPaths) {
    const task: QueueTask = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      inputPath,
      status: "queued",
      appOptions: normalizeTaskOptions(options),
    };
    queue.push(task);
    sendTaskEvent("queued", task);
  }
  void pumpQueue();
  return queue;
});

ipcMain.handle("tasks:cancel", async (_event, taskId: string) => {
  const worker = workers.get(taskId);
  if (worker) {
    const task = queue.find((item) => item.id === taskId);
    if (task) {
      task.status = "cancelled";
      sendTaskEvent("cancelled", task);
    } else {
      sendTaskEvent("cancelled", { id: taskId, status: "cancelled" });
    }
    await worker.terminate();
    return true;
  }
  const task = queue.find((item) => item.id === taskId);
  if (task && task.status === "queued") {
    task.status = "cancelled";
    sendTaskEvent("cancelled", task);
    return true;
  }
  return false;
});

ipcMain.handle("shell:openPath", async (_event, path: string) => {
  if (path) {
    await shell.openPath(path);
  }
});

ipcMain.handle("history:list", async () => {
  const settings = await readSettings();
  try {
    return JSON.parse(await readFile(join(settings.cacheDir, "history.json"), "utf8"));
  } catch {
    return [];
  }
});

ipcMain.handle("rag:query", async (_event, request: RagQueryRequest) => {
  const settings = await readSettings();
  const query = typeof request?.query === "string" ? request.query.trim() : "";
  if (!query) {
    return { answer: "", snippets: [] };
  }
  const history = await readJsonFile<any[]>(join(settings.cacheDir, "history.json"), []);
  const indexPaths = await collectRagIndexPaths(settings.cacheDir, history);
  const indexes = await Promise.all(
    indexPaths.map(async (indexPath) => ({
      indexPath,
      index: await readJsonFile<any>(indexPath, null),
    })),
  );
  const scopePath = typeof request?.scopePath === "string" ? request.scopePath : "";
  const snippets = indexes
    .flatMap(({ indexPath, index }) => normalizeRagIndex(index, indexPath))
    .filter((item) => !scopePath || item.sourcePath === scopePath)
    .map((item) => ({ ...item, score: scoreTextMatch(query, `${item.title}\n${item.text}`) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
  return {
    indexPath: indexPaths.length === 1 ? indexPaths[0] : `${indexPaths.length} local RAG indexes`,
    answer: snippets.length
      ? `本地索引命中 ${snippets.length} 条片段。请基于下方证据回答，避免离开本地语料。`
      : "本地索引暂未命中。请先完成 PDF 解析，或缩小问题范围后重试。",
    snippets,
    updatedAt: await newestUpdatedAt(indexPaths),
  };
});

ipcMain.handle("exports:list", async () => {
  const settings = await readSettings();
  const [history, outputArtifacts] = await Promise.all([
    readJsonFile<any[]>(join(settings.cacheDir, "history.json"), []),
    listOutputArtifacts(settings.outputDir),
  ]);
  const historyArtifacts: ExportArtifactRecord[] = history.flatMap((entry) => artifactEntriesFromHistory(entry));
  return [...historyArtifacts, ...outputArtifacts]
    .filter((artifact): artifact is ExportArtifactRecord => Boolean(artifact.kind))
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
    .slice(0, 80);
});

ipcMain.handle("privacy:audit", async () => {
  const settings = await readSettings();
  return buildPrivacyAudit(settings);
});

ipcMain.handle("ocr:rerunRegion", async (_event, request: OcrRegionRerunRequest) => {
  const settings = await readSettings();
  const inputPath = typeof request?.inputPath === "string" ? request.inputPath : "";
  const page = Math.max(1, Number(request?.page) || 1);
  const region = typeof request?.region === "string" ? request.region.trim() : "";
  if (!inputPath || !region) {
    throw new Error("局部 OCR 重跑需要输入文件和图表区域。");
  }
  const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const queuePath = join(settings.cacheDir, "ocr-rerun-requests.json");
  const queue = await readJsonFile<unknown[]>(queuePath, []);
  queue.unshift({
    requestId,
    taskId: typeof request?.taskId === "string" ? request.taskId : "",
    inputPath,
    page,
    region,
    note: typeof request?.note === "string" ? request.note : "",
    status: "queued",
    createdAt: new Date().toISOString(),
  });
  await mkdir(dirname(queuePath), { recursive: true });
  await writeFile(queuePath, JSON.stringify(queue.slice(0, 200), null, 2), "utf8");
  return { requestId, queuePath };
});

ipcMain.handle("translate:compare", async (_event, text: string) => {
  const settings = await readSettings();
  const proxy =
    settings.proxyMode === "manual"
      ? { mode: "manual" as const, url: settings.proxyUrl }
      : { mode: settings.proxyMode };
  const services: TranslationCompareService[] = [
    {
      id: "primary",
      name: "主翻译服务",
      translator: {
        kind: "openai-compatible" as const,
        apiKey: settings.translatorApiKey,
        endpoint: settings.translatorEndpoint,
        model: settings.translatorModel,
        proxy,
      },
    },
    ...settings.compareServices.map((service) => ({
      id: service.id,
      name: service.name,
      translator: {
        kind: "openai-compatible" as const,
        apiKey: service.apiKey,
        endpoint: service.endpoint,
        model: service.model,
        proxy,
      },
    })),
  ].filter((service) => service.translator.apiKey && service.translator.endpoint && service.translator.model);
  return compareTranslations(text, services, {
    glossary: settings.glossary
      .filter((term) => term.source && term.target)
      .map((term) => ({ source: term.source, target: term.target })),
  });
});

async function pumpQueue() {
  const settings = await readSettings();
  const concurrency = Math.max(1, settings.concurrency || 1);
  while (running < concurrency) {
    const task = queue.find((item) => item.status === "queued");
    if (!task) {
      return;
    }
    task.status = "running";
    running += 1;
    sendTaskEvent("started", task);
    startWorker(task, settings);
  }
}

function startWorker(task: QueueTask, settings: DesktopSettings) {
  const worker = new Worker(new URL("./translationWorker.js", import.meta.url), {
    workerData: {
      taskId: task.id,
      inputPath: task.inputPath,
      settings,
      appOptions: task.appOptions,
    },
  });
  workers.set(task.id, worker);
  worker.on("message", (message) => {
    if (task.status === "cancelled") {
      return;
    }
    if (message.type === "result") {
      task.status = message.result?.status === "blocked" ? "blocked" : "done";
      sendTaskEvent("result", { ...task, result: message.result });
    } else if (message.type === "error") {
      task.status = "failed";
      sendTaskEvent("error", { ...task, error: message.error });
    } else {
      sendTaskEvent("progress", { ...task, progress: message.progress });
    }
  });
  worker.on("error", (error) => {
    if (task.status === "cancelled") {
      return;
    }
    task.status = "failed";
    sendTaskEvent("error", {
      ...task,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  worker.on("exit", (code) => {
    workers.delete(task.id);
    running = Math.max(0, running - 1);
    if (task.status === "running") {
      task.status = "failed";
      sendTaskEvent("error", {
        ...task,
        error: `Translation worker exited before finishing${typeof code === "number" ? ` (code ${code})` : ""}.`,
      });
    }
    void pumpQueue();
  });
}

function sendTaskEvent(type: string, payload: unknown) {
  mainWindow?.webContents.send("task:event", { type, payload });
}

function normalizeTaskOptions(options?: DesktopTaskOptions): DesktopTaskOptions | undefined {
  if (!options) return undefined;
  return {
    wordMode:
      options.wordMode === "bilingual-table" || options.wordMode === "source-then-zh"
        ? options.wordMode
        : "zh-only",
    templateId: typeof options.templateId === "string" ? options.templateId : undefined,
    glossary: Array.isArray(options.glossary)
      ? options.glossary
          .filter((term) => term && typeof term.source === "string")
          .map((term) => ({
            source: term.source,
            target: typeof term.target === "string" ? term.target : "",
            note: typeof term.note === "string" ? term.note : "",
          }))
      : undefined,
  };
}

async function listProjects(): Promise<ProjectSummary[]> {
  const [settings, storedProjects, history] = await Promise.all([
    readSettings(),
    listStoredProjects(),
    readHistory(),
  ]);
  const fallbackProject = makeFallbackProject(settings, history);
  const projects = storedProjects.length ? storedProjects : [fallbackProject];
  return projects
    .map((project) => ({
      ...project,
      paperCount: countProjectPapers(project, history),
      glossaryCount: settings.glossary.length,
    }))
    .sort((a, b) => {
      if (a.id === settings.activeProjectId) return -1;
      if (b.id === settings.activeProjectId) return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

async function getProjectDashboard(projectId?: string) {
  const settings = await readSettings();
  const projects = await listProjects();
  const project =
    projects.find((item) => item.id === projectId) ||
    projects.find((item) => item.id === settings.activeProjectId) ||
    projects[0] ||
    null;
  const [history, artifacts, ragIndexes, audit] = await Promise.all([
    readHistory(),
    listOutputArtifacts(settings.outputDir),
    collectRagIndexPaths(settings.cacheDir, await readHistory()),
    buildPrivacyAudit(settings),
  ]);
  const papers = history
    .filter((entry) => !project || isProjectPath(project, entry?.inputPath) || isProjectPath(project, entry?.outputPath))
    .map((entry, index) => projectPaperFromHistory(entry, index));
  const paperPaths = new Set(papers.map((paper) => paper.inputPath).filter(Boolean));
  const outputOnlyArtifacts = artifacts.filter((artifact) => artifact.sourcePath && paperPaths.has(artifact.sourcePath));
  const stats = summarizeProject(history, papers, ragIndexes, artifacts, audit.riskScore || 0);
  return {
    project,
    stats: {
      ...stats,
      artifacts: Math.max(stats.artifacts, outputOnlyArtifacts.length || artifacts.length),
    },
    recentPapers: papers.slice(0, 12),
    matrixPreview: makeReviewMatrixPreview(papers),
    reproducibilityPlan: makeReproducibilityPlan(papers, ragIndexes, artifacts),
    generatedAt: new Date().toISOString(),
  };
}

async function listProjectRecommendations(projectId?: string): Promise<ProjectRecommendation[]> {
  const settings = await readSettings();
  const projects = await listProjects();
  const project =
    projects.find((item) => item.id === projectId) ||
    projects.find((item) => item.id === settings.activeProjectId) ||
    projects[0];
  const history = await readHistory();
  const ragPaths = await collectRagIndexPaths(settings.cacheDir, history);
  const indexes = await Promise.all(
    ragPaths.map(async (indexPath) => normalizeRagIndex(await readJsonFile<any>(indexPath, null), indexPath)),
  );
  const snippets = indexes
    .flat()
    .filter((item) => !project || isProjectPath(project, item.sourcePath))
    .slice(0, 160);
  const termsBySource = new Map<string, Set<string>>();
  for (const snippet of snippets) {
    const terms = termsBySource.get(snippet.sourcePath) || new Set<string>();
    for (const token of queryTokens(`${snippet.title} ${snippet.text}`).slice(0, 18)) {
      terms.add(token);
    }
    termsBySource.set(snippet.sourcePath, terms);
  }
  const sources = [...termsBySource.entries()];
  const recommendations: ProjectRecommendation[] = [];
  for (let index = 0; index < sources.length; index += 1) {
    const [sourcePath, terms] = sources[index];
    const overlaps = sources
      .filter(([otherPath]) => otherPath !== sourcePath)
      .map(([otherPath, otherTerms]) => ({
        otherPath,
        overlap: [...terms].filter((term) => otherTerms.has(term)).slice(0, 6),
      }))
      .filter((item) => item.overlap.length > 0)
      .sort((a, b) => b.overlap.length - a.overlap.length);
    const best = overlaps[0];
    if (!best) continue;
    recommendations.push({
      id: `rec-${index + 1}-${sourcePath}`,
      title: fileTitle(sourcePath),
      sourcePath,
      reason: `与 ${fileTitle(best.otherPath)} 共享 ${best.overlap.length} 个关键词，可用于相似论文对照。`,
      score: Math.min(100, best.overlap.length * 14),
      overlaps: best.overlap,
    });
  }
  if (recommendations.length) {
    return recommendations.sort((a, b) => b.score - a.score).slice(0, 8);
  }
  return history
    .filter((entry) => !project || isProjectPath(project, entry?.inputPath) || isProjectPath(project, entry?.outputPath))
    .slice(0, 6)
    .map((entry, index) => ({
      id: `history-rec-${entry.id || index}`,
      title: fileTitle(entry?.inputPath || entry?.outputPath || ""),
      sourcePath: typeof entry?.inputPath === "string" ? entry.inputPath : "",
      reason: "已有本地历史记录，可先用于跨论文状态和产物对比。",
      score: Math.max(20, 80 - index * 8),
      overlaps: [],
    }));
}

async function buildPrivacyAudit(settings: DesktopSettings) {
  const [cacheFiles, outputFiles, projects, history, ragIndexes, ocrRequests] = await Promise.all([
    countFiles(settings.cacheDir),
    countFiles(settings.outputDir),
    listStoredProjects(),
    readHistory(),
    collectRagIndexPaths(settings.cacheDir, await readHistory()),
    readJsonFile<unknown[]>(join(settings.cacheDir, "ocr-rerun-requests.json"), []),
  ]);
  const activeProject = projects.find((project) => project.id === settings.activeProjectId);
  const items = [
    {
      id: "keys",
      label: "密钥存储",
      status: settings.mineruToken || settings.translatorApiKey ? "warn" as const : "ok" as const,
      detail: settings.mineruToken || settings.translatorApiKey
        ? "检测到本机设置中保存了服务密钥，请确认设备磁盘加密和账号权限。"
        : "当前设置中未保存服务密钥。",
    },
    {
      id: "proxy",
      label: "代理模式",
      status: settings.proxyMode === "manual" ? "warn" as const : "ok" as const,
      detail: settings.proxyMode === "manual"
        ? `手动代理已启用：${settings.proxyUrl || "未填写地址"}。`
        : "未启用手动代理，网络请求按当前模式执行。",
    },
    {
      id: "cache",
      label: "本地缓存",
      status: cacheFiles > 200 ? "warn" as const : "ok" as const,
      detail: `缓存目录约 ${cacheFiles} 个文件，可能包含解析文本、图片、RAG 索引和历史索引。`,
    },
    {
      id: "output",
      label: "输出目录",
      status: outputFiles > 0 ? "warn" as const : "ok" as const,
      detail: `输出目录约 ${outputFiles} 个文件，请按论文版权和机构要求管理共享范围。`,
    },
    {
      id: "rag",
      label: "本地 RAG 索引",
      status: ragIndexes.length > 0 ? "warn" as const : "ok" as const,
      detail: ragIndexes.length > 0
        ? `检测到 ${ragIndexes.length} 个本地索引文件，检索片段可能包含论文原文。`
        : "暂未检测到本地 RAG 索引。",
    },
    {
      id: "history",
      label: "任务历史",
      status: history.length > 50 ? "warn" as const : "ok" as const,
      detail: `本地历史记录 ${history.length} 条，包含输入/输出路径和质量报告路径。`,
    },
    {
      id: "ocrQueue",
      label: "OCR 重跑队列",
      status: ocrRequests.length > 0 ? "warn" as const : "ok" as const,
      detail: ocrRequests.length > 0
        ? `队列中有 ${ocrRequests.length} 条区域重跑请求，可能包含图表位置描述。`
        : "OCR 重跑队列为空。",
    },
    {
      id: "strictQa",
      label: "严格质检",
      status: settings.strictQA ? "ok" as const : "risk" as const,
      detail: settings.strictQA ? "严格质量检查已启用。" : "严格质量检查已关闭，可能放行敏感占位符或异常输出。",
    },
  ];
  const riskScore = items.reduce((score, item) => score + (item.status === "risk" ? 30 : item.status === "warn" ? 10 : 0), 0);
  return {
    generatedAt: new Date().toISOString(),
    cacheDir: settings.cacheDir,
    outputDir: settings.outputDir,
    projectId: activeProject?.id,
    projectName: activeProject?.name,
    riskScore,
    items,
  };
}

async function readHistory(): Promise<any[]> {
  const settings = await readSettings();
  return readJsonFile<any[]>(join(settings.cacheDir, "history.json"), []);
}

async function listStoredProjects(): Promise<ProjectSummary[]> {
  const stored = await readJsonFile<ProjectSummary[]>(projectStorePath(), []);
  return Array.isArray(stored)
    ? stored
        .filter((project) => project && typeof project.name === "string")
        .map((project) => ({
          id: typeof project.id === "string" && project.id ? project.id : `${Date.now()}-${slugFromText(project.name)}`,
          name: project.name,
          description: typeof project.description === "string" ? project.description : "",
          rootDir: typeof project.rootDir === "string" ? project.rootDir : "",
          createdAt: typeof project.createdAt === "string" ? project.createdAt : new Date().toISOString(),
          updatedAt: typeof project.updatedAt === "string" ? project.updatedAt : new Date().toISOString(),
          paperCount: Number(project.paperCount) || 0,
          glossaryCount: Number(project.glossaryCount) || 0,
        }))
    : [];
}

async function writeProjectStore(projects: ProjectSummary[]) {
  await mkdir(dirname(projectStorePath()), { recursive: true });
  await writeFile(projectStorePath(), JSON.stringify(projects.slice(0, 80), null, 2), "utf8");
}

function projectStorePath() {
  return join(app.getPath("userData"), "projects.json");
}

function makeFallbackProject(settings: DesktopSettings, history: any[]): ProjectSummary {
  const now = new Date().toISOString();
  const latest = history
    .map((entry) => (typeof entry?.updatedAt === "string" ? entry.updatedAt : ""))
    .sort((a, b) => b.localeCompare(a))[0];
  return {
    id: "default",
    name: "默认工作区",
    description: "基于当前输出目录和本地历史记录生成的临时项目视图。",
    rootDir: settings.outputDir,
    createdAt: latest || now,
    updatedAt: latest || now,
    paperCount: history.length,
    glossaryCount: settings.glossary.length,
  };
}

function countProjectPapers(project: ProjectSummary, history: any[]) {
  return history.filter((entry) => isProjectPath(project, entry?.inputPath) || isProjectPath(project, entry?.outputPath)).length;
}

function isProjectPath(project: ProjectSummary, value: unknown) {
  if (project.id === "default") return true;
  if (typeof value !== "string" || !value || !project.rootDir) return false;
  const root = normalize(project.rootDir);
  const target = normalize(isAbsolute(value) ? value : join(root, value));
  const offset = relative(root, target);
  return Boolean(offset) ? !offset.startsWith("..") && !isAbsolute(offset) : true;
}

function projectPaperFromHistory(entry: any, index: number): ProjectPaper {
  const inputPath = typeof entry?.inputPath === "string" ? entry.inputPath : "";
  const outputPath = typeof entry?.outputPath === "string" ? entry.outputPath : undefined;
  const qaPath = typeof entry?.qaPath === "string" ? entry.qaPath : undefined;
  const logPath = typeof entry?.logPath === "string" ? entry.logPath : undefined;
  const notesPath = artifactPath(entry, "notesPath") || artifactPath(entry, "readingReportPath");
  return {
    id: typeof entry?.id === "string" && entry.id ? entry.id : `paper-${index + 1}`,
    title: fileTitle(inputPath || outputPath || `paper-${index + 1}`),
    inputPath,
    status: typeof entry?.status === "string" ? entry.status : outputPath ? "done" : "unknown",
    outputPath,
    qaPath,
    logPath,
    notesPath,
    updatedAt: typeof entry?.updatedAt === "string" ? entry.updatedAt : undefined,
    tags: [
      entry?.cacheHit ? "缓存命中" : "",
      typeof entry?.outputMode === "string" ? entry.outputMode : "",
      typeof entry?.templatePreset === "string" ? entry.templatePreset : "",
    ].filter(Boolean),
  };
}

function summarizeProject(
  history: any[],
  papers: ProjectPaper[],
  ragIndexes: string[],
  artifacts: ExportArtifactRecord[],
  riskScore: number,
) {
  const parsed = papers.filter((paper) => paper.qaPath || paper.logPath || ["done", "blocked"].includes(paper.status)).length;
  const translated = papers.filter((paper) => paper.outputPath || paper.status === "done").length;
  const notes = papers.filter((paper) => paper.notesPath || paper.tags?.some((tag) => tag.includes("report"))).length;
  const failed = papers.filter((paper) => ["failed", "blocked"].includes(paper.status)).length;
  const sourcePaths = new Set(papers.map((paper) => paper.inputPath).filter(Boolean));
  const scopedRagIndexes = ragIndexes.filter((path) => !sourcePaths.size || sourcePaths.has(path) || history.some((entry) => artifactPath(entry, "ragIndexPath") === path));
  return {
    papers: papers.length,
    parsed,
    translated,
    notes,
    failed,
    ragIndexes: scopedRagIndexes.length,
    artifacts: artifacts.length,
    privacyRisks: riskScore,
  };
}

function makeReviewMatrixPreview(papers: ProjectPaper[]): ReviewMatrixRow[] {
  return papers.slice(0, 6).map((paper, index) => ({
    id: `matrix-${paper.id}`,
    title: paper.title,
    method: inferMethodLabel(paper.title, index),
    dataset: paper.qaPath ? "已关联质量报告" : "待从正文抽取",
    metrics: paper.outputPath ? "可从译文/报告补全" : "等待翻译产物",
    limitations: paper.status === "blocked" ? "质检阻断，需复核" : "待核心矩阵抽取",
    sourcePath: paper.inputPath,
  }));
}

function makeReproducibilityPlan(
  papers: ProjectPaper[],
  ragIndexes: string[],
  artifacts: ExportArtifactRecord[],
): ReproducibilityPlanSection[] {
  return [
    {
      id: "materials",
      title: "资料清单",
      status: papers.length > 0 ? "ready" : "missing",
      detail: papers.length > 0 ? `已纳入 ${papers.length} 篇论文。` : "先导入或选择项目论文。",
    },
    {
      id: "evidence",
      title: "证据索引",
      status: ragIndexes.length > 0 ? "ready" : papers.length > 0 ? "partial" : "missing",
      detail: ragIndexes.length > 0 ? `检测到 ${ragIndexes.length} 个 RAG 索引。` : "等待解析/RAG 索引产物。",
    },
    {
      id: "outputs",
      title: "复现输出",
      status: artifacts.length > 0 ? "partial" : "missing",
      detail: artifacts.length > 0 ? `已有 ${artifacts.length} 个可打开产物。` : "等待 Word、报告、Markdown 或 HTML 产物。",
    },
    {
      id: "risks",
      title: "风险复核",
      status: papers.some((paper) => paper.status === "blocked" || paper.status === "failed") ? "partial" : "ready",
      detail: papers.some((paper) => paper.status === "blocked" || paper.status === "failed")
        ? "存在失败或阻断论文，请先处理质量问题。"
        : "暂无失败或阻断论文。",
    },
  ];
}

function inferMethodLabel(title: string, index: number) {
  const normalized = title.toLocaleLowerCase();
  if (normalized.includes("survey") || normalized.includes("review")) return "综述/分类";
  if (normalized.includes("transformer") || normalized.includes("attention")) return "Transformer/注意力";
  if (normalized.includes("graph") || normalized.includes("gnn")) return "图模型";
  if (normalized.includes("retrieval") || normalized.includes("rag")) return "检索增强";
  return index === 0 ? "待抽取方法" : "同主题待聚类";
}

function safeFileName(value: string) {
  const cleaned = value.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").trim();
  return cleaned || "未命名项目";
}

function slugFromText(value: string) {
  const ascii = value
    .toLocaleLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii.slice(0, 32) || "project";
}

async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function collectRagIndexPaths(cacheDir: string, history: any[]): Promise<string[]> {
  const fromHistory = history
    .map((entry) => artifactPath(entry, "ragIndexPath"))
    .filter((path): path is string => Boolean(path));
  const fromScan = await findFiles(cacheDir, (path) => /\.rag\.json$/i.test(path), 200);
  return [...new Set([...fromHistory, ...fromScan])];
}

function normalizeRagIndex(index: any, indexPath: string): RagSearchItem[] {
  if (Array.isArray(index)) {
    return index.map((item, indexNumber) => normalizeRagItem(item, indexNumber, indexPath));
  }
  const sourcePath = typeof index?.sourceFile === "string" ? index.sourceFile : "";
  const chunks = Array.isArray(index?.chunks) ? index.chunks : [];
  return chunks
    .map((chunk: any, indexNumber: number) => ({
      id:
        typeof chunk?.id === "string"
          ? `${indexPath}#${chunk.id}`
          : `${indexPath}#chunk-${indexNumber + 1}`,
      title:
        typeof chunk?.heading === "string" && chunk.heading.trim()
          ? chunk.heading.trim()
          : fileTitle(sourcePath),
      sourcePath,
      text: typeof chunk?.text === "string" ? chunk.text : "",
    }))
    .filter((item: RagSearchItem) => item.text);
}

function normalizeRagItem(item: any, indexNumber: number, indexPath: string): RagSearchItem {
  return {
    id: typeof item?.id === "string" ? `${indexPath}#${item.id}` : `${indexPath}#snippet-${indexNumber + 1}`,
    title: typeof item?.title === "string" ? item.title : fileTitle(item?.sourcePath || item?.path || ""),
    sourcePath: typeof item?.sourcePath === "string" ? item.sourcePath : typeof item?.path === "string" ? item.path : "",
    page: Number.isFinite(Number(item?.page)) ? Number(item.page) : undefined,
    text: typeof item?.text === "string" ? item.text : typeof item?.content === "string" ? item.content : "",
  };
}

function scoreTextMatch(query: string, text: string): number {
  const haystack = text.toLocaleLowerCase();
  const tokens = queryTokens(query);
  return tokens.reduce((score, token) => score + (haystack.includes(token) ? token.length : 0), 0);
}

function queryTokens(query: string): string[] {
  const normalized = query.toLocaleLowerCase();
  const words = normalized.match(/[\p{Script=Han}]{2,}|[a-z0-9][a-z0-9-]{1,}/gu) || [];
  const han = Array.from(normalized.matchAll(/\p{Script=Han}/gu)).map((match) => match[0]);
  const bigrams = han.slice(0, -1).map((char, index) => `${char}${han[index + 1]}`);
  return [...new Set([...words, ...bigrams])].filter((token) => token.length >= 2);
}

async function fileUpdatedAt(path: string): Promise<string | undefined> {
  try {
    return (await stat(path)).mtime.toISOString();
  } catch {
    return undefined;
  }
}

async function newestUpdatedAt(paths: string[]): Promise<string | undefined> {
  const values = (await Promise.all(paths.map((path) => fileUpdatedAt(path)))).filter(
    (value): value is string => Boolean(value),
  );
  return values.sort((a, b) => b.localeCompare(a))[0];
}

async function listOutputArtifacts(rootDir: string): Promise<ExportArtifactRecord[]> {
  if (!rootDir) return [];
  try {
    const entries = await readdir(rootDir, { withFileTypes: true });
    const files: ExportArtifactRecord[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const path = join(rootDir, entry.name);
      const kind = artifactKindFromPath(path);
      if (!kind) continue;
      files.push({
        id: `output-${entry.name}`,
        title: entry.name,
        kind,
        path,
        updatedAt: await fileUpdatedAt(path),
      });
    }
    return files;
  } catch {
    return [];
  }
}

function artifactEntriesFromHistory(entry: any): ExportArtifactRecord[] {
  const sourcePath = typeof entry?.inputPath === "string" ? entry.inputPath : "";
  const updatedAt = typeof entry?.updatedAt === "string" ? entry.updatedAt : undefined;
  return [
    makeArtifact(entry?.outputPath, "word", "Word", sourcePath, updatedAt),
    makeArtifact(entry?.qaPath, "qa", "质量报告", sourcePath, updatedAt),
    makeArtifact(entry?.logPath, "log", "日志", sourcePath, updatedAt),
    makeArtifact(artifactPath(entry, "readingReportPath"), "report", "精读报告", sourcePath, updatedAt),
    makeArtifact(artifactPath(entry, "ragIndexPath"), "rag", "RAG 索引", sourcePath, updatedAt),
    makeArtifact(artifactPath(entry, "privacyAuditPath"), "privacy", "隐私审计", sourcePath, updatedAt),
    makeArtifact(artifactPath(entry, "markdownPath"), "markdown", "Markdown", sourcePath, updatedAt),
    makeArtifact(artifactPath(entry, "htmlPath"), "html", "HTML", sourcePath, updatedAt),
    makeArtifact(artifactPath(entry, "obsidianPath"), "obsidian", "Obsidian", sourcePath, updatedAt),
    makeArtifact(artifactPath(entry, "versionDiffPath"), "version-diff", "版本对比", sourcePath, updatedAt),
  ].filter((artifact): artifact is ExportArtifactRecord => Boolean(artifact));
}

function artifactPath(entry: any, key: string): string | undefined {
  const value = entry?.artifacts?.[key] || entry?.[key];
  return typeof value === "string" && value ? value : undefined;
}

function makeArtifact(
  path: unknown,
  kind: string,
  label: string,
  sourcePath?: string,
  updatedAt?: string,
): ExportArtifactRecord | undefined {
  if (typeof path !== "string" || !path) return undefined;
  return {
    id: `${kind}-${path}`,
    title: `${label} · ${fileTitle(sourcePath || path)}`,
    kind,
    path,
    sourcePath,
    updatedAt,
  };
}

function artifactKindFromPath(path: string) {
  const ext = extname(path).toLowerCase();
  const name = basename(path).toLowerCase();
  if (ext === ".docx") return "word";
  if (ext === ".md") {
    if (name.includes("version-diff")) return "version-diff";
    return name.includes("obsidian") ? "obsidian" : "markdown";
  }
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".json") {
    if (name.includes("reading-report")) return "report";
    if (name.includes("privacy")) return "privacy";
    if (name.includes(".rag") || name.endsWith("rag.json")) return "rag";
    return name.includes("qa") ? "qa" : undefined;
  }
  if (ext === ".log" || ext === ".txt") return "log";
  return undefined;
}

async function findFiles(
  rootDir: string,
  predicate: (path: string) => boolean,
  limit: number,
): Promise<string[]> {
  if (!rootDir) return [];
  const results: string[] = [];
  async function walk(dir: string) {
    if (results.length >= limit) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= limit) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile() && predicate(path)) {
        results.push(path);
      }
    }
  }
  await walk(rootDir);
  return results;
}

async function countFiles(rootDir: string, limit = 501): Promise<number> {
  if (!rootDir) return 0;
  let count = 0;
  async function walk(dir: string) {
    if (count >= limit) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= limit) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile()) {
        count += 1;
      }
    }
  }
  await walk(rootDir);
  return count;
}

function fileTitle(path: string) {
  if (!path) return "本地文献";
  return basename(path, extname(path));
}
