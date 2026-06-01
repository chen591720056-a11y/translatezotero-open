import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  CompareServiceSettings,
  DesktopSettings,
  DesktopTaskOptions,
  ExportArtifact,
  GlossaryTerm,
  OcrRegionRerunResult,
  PrivacyAuditResult,
  ProjectDashboard,
  ProjectRecommendation,
  ProjectSummary,
  RagQueryResult,
  TaskEventEnvelope,
  TranslationCompareResult,
  PipelineHistoryEntry,
} from "./global";
import "./styles.css";

interface TaskView {
  id: string;
  inputPath: string;
  status: string;
  phase?: string;
  message?: string;
  outputPath?: string;
  qaPath?: string;
  logPath?: string;
  error?: string;
  appOptions?: Partial<DesktopTaskOptions>;
}

type TaskFilter = "all" | "active" | "done" | "failed" | "blocked";
type TraceTool =
  | "history"
  | "quality"
  | "project-qa"
  | "matrix"
  | "paper-map"
  | "reports"
  | "rag"
  | "exports"
  | "versions"
  | "privacy"
  | "ocr"
  | "glossary";

interface PreflightIssue {
  field: string;
  message: string;
}

const STATUS_LABELS: Record<string, string> = {
  queued: "等待中",
  running: "生成中",
  done: "已完成",
  blocked: "质量检查阻断",
  failed: "失败",
  cancelled: "已取消",
};

const TASK_FILTERS: Array<{ key: TaskFilter; label: string }> = [
  { key: "all", label: "全部" },
  { key: "active", label: "进行中" },
  { key: "done", label: "成功" },
  { key: "failed", label: "失败" },
  { key: "blocked", label: "阻断" },
];

const TRACE_TOOLS: Array<{ key: TraceTool; label: string }> = [
  { key: "history", label: "历史追溯" },
  { key: "quality", label: "质量对比" },
  { key: "project-qa", label: "多论文问答" },
  { key: "matrix", label: "综述矩阵" },
  { key: "paper-map", label: "论文对比" },
  { key: "reports", label: "报告 2.0" },
  { key: "rag", label: "RAG 问答" },
  { key: "exports", label: "导出入口" },
  { key: "versions", label: "版本对比" },
  { key: "privacy", label: "隐私审计" },
  { key: "ocr", label: "OCR 重跑" },
  { key: "glossary", label: "术语库" },
];

const WORD_MODES: Array<{
  key: DesktopSettings["wordMode"];
  title: string;
  detail: string;
}> = [
  {
    key: "zh-only",
    title: "仅中文",
    detail: "生成面向阅读的中文译文文档。",
  },
  {
    key: "bilingual-table",
    title: "中英对照",
    detail: "在表格和段落中保留原文与中文译文。",
  },
  {
    key: "source-then-zh",
    title: "原文段落 + 中文段落",
    detail: "每段先放原文，随后放对应中文译文。",
  },
];

const WORD_TEMPLATES = [
  { id: "intensive-reading", title: "论文精读版", detail: "适合逐段阅读、批注和术语复盘。" },
  { id: "coursework", title: "课程作业版", detail: "适合课程阅读材料和作业整理。" },
  { id: "review-material", title: "综述资料版", detail: "适合按主题归档和后续引用。" },
  { id: "translation-only", title: "纯译文版", detail: "尽量减少附加内容，只保留译文主体。" },
];

const PHASE_LABELS: Record<string, string> = {
  hashing: "计算文件指纹",
  cache: "检查本地缓存",
  submitting: "提交 MinerU",
  uploading: "上传 PDF",
  waiting: "等待 MinerU 解析",
  running: "MinerU 解析中",
  converting: "转换解析文本",
  downloading: "下载解析结果",
  extracting: "解压图文内容",
  cleaning: "清洗正文与图表",
  translating: "翻译正文",
  qa: "质量检查",
  docx: "生成中文 Word",
  done: "完成",
};

const cnpaper = window.cnpaper || createPreviewApi();

function App() {
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [tasks, setTasks] = useState<Record<string, TaskView>>({});
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [activeTool, setActiveTool] = useState<TraceTool>("history");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectDashboard, setProjectDashboard] = useState<ProjectDashboard | null>(null);
  const [projectLoading, setProjectLoading] = useState(true);
  const taskList = useMemo(
    () => Object.values(tasks).sort((a, b) => b.id.localeCompare(a.id)),
    [tasks],
  );
  const filteredTaskList = useMemo(
    () => taskList.filter((task) => matchesTaskFilter(task, taskFilter)),
    [taskFilter, taskList],
  );
  const taskStats = useMemo(() => summarizeTasks(taskList), [taskList]);
  const retryableFailedPaths = useMemo(
    () =>
      Array.from(
        new Set(
          taskList
            .filter((task) => (task.status === "failed" || task.status === "blocked") && task.inputPath)
            .map((task) => task.inputPath),
        ),
      ),
    [taskList],
  );
  const hasCompletedTasks = taskList.some((task) => task.status === "done");
  const hasFailedTasks = retryableFailedPaths.length > 0;
  const preflightIssues = useMemo(
    () => (settings ? getPreflightIssues(settings) : []),
    [settings],
  );
  const canStart = Boolean(selectedFiles.length && settings && preflightIssues.length === 0);
  const currentTaskOptions = useMemo<DesktopTaskOptions | null>(
    () =>
      settings
        ? {
            wordMode: settings.wordMode,
            templateId: settings.templateId,
            glossary: settings.glossary,
          }
        : null,
    [settings],
  );
  const readyCount = [
    settings?.mineruToken,
    settings?.translatorApiKey,
    settings?.outputDir,
    settings?.cacheDir,
    settings?.proxyMode !== "manual" || isValidManualProxyUrl(settings?.proxyUrl || ""),
  ].filter(Boolean).length;
  const handleTaskFilterChange = useCallback((filter: TaskFilter) => setTaskFilter(filter), []);
  const handleToolChange = useCallback((tool: TraceTool) => setActiveTool(tool), []);
  const openPath = useCallback((path: string) => void cnpaper.openPath(path), []);
  const copyText = useCallback((text: string) => void cnpaper.copyText(text), []);

  useEffect(() => {
    void cnpaper.getSettings().then(setSettings);
    return cnpaper.onTaskEvent((event) => applyTaskEvent(event));
  }, []);

  useEffect(() => {
    void refreshProjectWorkspace(settings?.activeProjectId);
  }, [settings?.activeProjectId, taskList.length]);

  const applyTaskEvent = useCallback((event: TaskEventEnvelope) => {
    const payload = event.payload || {};
    const id = payload.id || payload.taskId;
    if (!id) return;
    setTasks((current) => {
      const previous = current[id] || {
        id,
        inputPath: payload.inputPath || "",
        status: "queued",
      };
      const next: TaskView = { ...previous, ...payload, id };
      if (event.type === "progress") {
        next.phase = payload.progress?.phase;
        next.message = payload.progress?.message;
        next.status = "running";
      }
      if (event.type === "result") {
        next.status = payload.result?.status || "done";
        next.outputPath = payload.result?.outputPath;
        next.qaPath = payload.result?.qaPath;
        next.logPath = payload.result?.logPath;
        next.message =
          next.status === "blocked"
            ? "质量检查发现严重问题，已阻断 Word 输出。"
            : "中文 Word 已生成。";
      }
      if (event.type === "error") {
        next.status = "failed";
        next.error = payload.error;
        next.message = payload.error;
      }
      if (event.type === "cancelled") {
        next.status = "cancelled";
        next.message = "任务已取消。";
      }
      return { ...current, [id]: next };
    });
  }, []);

  async function pickFiles() {
    const files = await cnpaper.pickPdf();
    addSelectedFiles(files);
  }

  const addSelectedFiles = useCallback((files: string[]) => {
    const pdfs = files.filter((path) => /\.pdf$/i.test(path));
    if (!pdfs.length) return;
    setSelectedFiles((current) => Array.from(new Set([...current, ...pdfs])));
  }, []);

  const removeSelectedFile = useCallback((path: string) => {
    setSelectedFiles((current) => current.filter((file) => file !== path));
  }, []);

  async function startSelected() {
    if (!canStart || !currentTaskOptions) return;
    await cnpaper.startTasks(selectedFiles, currentTaskOptions);
    setSelectedFiles([]);
  }

  const retryTask = useCallback(async (task: TaskView) => {
    if (!task.inputPath || task.status === "queued" || task.status === "running") {
      return;
    }
    await cnpaper.startTasks([task.inputPath], makeRetryOptions(task, currentTaskOptions));
  }, [currentTaskOptions]);

  async function retryFailedTasks() {
    if (!retryableFailedPaths.length || !currentTaskOptions) return;
    await cnpaper.startTasks(retryableFailedPaths, currentTaskOptions);
  }

  const clearTasks = useCallback((predicate: (task: TaskView) => boolean) => {
    setTasks((current) =>
      Object.fromEntries(Object.entries(current).filter(([, task]) => !predicate(task))),
    );
  }, []);

  async function saveSettings(next: DesktopSettings) {
    const saved = await cnpaper.saveSettings(next);
    setSettings(saved);
  }

  async function refreshProjectWorkspace(projectId?: string) {
    setProjectLoading(true);
    try {
      const [nextProjects, nextDashboard] = await Promise.all([
        cnpaper.listProjects(),
        cnpaper.getProjectDashboard(projectId),
      ]);
      setProjects(nextProjects);
      setProjectDashboard(nextDashboard);
    } finally {
      setProjectLoading(false);
    }
  }

  async function createProject(request: { name: string; description?: string; rootDir?: string }) {
    if (!settings) return;
    const project = await cnpaper.createProject(request);
    const saved = await cnpaper.saveSettings({ ...settings, activeProjectId: project.id });
    setSettings(saved);
    await refreshProjectWorkspace(project.id);
  }

  async function selectProject(projectId: string) {
    if (!settings) return;
    const saved = await cnpaper.saveSettings({ ...settings, activeProjectId: projectId });
    setSettings(saved);
    await refreshProjectWorkspace(projectId);
  }

  if (!settings) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <span className="spinner" />
          <span>正在加载中文文献翻译器...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">文</div>
          <div>
            <h1>中文文献翻译器</h1>
            <p>英文 PDF 转中文 Word</p>
          </div>
        </div>

        <nav className="nav-list" aria-label="主要流程">
          <a className="nav-item active" href="#project-workspace">
            <span>0</span>
            项目工作台
          </a>
          <a className="nav-item" href="#workspace">
            <span>1</span>
            导入文献
          </a>
          <a className="nav-item" href="#settings">
            <span>2</span>
            服务配置
          </a>
          <a className="nav-item" href="#tasks">
            <span>3</span>
            生成结果
          </a>
          <a className="nav-item" href="#traceability">
            <span>4</span>
            历史追溯
          </a>
        </nav>

        <div className="sidebar-status">
          <div>
            <strong>{readyCount}/5</strong>
            <span>关键配置已完成</span>
          </div>
          <div>
            <strong>{taskList.length}</strong>
            <span>历史任务</span>
          </div>
        </div>
      </aside>

      <main className="content">
        <header className="hero">
          <div>
            <p className="eyebrow">桌面版安全管线</p>
            <h2>把英文论文稳定生成中文 Word</h2>
            <p>
              默认执行严格质量检查，拦截提示词泄露、图内文字识别垃圾、占位符残留和核心术语误译。
            </p>
          </div>
          <div className="hero-actions">
            <button className="primary-button" disabled={!canStart} onClick={startSelected}>
              开始生成中文 Word
            </button>
          </div>
        </header>

        <section id="project-workspace" className="project-workspace">
          <ProjectWorkspacePanel
            settings={settings}
            projects={projects}
            dashboard={projectDashboard}
            loading={projectLoading}
            onCreateProject={createProject}
            onSelectProject={selectProject}
            onRefresh={() => refreshProjectWorkspace(settings.activeProjectId)}
            onOpenTool={handleToolChange}
            onOpenPath={openPath}
            onCopyText={copyText}
          />
        </section>

        <section id="workspace" className="workspace-grid">
          <div className="panel import-panel">
            <div className="section-head">
              <div>
                <span className="step-label">步骤 1</span>
                <h3>导入 PDF</h3>
              </div>
              <div className="section-actions">
                <span className="count-pill">{selectedFiles.length} 个待处理</span>
                <button className="primary-button compact" onClick={pickFiles}>
                  导入 PDF
                </button>
              </div>
            </div>

            <div
              role="button"
              tabIndex={0}
              className={`drop-zone ${dragActive ? "active" : ""}`}
              onClick={pickFiles}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  void pickFiles();
                }
              }}
              onDragEnter={(event) => {
                event.preventDefault();
                setDragActive(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={(event) => {
                event.preventDefault();
                setDragActive(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDragActive(false);
                const files = Array.from(event.dataTransfer.files)
                  .map((file) => cnpaper.getDroppedFilePath(file))
                  .filter(Boolean);
                addSelectedFiles(files);
              }}
            >
              <div className="drop-icon">PDF</div>
              <strong>拖拽 PDF 到这里</strong>
              <span>或点击此区域选择文件</span>
            </div>

            <div className="file-list">
              {selectedFiles.length === 0 ? (
                <div className="empty-state">
                  <strong>还没有选择文件</strong>
                  <span>导入 PDF 后，软件会按队列上传解析、翻译并生成中文 Word。</span>
                </div>
              ) : (
                selectedFiles.map((file) => (
                  <div key={file} className="file-item">
                    <div>
                      <strong>{fileName(file)}</strong>
                      <span>{file}</span>
                    </div>
                    <button className="ghost-button" onClick={() => removeSelectedFile(file)}>
                      移除
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="import-actions">
              <button
                className="ghost-button"
                disabled={!selectedFiles.length}
                onClick={() => setSelectedFiles([])}
              >
                清空列表
              </button>
            </div>

            <BatchWorkbench
              selectedFiles={selectedFiles}
              tasks={taskList}
              settings={settings}
              onRetryFailed={retryFailedTasks}
            />
          </div>

          <div className="panel checklist-panel">
            <div className="section-head">
              <div>
                <span className="step-label">步骤 2</span>
                <h3>生成前检查</h3>
              </div>
            </div>
            <ReadinessItem
              ok={Boolean(settings.mineruToken)}
              title="MinerU 密钥"
              detail="用于解析 PDF、下载解析结果和图片资源。"
            />
            <ReadinessItem
              ok={Boolean(settings.translatorApiKey)}
              title="翻译接口密钥"
              detail="用于调用 OpenAI 兼容接口生成中文译文。"
            />
            <ReadinessItem
              ok={Boolean(settings.outputDir)}
              title="输出目录"
              detail={settings.outputDir || "尚未选择输出位置。"}
            />
            <ReadinessItem
              ok={Boolean(settings.cacheDir)}
              title="缓存目录"
              detail={settings.cacheDir || "尚未选择缓存位置。"}
            />
            <ReadinessItem
              ok={settings.proxyMode !== "manual" || isValidManualProxyUrl(settings.proxyUrl)}
              title="手动代理"
              detail={
                settings.proxyMode === "manual"
                  ? settings.proxyUrl || "手动代理模式需要填写代理地址。"
                  : "当前未启用手动代理。"
              }
            />
            <PreflightIssueList issues={preflightIssues} />
            <div className="notice">
              MinerU 密钥和翻译接口密钥仅保存在本机设置文件中。请勿把密钥提交到源码或日志。
            </div>
          </div>
        </section>

        <section className="panel mode-panel">
          <div className="section-head">
            <div>
              <span className="step-label">文档策略</span>
              <h3>Word 模式、模板与术语表</h3>
            </div>
          </div>
          <DocumentOptions settings={settings} onChange={saveSettings} />
        </section>

        <section id="settings" className="panel settings-panel">
          <div className="section-head">
            <div>
              <span className="step-label">服务配置</span>
              <h3>翻译、网络与输出</h3>
            </div>
          </div>
          <SettingsForm settings={settings} onChange={saveSettings} />
        </section>

        <section id="tasks" className="panel tasks-panel">
          <div className="section-head">
            <div>
              <span className="step-label">步骤 3</span>
              <h3>任务队列</h3>
            </div>
            <div className="task-queue-actions">
              <button
                className="secondary-button compact"
                type="button"
                disabled={!settings.outputDir}
                onClick={() => cnpaper.openPath(settings.outputDir)}
              >
                打开输出目录
              </button>
              <div className="task-filter" aria-label="任务状态筛选">
                {TASK_FILTERS.map((filter) => (
                  <button
                    key={filter.key}
                    className={filter.key === taskFilter ? "active" : ""}
                    type="button"
                    onClick={() => handleTaskFilterChange(filter.key)}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>
              <div className="task-clean-actions">
                <button
                  className="secondary-button compact"
                  type="button"
                  disabled={!retryableFailedPaths.length}
                  onClick={retryFailedTasks}
                >
                  重试全部失败/阻断
                </button>
                <button
                  className="ghost-button"
                  type="button"
                  disabled={!hasCompletedTasks}
                  onClick={() => clearTasks((task) => task.status === "done")}
                >
                  清除已完成
                </button>
                <button
                  className="danger-button"
                  type="button"
                  disabled={!hasFailedTasks}
                  onClick={() =>
                    clearTasks((task) => task.status === "failed" || task.status === "blocked")
                  }
                >
                  清除失败/阻断
                </button>
              </div>
            </div>
          </div>
          <div className="task-summary" aria-label="任务摘要">
            <span>总计 {taskStats.total}</span>
            <span>进行中 {taskStats.active}</span>
            <span>成功 {taskStats.done}</span>
            <span>失败 {taskStats.failed}</span>
            <span>阻断 {taskStats.blocked}</span>
          </div>
          <div className="tasks">
            {taskList.length === 0 ? (
              <div className="empty-state task-empty">
                <strong>暂无任务</strong>
                <span>完成一次生成后，可以在这里打开 Word、质量报告和运行日志。</span>
              </div>
            ) : filteredTaskList.length === 0 ? (
              <div className="empty-state task-empty">
                <strong>没有匹配任务</strong>
                <span>切换状态筛选可以查看其他任务。</span>
              </div>
            ) : (
              filteredTaskList.map((task) => (
                <TaskRow key={task.id} task={task} onRetry={retryTask} onOpenPath={openPath} onCopyText={copyText} />
              ))
            )}
          </div>
        </section>

        <section id="traceability" className="panel trace-panel">
          <div className="section-head">
            <div>
              <span className="step-label">追溯与质量</span>
              <h3>任务历史与质量对比</h3>
            </div>
            <div className="task-filter" aria-label="追溯面板切换">
              {TRACE_TOOLS.map((tool) => (
                <button
                  key={tool.key}
                  className={activeTool === tool.key ? "active" : ""}
                  type="button"
                  onClick={() => handleToolChange(tool.key)}
                >
                  {tool.label}
                </button>
              ))}
            </div>
          </div>
          <TraceabilityPanel
            activeTool={activeTool}
            tasks={taskList}
            settings={settings}
            projectDashboard={projectDashboard}
            onRetry={retryTask}
            onSettingsChange={saveSettings}
            onOpenPath={openPath}
            onCopyText={copyText}
          />
        </section>
      </main>
    </div>
  );
}

function SettingsForm({
  settings,
  onChange,
}: {
  settings: DesktopSettings;
  onChange(settings: DesktopSettings): void;
}) {
  const update = (patch: Partial<DesktopSettings>) => onChange({ ...settings, ...patch });
  return (
    <div className="settings-layout">
      <div className="settings-card">
        <h4>服务密钥</h4>
        <Field label="MinerU 密钥">
          <input
            type="password"
            value={settings.mineruToken}
            placeholder="粘贴 MinerU 后台生成的密钥"
            onChange={(event) => update({ mineruToken: event.target.value })}
          />
        </Field>
        <Field label="翻译接口密钥">
          <input
            type="password"
            value={settings.translatorApiKey}
            placeholder="OpenAI 兼容接口密钥"
            onChange={(event) => update({ translatorApiKey: event.target.value })}
          />
        </Field>
      </div>

      <div className="settings-card">
        <h4>模型与网络</h4>
        <Field label="接口地址">
          <input
            value={settings.translatorEndpoint}
            onChange={(event) => update({ translatorEndpoint: event.target.value })}
          />
        </Field>
        <Field label="模型名称">
          <input
            value={settings.translatorModel}
            onChange={(event) => update({ translatorModel: event.target.value })}
          />
        </Field>
        <Field label="代理模式">
          <select
            value={settings.proxyMode}
            onChange={(event) =>
              update({ proxyMode: event.target.value as DesktopSettings["proxyMode"] })
            }
          >
            <option value="system">跟随系统代理</option>
            <option value="direct">直连</option>
            <option value="manual">手动代理</option>
          </select>
        </Field>
        <Field label="代理地址">
          <input
            value={settings.proxyUrl}
            placeholder="http://127.0.0.1:7890"
            onChange={(event) => update({ proxyUrl: event.target.value })}
          />
        </Field>
      </div>

      <div className="settings-card wide">
        <h4>输出与质量</h4>
        <Field label="中文 Word 输出目录">
          <div className="path-input">
            <input
              value={settings.outputDir}
              onChange={(event) => update({ outputDir: event.target.value })}
            />
            <button
              className="secondary-button"
              onClick={async () => {
                const dir = await cnpaper.pickDir();
                if (dir) update({ outputDir: dir });
              }}
            >
              选择
            </button>
            <button
              className="ghost-button path-open"
              disabled={!settings.outputDir}
              onClick={() => cnpaper.openPath(settings.outputDir)}
            >
              打开
            </button>
          </div>
        </Field>
        <Field label="缓存目录">
          <div className="path-input">
            <input
              value={settings.cacheDir}
              onChange={(event) => update({ cacheDir: event.target.value })}
            />
            <button
              className="secondary-button"
              onClick={async () => {
                const dir = await cnpaper.pickDir();
                if (dir) update({ cacheDir: dir });
              }}
            >
              选择
            </button>
            <button
              className="ghost-button path-open"
              disabled={!settings.cacheDir}
              onClick={() => cnpaper.openPath(settings.cacheDir)}
            >
              打开
            </button>
          </div>
        </Field>
        <div className="option-row">
          <Field label="同时处理数量">
            <input
              type="number"
              min={1}
              max={4}
              value={settings.concurrency}
              onChange={(event) => update({ concurrency: Number(event.target.value) })}
            />
          </Field>
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.strictQA}
              onChange={(event) => update({ strictQA: event.target.checked })}
            />
            <span />
            严格质量检查
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.keepIntermediate}
              onChange={(event) => update({ keepIntermediate: event.target.checked })}
            />
            <span />
            保留中间产物
          </label>
        </div>
      </div>
    </div>
  );
}

const BatchWorkbench = memo(function BatchWorkbench({
  selectedFiles,
  tasks,
  settings,
  onRetryFailed,
}: {
  selectedFiles: string[];
  tasks: TaskView[];
  settings: DesktopSettings;
  onRetryFailed(): void;
}) {
  const stats = summarizeTasks(tasks);
  const failedCount = tasks.filter((task) => task.status === "failed" || task.status === "blocked").length;
  const mode = WORD_MODES.find((item) => item.key === settings.wordMode);
  const template = WORD_TEMPLATES.find((item) => item.id === settings.templateId);
  return (
    <div className="workbench-strip" aria-label="批量工作台">
      <WorkbenchMetric label="待处理" value={selectedFiles.length} />
      <WorkbenchMetric label="队列中" value={stats.active} />
      <WorkbenchMetric label="已完成" value={stats.done} />
      <WorkbenchMetric label="失败/阻断" value={failedCount} />
      <div className="workbench-note">
        <strong>{mode?.title || "中文 Word"}</strong>
        <span>{template?.title || "学术论文"} · {settings.glossary.length} 个术语</span>
      </div>
      <button className="secondary-button compact" type="button" disabled={!failedCount} onClick={onRetryFailed}>
        重试失败
      </button>
    </div>
  );
});

const WorkbenchMetric = memo(function WorkbenchMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="workbench-metric">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
});

function ProjectWorkspacePanel({
  settings,
  projects,
  dashboard,
  loading,
  onCreateProject,
  onSelectProject,
  onRefresh,
  onOpenTool,
  onOpenPath,
  onCopyText,
}: {
  settings: DesktopSettings;
  projects: ProjectSummary[];
  dashboard: ProjectDashboard | null;
  loading: boolean;
  onCreateProject(request: { name: string; description?: string; rootDir?: string }): void;
  onSelectProject(projectId: string): void;
  onRefresh(): void;
  onOpenTool(tool: TraceTool): void;
  onOpenPath(path: string): void;
  onCopyText(text: string): void;
}) {
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const activeProject = dashboard?.project || projects.find((project) => project.id === settings.activeProjectId) || projects[0];
  const stats = dashboard?.stats || {
    papers: 0,
    parsed: 0,
    translated: 0,
    notes: 0,
    failed: 0,
    ragIndexes: 0,
    artifacts: 0,
    privacyRisks: 0,
  };
  const recentPapers = dashboard?.recentPapers || [];
  const canCreate = Boolean(draftName.trim());

  async function pickProjectRoot() {
    const rootDir = await cnpaper.pickDir();
    if (!rootDir) return;
    await onCreateProject({
      name: draftName.trim() || fileName(rootDir),
      description: draftDescription.trim(),
      rootDir,
    });
    setDraftName("");
    setDraftDescription("");
  }

  function createInOutputDir() {
    if (!canCreate) return;
    void onCreateProject({ name: draftName.trim(), description: draftDescription.trim() });
    setDraftName("");
    setDraftDescription("");
  }

  return (
    <div className="project-layout">
      <div className="panel project-selector">
        <div className="section-head">
          <div>
            <span className="step-label">项目工作区</span>
            <h3>选择或创建项目</h3>
          </div>
          <button className="secondary-button compact" type="button" disabled={loading} onClick={onRefresh}>
            {loading ? "刷新中" : "刷新"}
          </button>
        </div>
        <div className="project-current">
          <span className="status-pill">{activeProject ? "当前项目" : "未选择"}</span>
          <strong>{activeProject?.name || "默认工作区"}</strong>
          <p>{activeProject?.description || "项目会聚合本地历史、RAG 索引、报告和导出产物。"}</p>
          <div className="project-path-row">
            <span>{activeProject?.rootDir || settings.outputDir}</span>
            {(activeProject?.rootDir || settings.outputDir) && (
              <button className="ghost-button" type="button" onClick={() => onOpenPath(activeProject?.rootDir || settings.outputDir)}>
                打开
              </button>
            )}
          </div>
        </div>
        <div className="project-picker">
          <select value={activeProject?.id || ""} onChange={(event) => onSelectProject(event.target.value)}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name} · {project.paperCount} 篇
              </option>
            ))}
          </select>
        </div>
        <div className="project-create">
          <input value={draftName} placeholder="新项目名称" onChange={(event) => setDraftName(event.target.value)} />
          <input
            value={draftDescription}
            placeholder="项目备注，例如课题方向、综述主题"
            onChange={(event) => setDraftDescription(event.target.value)}
          />
          <div className="project-create-actions">
            <button className="secondary-button compact" type="button" disabled={!canCreate} onClick={createInOutputDir}>
              创建
            </button>
            <button className="ghost-button" type="button" onClick={pickProjectRoot}>
              选择目录创建
            </button>
          </div>
        </div>
      </div>

      <div className="panel project-dashboard">
        <div className="section-head">
          <div>
            <span className="step-label">项目仪表盘</span>
            <h3>论文、解析、翻译和风险</h3>
          </div>
          <button className="ghost-button" type="button" onClick={() => onCopyText(makeProjectSummary(dashboard))}>
            复制摘要
          </button>
        </div>
        <div className="project-metrics">
          <ProjectMetric label="论文" value={stats.papers} />
          <ProjectMetric label="已解析" value={stats.parsed} />
          <ProjectMetric label="已翻译" value={stats.translated} />
          <ProjectMetric label="笔记/报告" value={stats.notes} />
          <ProjectMetric label="失败/阻断" value={stats.failed} tone={stats.failed ? "risk" : "ok"} />
          <ProjectMetric label="隐私风险分" value={stats.privacyRisks} tone={stats.privacyRisks > 40 ? "risk" : stats.privacyRisks ? "warn" : "ok"} />
        </div>
        <div className="project-action-grid">
          <ProjectAction title="项目级术语库" detail={`${settings.glossary.length} 个术语，随任务快照传入`} onClick={() => onOpenTool("glossary")} />
          <ProjectAction title="项目级多论文问答" detail={`${stats.ragIndexes} 个本地索引可供检索`} onClick={() => onOpenTool("project-qa")} />
          <ProjectAction title="综述矩阵/复现计划书" detail={`${dashboard?.matrixPreview.length || 0} 行矩阵预览`} onClick={() => onOpenTool("matrix")} />
          <ProjectAction title="跨论文对比/推荐" detail="按 RAG 关键词和历史产物做本地推荐" onClick={() => onOpenTool("paper-map")} />
          <ProjectAction title="方法流程图/精读报告 2.0" detail="集中打开报告、流程图和导出产物" onClick={() => onOpenTool("reports")} />
          <ProjectAction title="安全隐私审计增强" detail="检查密钥、缓存、RAG、历史和 OCR 队列" onClick={() => onOpenTool("privacy")} />
        </div>
      </div>

      <div className="panel project-recent">
        <div className="section-head">
          <div>
            <span className="step-label">最近论文</span>
            <h3>项目论文入口</h3>
          </div>
        </div>
        {recentPapers.length === 0 ? (
          <div className="empty-state">
            <strong>暂无项目论文</strong>
            <span>完成生成或选择包含历史产物的项目后，这里会显示最近论文。</span>
          </div>
        ) : (
          <div className="project-paper-list">
            {recentPapers.map((paper) => (
              <div className="project-paper-row" key={paper.id}>
                <div>
                  <strong>{paper.title}</strong>
                  <span>{paper.status} · {paper.updatedAt || "未记录时间"}</span>
                </div>
                <div className="history-actions">
                  {paper.outputPath && (
                    <button className="ghost-button" type="button" onClick={() => onOpenPath(paper.outputPath!)}>
                      Word
                    </button>
                  )}
                  {paper.qaPath && (
                    <button className="ghost-button" type="button" onClick={() => onOpenPath(paper.qaPath!)}>
                      QA
                    </button>
                  )}
                  {paper.notesPath && (
                    <button className="ghost-button" type="button" onClick={() => onOpenPath(paper.notesPath!)}>
                      笔记
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ProjectMetric({ label, value, tone = "neutral" }: { label: string; value: number; tone?: "neutral" | "ok" | "warn" | "risk" }) {
  return (
    <div className={`project-metric ${tone}`}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function ProjectAction({ title, detail, onClick }: { title: string; detail: string; onClick(): void }) {
  return (
    <button className="project-action" type="button" onClick={onClick}>
      <strong>{title}</strong>
      <span>{detail}</span>
    </button>
  );
}

const DocumentOptions = memo(function DocumentOptions({
  settings,
  onChange,
}: {
  settings: DesktopSettings;
  onChange(settings: DesktopSettings): void;
}) {
  const update = (patch: Partial<DesktopSettings>) => onChange({ ...settings, ...patch });
  return (
    <div className="document-options">
      <div className="option-group">
        <h4>Word 模式</h4>
        <div className="choice-grid">
          {WORD_MODES.map((mode) => (
            <button
              key={mode.key}
              className={`choice-card ${settings.wordMode === mode.key ? "active" : ""}`}
              type="button"
              onClick={() => update({ wordMode: mode.key })}
            >
              <strong>{mode.title}</strong>
              <span>{mode.detail}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="option-group">
        <h4>模板选择</h4>
        <div className="choice-grid template-grid">
          {WORD_TEMPLATES.map((template) => (
            <button
              key={template.id}
              className={`choice-card ${settings.templateId === template.id ? "active" : ""}`}
              type="button"
              onClick={() => update({ templateId: template.id })}
            >
              <strong>{template.title}</strong>
              <span>{template.detail}</span>
            </button>
          ))}
        </div>
      </div>

      <GlossaryEditor
        glossary={settings.glossary}
        onChange={(glossary) => update({ glossary })}
      />
      <CompareServiceEditor
        services={settings.compareServices}
        onChange={(compareServices) => update({ compareServices })}
      />
    </div>
  );
});

const CompareServiceEditor = memo(function CompareServiceEditor({
  services,
  onChange,
}: {
  services: CompareServiceSettings[];
  onChange(services: CompareServiceSettings[]): void;
}) {
  const updateService = (index: number, patch: Partial<CompareServiceSettings>) =>
    onChange(services.map((service, itemIndex) => (itemIndex === index ? { ...service, ...patch } : service)));
  const removeService = (index: number) => onChange(services.filter((_, itemIndex) => itemIndex !== index));
  return (
    <div className="option-group glossary-editor">
      <div className="inline-head">
        <h4>译文对比服务</h4>
        <button
          className="secondary-button compact"
          type="button"
          onClick={() =>
            onChange([
              ...services,
              {
                id: `compare-${Date.now()}`,
                name: "",
                endpoint: "https://api.openai.com/v1/chat/completions",
                model: "",
                apiKey: "",
              },
            ])
          }
        >
          添加服务
        </button>
      </div>
      {services.length === 0 ? (
        <div className="empty-state">
          <strong>仅使用主翻译服务</strong>
          <span>可添加 DeepSeek、OpenAI 兼容或其他服务，用于同段文本并排比较。</span>
        </div>
      ) : (
        <div className="compare-service-list">
          {services.map((service, index) => (
            <div className="compare-service-row" key={service.id || index}>
              <input
                value={service.name}
                placeholder="服务名称"
                onChange={(event) => updateService(index, { name: event.target.value })}
              />
              <input
                value={service.endpoint}
                placeholder="接口地址"
                onChange={(event) => updateService(index, { endpoint: event.target.value })}
              />
              <input
                value={service.model}
                placeholder="模型"
                onChange={(event) => updateService(index, { model: event.target.value })}
              />
              <input
                type="password"
                value={service.apiKey}
                placeholder="API Key"
                onChange={(event) => updateService(index, { apiKey: event.target.value })}
              />
              <button className="ghost-button" type="button" onClick={() => removeService(index)}>
                移除
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

const GlossaryEditor = memo(function GlossaryEditor({
  glossary,
  onChange,
}: {
  glossary: GlossaryTerm[];
  onChange(glossary: GlossaryTerm[]): void;
}) {
  const updateTerm = (index: number, patch: Partial<GlossaryTerm>) =>
    onChange(glossary.map((term, itemIndex) => (itemIndex === index ? { ...term, ...patch } : term)));
  const removeTerm = (index: number) => onChange(glossary.filter((_, itemIndex) => itemIndex !== index));
  return (
    <div className="option-group glossary-editor">
      <div className="inline-head">
        <h4>术语表</h4>
        <button
          className="secondary-button compact"
          type="button"
          onClick={() => onChange([...glossary, { source: "", target: "", note: "" }])}
        >
          添加术语
        </button>
      </div>
      {glossary.length === 0 ? (
        <div className="empty-state">
          <strong>暂无术语</strong>
          <span>可先维护英文术语、中文译名和备注，任务启动时会保存这份配置快照。</span>
        </div>
      ) : (
        <div className="glossary-list">
          {glossary.map((term, index) => (
            <div className="glossary-row" key={index}>
              <input
                value={term.source}
                placeholder="英文术语"
                onChange={(event) => updateTerm(index, { source: event.target.value })}
              />
              <input
                value={term.target}
                placeholder="中文译名"
                onChange={(event) => updateTerm(index, { target: event.target.value })}
              />
              <input
                value={term.note}
                placeholder="备注"
                onChange={(event) => updateTerm(index, { note: event.target.value })}
              />
              <button className="ghost-button" type="button" onClick={() => removeTerm(index)}>
                移除
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

const PreflightIssueList = memo(function PreflightIssueList({ issues }: { issues: PreflightIssue[] }) {
  if (!issues.length) {
    return (
      <div className="preflight-status ok">
        <strong>预检通过</strong>
        <span>当前配置可以开始生成。</span>
      </div>
    );
  }

  return (
    <div className="preflight-status warn">
      <strong>生成前需要处理 {issues.length} 个问题</strong>
      <ul>
        {issues.map((issue) => (
          <li key={issue.field}>{issue.message}</li>
        ))}
      </ul>
    </div>
  );
});

const ReadinessItem = memo(function ReadinessItem({
  ok,
  title,
  detail,
}: {
  ok: boolean;
  title: string;
  detail: string;
}) {
  return (
    <div className={`readiness-item ${ok ? "ok" : ""}`}>
      <span>{ok ? "✓" : "!"}</span>
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
    </div>
  );
});

const TaskRow = memo(function TaskRow({
  task,
  onRetry,
  onOpenPath,
  onCopyText,
}: {
  task: TaskView;
  onRetry(task: TaskView): void;
  onOpenPath(path: string): void;
  onCopyText(text: string): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const statusLabel = STATUS_LABELS[task.status] || task.status;
  const phaseLabel = task.phase ? PHASE_LABELS[task.phase] || task.phase : "";
  const message = task.message || task.error || phaseLabel || "等待开始";
  const taskDetails = makeTaskDetails(task, statusLabel, phaseLabel, message);
  const modeLabel = WORD_MODES.find((mode) => mode.key === task.appOptions?.wordMode)?.title || "仅中文";
  const templateLabel =
    WORD_TEMPLATES.find((template) => template.id === task.appOptions?.templateId)?.title || "纯译文版";

  return (
    <div className={`task-card ${task.status}`}>
      <div className="task-main">
        <div className="task-title">
          <strong>{fileName(task.inputPath)}</strong>
          <span>{task.inputPath}</span>
        </div>
        <span className="status-pill">{statusLabel}</span>
      </div>
      <div className="progress-line">
        <span>{phaseLabel || statusLabel}</span>
        <p>{message}</p>
        <small>
          {modeLabel} · {templateLabel} · {task.appOptions?.glossary?.length || 0} 个术语
        </small>
      </div>
      <div className="task-actions">
        {task.outputPath && (
          <button className="secondary-button" onClick={() => onOpenPath(task.outputPath!)}>
            打开 Word
          </button>
        )}
        {task.outputPath && (
          <button className="ghost-button" onClick={() => onCopyText(task.outputPath || "")}>
            复制 Word 路径
          </button>
        )}
        {task.qaPath && (
          <button className="ghost-button" onClick={() => onOpenPath(task.qaPath!)}>
            查看质量报告
          </button>
        )}
        <button className="ghost-button" onClick={() => onCopyText(makeQualityComparePlaceholder(task))}>
          质量对比
        </button>
        {task.qaPath && (
          <button className="ghost-button" onClick={() => onCopyText(task.qaPath || "")}>
            复制质量报告路径
          </button>
        )}
        {task.logPath && (
          <button className="ghost-button" onClick={() => onOpenPath(task.logPath!)}>
            查看日志
          </button>
        )}
        {task.logPath && (
          <button className="ghost-button" onClick={() => onCopyText(task.logPath || "")}>
            复制日志路径
          </button>
        )}
        {task.error && (
          <button className="ghost-button" onClick={() => onCopyText(task.error || "")}>
            复制错误
          </button>
        )}
        {["failed", "blocked", "cancelled"].includes(task.status) && (
          <button className="secondary-button" onClick={() => onRetry(task)}>
            重试
          </button>
        )}
        {(task.status === "queued" || task.status === "running") && (
          <button className="danger-button" onClick={() => cnpaper.cancelTask(task.id)}>
            取消
          </button>
        )}
        <button
          className="ghost-button"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起详情" : "详情"}
        </button>
        <button className="ghost-button" type="button" onClick={() => onCopyText(taskDetails)}>
          复制详情
        </button>
      </div>
      {expanded && (
        <div className="task-details">
          <DetailItem label="任务 ID" value={task.id} />
          <DetailItem label="输入文件" value={task.inputPath} wide />
          <DetailItem label="状态" value={statusLabel} />
          <DetailItem label="阶段" value={phaseLabel || task.phase || "-"} />
          <DetailItem label="消息" value={message} wide />
          <DetailItem label="Word 模式" value={modeLabel} />
          <DetailItem label="模板" value={templateLabel} />
          <DetailItem label="术语数量" value={String(task.appOptions?.glossary?.length || 0)} />
          <DetailItem label="输出 Word" value={task.outputPath || "-"} wide />
          <DetailItem label="质量报告" value={task.qaPath || "-"} wide />
          <DetailItem label="日志" value={task.logPath || "-"} wide />
          <DetailItem label="错误" value={task.error || "-"} wide />
        </div>
      )}
    </div>
  );
});

function DetailItem({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`task-detail-item ${wide ? "wide" : ""}`}>
      <strong>{label}</strong>
      <span>{value}</span>
    </div>
  );
}

function TraceabilityPanel({
  activeTool,
  tasks,
  settings,
  projectDashboard,
  onRetry,
  onSettingsChange,
  onOpenPath,
  onCopyText,
}: {
  activeTool: TraceTool;
  tasks: TaskView[];
  settings: DesktopSettings;
  projectDashboard: ProjectDashboard | null;
  onRetry(task: TaskView): void;
  onSettingsChange(settings: DesktopSettings): void;
  onOpenPath(path: string): void;
  onCopyText(text: string): void;
}) {
  if (activeTool === "history") {
    return <TaskHistoryPanel tasks={tasks} onRetry={onRetry} onOpenPath={onOpenPath} />;
  }
  if (activeTool === "quality") {
    return <QualityComparePanel tasks={tasks} onCopyText={onCopyText} />;
  }
  if (activeTool === "project-qa") {
    return <ProjectQuestionPanel settings={settings} dashboard={projectDashboard} />;
  }
  if (activeTool === "matrix") {
    return <ReviewMatrixPanel dashboard={projectDashboard} onCopyText={onCopyText} />;
  }
  if (activeTool === "paper-map") {
    return <PaperMapPanel settings={settings} dashboard={projectDashboard} onOpenPath={onOpenPath} />;
  }
  if (activeTool === "reports") {
    return <ReportEntrypointPanel dashboard={projectDashboard} onOpenPath={onOpenPath} />;
  }
  if (activeTool === "rag") {
    return <RagPanel tasks={tasks} />;
  }
  if (activeTool === "exports") {
    return <ExportPanel tasks={tasks} onOpenPath={onOpenPath} onCopyText={onCopyText} />;
  }
  if (activeTool === "versions") {
    return <VersionComparePanel tasks={tasks} onCopyText={onCopyText} />;
  }
  if (activeTool === "privacy") {
    return <PrivacyAuditPanel />;
  }
  if (activeTool === "ocr") {
    return <OcrRerunPanel tasks={tasks} />;
  }
  return <ProjectGlossaryPanel settings={settings} onChange={onSettingsChange} />;
}

function TaskHistoryPanel({
  tasks,
  onRetry,
  onOpenPath,
}: {
  tasks: TaskView[];
  onRetry(task: TaskView): void;
  onOpenPath(path: string): void;
}) {
  const [history, setHistory] = useState<PipelineHistoryEntry[]>([]);
  useEffect(() => {
    void cnpaper.listHistory().then(setHistory);
  }, [tasks.length]);
  const recentTasks = tasks.slice(0, 8);
  if (!recentTasks.length && !history.length) {
    return (
      <div className="empty-state task-empty">
        <strong>暂无历史</strong>
        <span>任务开始后会在这里按时间显示状态、模式、模板、报告和日志入口。</span>
      </div>
    );
  }
  return (
    <div className="history-list">
      {recentTasks.map((task) => {
        const modeLabel = WORD_MODES.find((mode) => mode.key === task.appOptions?.wordMode)?.title || "仅中文";
        const templateLabel =
          WORD_TEMPLATES.find((template) => template.id === task.appOptions?.templateId)?.title || "纯译文版";
        return (
          <div className="history-row" key={task.id}>
            <div>
              <strong>{fileName(task.inputPath)}</strong>
              <span>
                {STATUS_LABELS[task.status] || task.status} · {modeLabel} · {templateLabel}
              </span>
            </div>
            <div className="history-actions">
              {task.outputPath && (
                <button className="ghost-button" type="button" onClick={() => onOpenPath(task.outputPath!)}>
                  Word
                </button>
              )}
              {task.qaPath && (
                <button className="ghost-button" type="button" onClick={() => onOpenPath(task.qaPath!)}>
                  质量报告
                </button>
              )}
              {task.logPath && (
                <button className="ghost-button" type="button" onClick={() => onOpenPath(task.logPath!)}>
                  日志
                </button>
              )}
              {["failed", "blocked", "cancelled"].includes(task.status) && (
                <button className="secondary-button compact" type="button" onClick={() => onRetry(task)}>
                  重试
                </button>
              )}
            </div>
          </div>
        );
      })}
      {history.slice(0, 8).map((entry) => (
        <div className="history-row" key={`history-${entry.id}`}>
          <div>
            <strong>{fileName(entry.inputPath)}</strong>
            <span>
              {entry.status} · {WORD_MODES.find((mode) => mode.key === entry.outputMode)?.title || entry.outputMode} ·
              {WORD_TEMPLATES.find((template) => template.id === entry.templatePreset)?.title || entry.templatePreset} ·
              {entry.cacheHit ? "缓存命中" : "新生成"}
            </span>
          </div>
          <div className="history-actions">
            {entry.outputPath && (
              <button className="ghost-button" type="button" onClick={() => onOpenPath(entry.outputPath!)}>
                Word
              </button>
            )}
            {entry.qaPath && (
              <button className="ghost-button" type="button" onClick={() => onOpenPath(entry.qaPath)}>
                质量报告
              </button>
            )}
            {entry.logPath && (
              <button className="ghost-button" type="button" onClick={() => onOpenPath(entry.logPath)}>
                日志
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function QualityComparePanel({ tasks, onCopyText }: { tasks: TaskView[]; onCopyText(text: string): void }) {
  const completedTasks = tasks.filter((task) => task.status === "done" || task.status === "blocked");
  const [text, setText] = useState("");
  const [results, setResults] = useState<TranslationCompareResult[]>([]);
  const [running, setRunning] = useState(false);

  async function runCompare() {
    if (!text.trim()) return;
    setRunning(true);
    try {
      setResults(await cnpaper.compareTranslations(text.trim()));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="quality-placeholder">
      <div>
        <strong>译文质量快速对比</strong>
        <p>粘贴同一段原文，可并排比较主翻译服务和自定义服务的候选译文。</p>
      </div>
      <div className="compare-runner">
        <textarea
          value={text}
          placeholder="粘贴要比较的英文段落"
          onChange={(event) => setText(event.target.value)}
        />
        <button className="primary-button compact" type="button" disabled={!text.trim() || running} onClick={runCompare}>
          {running ? "对比中" : "开始对比"}
        </button>
      </div>
      {results.length > 0 && (
        <div className="compare-results">
          {results.map((result) => (
            <div className={`compare-result ${result.ok ? "" : "failed"}`} key={result.id}>
              <strong>{result.name}</strong>
              <span>{result.elapsedMs} ms</span>
              <p>{result.ok ? result.output : result.error}</p>
              {result.output && (
                <button className="ghost-button" type="button" onClick={() => onCopyText(result.output || "")}>
                  复制译文
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="quality-grid">
        <QualityMetric label="可对比任务" value={completedTasks.length} />
        <QualityMetric label="阻断任务" value={tasks.filter((task) => task.status === "blocked").length} />
        <QualityMetric label="有 QA 报告" value={tasks.filter((task) => task.qaPath).length} />
      </div>
      <div className="quality-list">
        {completedTasks.slice(0, 5).map((task) => (
          <button
            key={task.id}
            className="quality-row"
            type="button"
            onClick={() => onCopyText(makeQualityComparePlaceholder(task))}
          >
            <strong>{fileName(task.inputPath)}</strong>
            <span>{task.qaPath ? "已有质量报告" : "等待质量报告路径"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function QualityMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="quality-metric">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function ProjectQuestionPanel({
  settings,
  dashboard,
}: {
  settings: DesktopSettings;
  dashboard: ProjectDashboard | null;
}) {
  const [query, setQuery] = useState("这组论文主要使用了哪些数据、模型和评价指标？");
  const [scopePath, setScopePath] = useState("");
  const [result, setResult] = useState<RagQueryResult | null>(null);
  const [running, setRunning] = useState(false);
  const papers = dashboard?.recentPapers || [];
  const scopeOptions = papers.filter((paper) => paper.inputPath);

  async function runQuery() {
    if (!query.trim()) return;
    setRunning(true);
    try {
      setResult(await cnpaper.queryRag({ query: query.trim(), scopePath: scopePath || undefined }));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>项目级论文问答</strong>
        <span>
          {dashboard?.project?.name || "默认工作区"} · {dashboard?.stats.ragIndexes || 0} 个本地索引 · 当前项目
          {settings.activeProjectId || "自动选择"}
        </span>
      </div>
      <div className="rag-runner">
        <textarea value={query} placeholder="向项目知识库提问" onChange={(event) => setQuery(event.target.value)} />
        <div className="rag-controls">
          <select value={scopePath} onChange={(event) => setScopePath(event.target.value)}>
            <option value="">项目内全部索引</option>
            {scopeOptions.map((paper) => (
              <option key={paper.id} value={paper.inputPath}>
                {paper.title || fileName(paper.inputPath)}
              </option>
            ))}
          </select>
          <button className="primary-button compact" type="button" disabled={!query.trim() || running} onClick={runQuery}>
            {running ? "检索中" : "提问"}
          </button>
        </div>
      </div>
      {result ? (
        <div className="rag-result">
          <strong>{result.answer}</strong>
          <span>{result.indexPath || "项目级本地索引"}</span>
          <div className="snippet-list">
            {result.snippets.map((snippet) => (
              <div className="snippet-card" key={snippet.id}>
                <strong>{snippet.title}</strong>
                <span>
                  {snippet.sourcePath ? fileName(snippet.sourcePath) : "本地索引"}
                  {snippet.page ? ` · p.${snippet.page}` : ""}
                  {typeof snippet.score === "number" ? ` · score ${snippet.score}` : ""}
                </span>
                <p>{snippet.text}</p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="empty-state">
          <strong>等待提问</strong>
          <span>完成解析后生成的 RAG 索引会在这里用于单篇或项目级检索。</span>
        </div>
      )}
    </div>
  );
}

function ReviewMatrixPanel({
  dashboard,
  onCopyText,
}: {
  dashboard: ProjectDashboard | null;
  onCopyText(text: string): void;
}) {
  const rows = dashboard?.matrixPreview || [];
  const plan = dashboard?.reproducibilityPlan || [];
  const matrixText = makeReviewMatrixText(rows, plan);
  return (
    <div className="tool-stack">
      <div className="tool-intro inline">
        <div>
          <strong>综述矩阵与复现计划</strong>
          <span>{dashboard?.project?.name || "默认工作区"} · {rows.length} 行矩阵预览 · {plan.length} 个复现检查项</span>
        </div>
        <button className="secondary-button compact" type="button" disabled={!rows.length && !plan.length} onClick={() => onCopyText(matrixText)}>
          复制矩阵
        </button>
      </div>
      {rows.length ? (
        <div className="matrix-table" role="table" aria-label="综述矩阵">
          <div className="matrix-row matrix-head" role="row">
            <span>论文</span>
            <span>方法</span>
            <span>数据</span>
            <span>指标</span>
            <span>局限</span>
          </div>
          {rows.map((row) => (
            <div className="matrix-row" role="row" key={row.id}>
              <strong>{row.title}</strong>
              <span>{row.method || "-"}</span>
              <span>{row.dataset || "-"}</span>
              <span>{row.metrics || "-"}</span>
              <span>{row.limitations || "-"}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <strong>暂无综述矩阵</strong>
          <span>完成多篇论文的生成后，项目会自动抽取作者年份、数据、方法、指标和局限。</span>
        </div>
      )}
      <div className="plan-grid">
        {plan.map((item) => (
          <div className={`plan-card ${item.status}`} key={item.id}>
            <strong>{item.title}</strong>
            <span>{item.status === "ready" ? "就绪" : item.status === "partial" ? "部分具备" : "缺失"}</span>
            <p>{item.detail}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function PaperMapPanel({
  settings,
  dashboard,
  onOpenPath,
}: {
  settings: DesktopSettings;
  dashboard: ProjectDashboard | null;
  onOpenPath(path: string): void;
}) {
  const [recommendations, setRecommendations] = useState<ProjectRecommendation[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void cnpaper
      .listProjectRecommendations(settings.activeProjectId || undefined)
      .then((items) => {
        if (!cancelled) setRecommendations(items);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [settings.activeProjectId, dashboard?.generatedAt]);

  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>跨论文对比与相似推荐</strong>
        <span>{loading ? "正在扫描项目索引" : `${recommendations.length} 条本地推荐`}</span>
      </div>
      {recommendations.length ? (
        <div className="recommendation-list">
          {recommendations.map((item) => (
            <div className="recommendation-card" key={item.id}>
              <div>
                <strong>{item.title}</strong>
                <span>{item.reason}</span>
              </div>
              <div className="recommendation-score">
                <strong>{item.score}</strong>
                <span>匹配度</span>
              </div>
              {item.overlaps.length > 0 && (
                <div className="tag-list">
                  {item.overlaps.map((term) => (
                    <span key={term}>{term}</span>
                  ))}
                </div>
              )}
              {item.sourcePath && (
                <button className="ghost-button" type="button" onClick={() => onOpenPath(item.sourcePath)}>
                  打开来源
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <strong>暂无推荐</strong>
          <span>生成多篇论文的本地索引后，系统会按关键词重叠和历史记录推荐可对比论文。</span>
        </div>
      )}
    </div>
  );
}

function ReportEntrypointPanel({
  dashboard,
  onOpenPath,
}: {
  dashboard: ProjectDashboard | null;
  onOpenPath(path: string): void;
}) {
  const [artifacts, setArtifacts] = useState<ExportArtifact[]>([]);
  useEffect(() => {
    void cnpaper.listExportArtifacts().then(setArtifacts);
  }, [dashboard?.generatedAt]);
  const reportArtifacts = artifacts.filter((artifact) =>
    ["report", "markdown", "html", "obsidian", "version-diff", "rag", "privacy"].includes(artifact.kind),
  );
  const papers = dashboard?.recentPapers || [];

  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>中文精读报告 2.0 入口</strong>
        <span>{dashboard?.project?.name || "默认工作区"} · {reportArtifacts.length} 个报告/索引产物</span>
      </div>
      <div className="artifact-grid">
        {reportArtifacts.slice(0, 12).map((artifact) => (
          <div className="artifact-card" key={artifact.id}>
            <span className="artifact-kind">{artifactKindLabel(artifact.kind)}</span>
            <strong>{artifact.title}</strong>
            <p>{artifact.path}</p>
            <button className="secondary-button compact" type="button" onClick={() => onOpenPath(artifact.path)}>
              打开
            </button>
          </div>
        ))}
      </div>
      <div className="report-paper-list">
        {papers.map((paper) => (
          <div className="project-paper-row" key={paper.id}>
            <div>
              <strong>{paper.title}</strong>
              <span>{paper.status} · {paper.tags?.join("、") || "待生成标签"}</span>
            </div>
            <div className="history-actions">
              {paper.notesPath && (
                <button className="ghost-button" type="button" onClick={() => onOpenPath(paper.notesPath!)}>
                  笔记
                </button>
              )}
              {paper.qaPath && (
                <button className="ghost-button" type="button" onClick={() => onOpenPath(paper.qaPath!)}>
                  QA
                </button>
              )}
              {paper.outputPath && (
                <button className="ghost-button" type="button" onClick={() => onOpenPath(paper.outputPath!)}>
                  Word
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {!reportArtifacts.length && !papers.length && (
        <div className="empty-state">
          <strong>暂无报告入口</strong>
          <span>完成任务后，精读报告、方法流程图、RAG 索引和隐私审计文件会自动汇总。</span>
        </div>
      )}
    </div>
  );
}

function RagPanel({ tasks }: { tasks: TaskView[] }) {
  const completedTasks = useMemo(() => tasks.filter((task) => task.status === "done"), [tasks]);
  const [query, setQuery] = useState("");
  const [scopePath, setScopePath] = useState("");
  const [result, setResult] = useState<RagQueryResult | null>(null);
  const [running, setRunning] = useState(false);

  async function runQuery() {
    if (!query.trim()) return;
    setRunning(true);
    try {
      setResult(await cnpaper.queryRag({ query, scopePath: scopePath || undefined }));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>本地索引 RAG 问答</strong>
        <span>读取每篇论文生成的本地 RAG 索引，通过 IPC 返回命中片段和本地证据。</span>
      </div>
      <div className="rag-runner">
        <textarea value={query} placeholder="输入关于论文内容的问题" onChange={(event) => setQuery(event.target.value)} />
        <div className="rag-controls">
          <select value={scopePath} onChange={(event) => setScopePath(event.target.value)}>
            <option value="">全部本地索引</option>
            {completedTasks.map((task) => (
              <option key={task.id} value={task.inputPath}>
                {fileName(task.inputPath)}
              </option>
            ))}
          </select>
          <button className="primary-button compact" type="button" disabled={!query.trim() || running} onClick={runQuery}>
            {running ? "检索中" : "提问"}
          </button>
        </div>
      </div>
      {result && (
        <div className="rag-result">
          <strong>{result.answer}</strong>
          <span>{result.indexPath || "未找到索引路径"}</span>
          <div className="snippet-list">
            {result.snippets.map((snippet) => (
              <div className="snippet-card" key={snippet.id}>
                <strong>{snippet.title}</strong>
                <span>
                  {snippet.sourcePath ? fileName(snippet.sourcePath) : "本地索引"}
                  {snippet.page ? ` · p.${snippet.page}` : ""}
                  {typeof snippet.score === "number" ? ` · score ${snippet.score}` : ""}
                </span>
                <p>{snippet.text}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ExportPanel({
  tasks,
  onOpenPath,
  onCopyText,
}: {
  tasks: TaskView[];
  onOpenPath(path: string): void;
  onCopyText(text: string): void;
}) {
  const [artifacts, setArtifacts] = useState<ExportArtifact[]>([]);
  useEffect(() => {
    void cnpaper.listExportArtifacts().then(setArtifacts);
  }, [tasks.length]);
  const taskArtifacts = useMemo(() => tasks.flatMap(taskArtifactsFromView), [tasks]);
  const mergedArtifacts = useMemo(() => dedupeArtifacts([...taskArtifacts, ...artifacts]), [artifacts, taskArtifacts]);
  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>精读报告与多格式导出入口</strong>
        <span>集中打开 Word、QA、日志，以及核心管线生成的 Markdown、HTML、Obsidian 和精读报告文件。</span>
      </div>
      <div className="artifact-grid">
        {mergedArtifacts.length === 0 ? (
          <div className="empty-state">
            <strong>暂无可导出文件</strong>
            <span>完成任务或生成导出产物后，这里会出现统一入口。</span>
          </div>
        ) : (
          mergedArtifacts.map((artifact) => (
            <div className="artifact-card" key={artifact.id}>
              <span className="artifact-kind">{artifactKindLabel(artifact.kind)}</span>
              <strong>{artifact.title}</strong>
              <p>{artifact.path}</p>
              <div className="history-actions">
                <button className="secondary-button compact" type="button" onClick={() => onOpenPath(artifact.path)}>
                  打开
                </button>
                <button className="ghost-button" type="button" onClick={() => onCopyText(artifact.path)}>
                  复制路径
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function VersionComparePanel({ tasks, onCopyText }: { tasks: TaskView[]; onCopyText(text: string): void }) {
  const comparableTasks = useMemo(() => tasks.filter((task) => task.outputPath || task.qaPath), [tasks]);
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const left = comparableTasks.find((task) => task.id === leftId) || comparableTasks[0];
  const right = comparableTasks.find((task) => task.id === rightId) || comparableTasks[1] || comparableTasks[0];
  const summary = left && right ? makeVersionCompareSummary(left, right) : "";
  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>版本对比面板</strong>
        <span>选择两次生成结果，对照状态、模板、术语快照、Word 与 QA 路径。</span>
      </div>
      <div className="compare-selectors">
        <select value={left?.id || ""} onChange={(event) => setLeftId(event.target.value)}>
          {comparableTasks.map((task) => (
            <option key={task.id} value={task.id}>{fileName(task.inputPath)} · {task.id}</option>
          ))}
        </select>
        <select value={right?.id || ""} onChange={(event) => setRightId(event.target.value)}>
          {comparableTasks.map((task) => (
            <option key={task.id} value={task.id}>{fileName(task.inputPath)} · {task.id}</option>
          ))}
        </select>
      </div>
      {left && right ? (
        <div className="version-grid">
          <VersionCard title="版本 A" task={left} />
          <VersionCard title="版本 B" task={right} />
          <button className="ghost-button" type="button" onClick={() => onCopyText(summary)}>
            复制对比摘要
          </button>
        </div>
      ) : (
        <div className="empty-state">
          <strong>暂无可对比版本</strong>
          <span>完成至少一个任务后，可以比较多次输出。</span>
        </div>
      )}
    </div>
  );
}

function VersionCard({ title, task }: { title: string; task: TaskView }) {
  return (
    <div className="version-card">
      <strong>{title}</strong>
      <DetailItem label="文件" value={fileName(task.inputPath)} />
      <DetailItem label="状态" value={STATUS_LABELS[task.status] || task.status} />
      <DetailItem label="模板" value={task.appOptions?.templateId || "-"} />
      <DetailItem label="术语数量" value={String(task.appOptions?.glossary?.length || 0)} />
      <DetailItem label="Word" value={task.outputPath || "-"} wide />
      <DetailItem label="QA" value={task.qaPath || "-"} wide />
    </div>
  );
}

function PrivacyAuditPanel() {
  const [audit, setAudit] = useState<PrivacyAuditResult | null>(null);
  const [running, setRunning] = useState(false);
  async function runAudit() {
    setRunning(true);
    try {
      setAudit(await cnpaper.auditPrivacy());
    } finally {
      setRunning(false);
    }
  }
  useEffect(() => {
    void runAudit();
  }, []);
  return (
    <div className="tool-stack">
      <div className="tool-intro inline">
        <div>
          <strong>隐私审计面板</strong>
          <span>检查本机密钥、代理、缓存、输出目录与严格质检状态。</span>
        </div>
        <button className="secondary-button compact" type="button" disabled={running} onClick={runAudit}>
          {running ? "审计中" : "重新审计"}
        </button>
      </div>
      <div className="audit-list">
        {audit?.items.map((item) => (
          <div className={`audit-item ${item.status}`} key={item.id}>
            <strong>{item.label}</strong>
            <span>{item.status.toUpperCase()}</span>
            <p>{item.detail}</p>
          </div>
        ))}
      </div>
      {audit && <div className="notice">缓存目录：{audit.cacheDir}；输出目录：{audit.outputDir}</div>}
    </div>
  );
}

function OcrRerunPanel({ tasks }: { tasks: TaskView[] }) {
  const [taskId, setTaskId] = useState(tasks[0]?.id || "");
  const selectedTask = tasks.find((task) => task.id === taskId) || tasks[0];
  const [page, setPage] = useState(1);
  const [region, setRegion] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<OcrRegionRerunResult | null>(null);
  async function submit() {
    if (!selectedTask || !region.trim()) return;
    setResult(
      await cnpaper.requestOcrRegionRerun({
        taskId: selectedTask.id,
        inputPath: selectedTask.inputPath,
        page,
        region,
        note,
      }),
    );
  }
  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>图表 OCR 局部重跑</strong>
        <span>提交页码与区域描述到本地重跑队列，供后续核心管线消费。</span>
      </div>
      <div className="ocr-form">
        <select value={selectedTask?.id || ""} onChange={(event) => setTaskId(event.target.value)}>
          {tasks.map((task) => (
            <option key={task.id} value={task.id}>{fileName(task.inputPath)}</option>
          ))}
        </select>
        <input type="number" min={1} value={page} onChange={(event) => setPage(Number(event.target.value) || 1)} />
        <input value={region} placeholder="区域，例如 Figure 2B 左下角，或 x,y,w,h" onChange={(event) => setRegion(event.target.value)} />
        <input value={note} placeholder="备注" onChange={(event) => setNote(event.target.value)} />
        <button className="primary-button compact" type="button" disabled={!selectedTask || !region.trim()} onClick={submit}>
          加入重跑队列
        </button>
      </div>
      {result && <div className="notice">已写入 OCR 重跑请求：{result.requestId}，队列文件：{result.queuePath}</div>}
    </div>
  );
}

function ProjectGlossaryPanel({
  settings,
  onChange,
}: {
  settings: DesktopSettings;
  onChange(settings: DesktopSettings): void;
}) {
  const filledTerms = useMemo(() => settings.glossary.filter((term) => term.source || term.target), [settings.glossary]);
  return (
    <div className="tool-stack">
      <div className="tool-intro">
        <strong>项目术语库管理</strong>
        <span>维护项目级英文术语、中文译名与备注，启动任务时会作为配置快照传入。</span>
      </div>
      <div className="quality-grid">
        <QualityMetric label="术语总数" value={settings.glossary.length} />
        <QualityMetric label="已填写" value={filledTerms.length} />
        <QualityMetric label="待补全" value={Math.max(0, settings.glossary.length - filledTerms.length)} />
      </div>
      <GlossaryEditor glossary={settings.glossary} onChange={(glossary) => onChange({ ...settings, glossary })} />
    </div>
  );
}

function makeTaskDetails(
  task: TaskView,
  statusLabel: string,
  phaseLabel: string,
  message: string,
) {
  return [
    ["任务 ID", task.id],
    ["输入文件", task.inputPath],
    ["状态", statusLabel],
    ["阶段", phaseLabel || task.phase || "-"],
    ["消息", message],
    ["Word 模式", WORD_MODES.find((mode) => mode.key === task.appOptions?.wordMode)?.title || "仅中文"],
    ["模板", WORD_TEMPLATES.find((template) => template.id === task.appOptions?.templateId)?.title || "纯译文版"],
    ["术语数量", String(task.appOptions?.glossary?.length || 0)],
    ["输出 Word", task.outputPath || "-"],
    ["质量报告", task.qaPath || "-"],
    ["日志", task.logPath || "-"],
    ["错误", task.error || "-"],
  ]
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

function makeQualityComparePlaceholder(task: TaskView) {
  return [
    `质量对比: ${fileName(task.inputPath)}`,
    `任务 ID: ${task.id}`,
    `状态: ${STATUS_LABELS[task.status] || task.status}`,
    `Word: ${task.outputPath || "-"}`,
    `QA: ${task.qaPath || "-"}`,
    "段落级原文/译文对比待核心管线提供明细后展示。",
  ].join("\n");
}

function makeProjectSummary(dashboard: ProjectDashboard | null) {
  if (!dashboard) {
    return "CN Paper Studio 项目摘要\n暂无项目仪表盘数据。";
  }
  const stats = dashboard.stats;
  const projectName = dashboard.project?.name || "默认工作区";
  return [
    `CN Paper Studio 项目摘要: ${projectName}`,
    `生成时间: ${dashboard.generatedAt}`,
    `论文: ${stats.papers}`,
    `已解析: ${stats.parsed}`,
    `已翻译: ${stats.translated}`,
    `笔记/报告: ${stats.notes}`,
    `失败/阻断: ${stats.failed}`,
    `RAG 索引: ${stats.ragIndexes}`,
    `导出产物: ${stats.artifacts}`,
    `隐私风险分: ${stats.privacyRisks}`,
    "",
    "最近论文:",
    ...(dashboard.recentPapers.length
      ? dashboard.recentPapers.slice(0, 8).map((paper) => `- ${paper.title} (${paper.status})`)
      : ["- 暂无"]),
  ].join("\n");
}

function makeReviewMatrixText(rows: ProjectDashboard["matrixPreview"], plan: ProjectDashboard["reproducibilityPlan"]) {
  const matrix = [
    "| 论文 | 方法 | 数据 | 指标 | 局限 |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map((row) =>
      [
        row.title || "-",
        row.method || "-",
        row.dataset || "-",
        row.metrics || "-",
        row.limitations || "-",
      ]
        .map(escapeMarkdownCell)
        .join(" | "),
    ).map((line) => `| ${line} |`),
  ];
  const planLines = [
    "",
    "## 复现计划",
    ...(plan.length
      ? plan.map((item) => `- ${item.title}: ${item.status}，${item.detail}`)
      : ["- 暂无复现检查项"]),
  ];
  return [...matrix, ...planLines].join("\n");
}

function escapeMarkdownCell(value: string) {
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function taskArtifactsFromView(task: TaskView): ExportArtifact[] {
  return [
    task.outputPath && makeExportArtifact(task.outputPath, "word", "Word", task.inputPath),
    task.qaPath && makeExportArtifact(task.qaPath, "qa", "质量报告", task.inputPath),
    task.logPath && makeExportArtifact(task.logPath, "log", "日志", task.inputPath),
  ].filter(Boolean) as ExportArtifact[];
}

function makeExportArtifact(
  path: string,
  kind: ExportArtifact["kind"],
  label: string,
  sourcePath?: string,
): ExportArtifact {
  return {
    id: `${kind}-${path}`,
    title: `${label} · ${fileName(sourcePath || path)}`,
    kind,
    path,
    sourcePath,
  };
}

function dedupeArtifacts(artifacts: ExportArtifact[]) {
  const seen = new Set<string>();
  return artifacts.filter((artifact) => {
    const key = `${artifact.kind}:${artifact.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function artifactKindLabel(kind: ExportArtifact["kind"]) {
  const labels: Record<ExportArtifact["kind"], string> = {
    report: "精读报告",
    rag: "RAG 索引",
    privacy: "隐私审计",
    markdown: "Markdown",
    html: "HTML",
    obsidian: "Obsidian",
    "version-diff": "版本对比",
    word: "Word",
    qa: "QA",
    log: "日志",
  };
  return labels[kind] || kind;
}

function makeVersionCompareSummary(left: TaskView, right: TaskView) {
  return [
    "版本对比",
    `A: ${fileName(left.inputPath)} (${left.id})`,
    `A 状态: ${STATUS_LABELS[left.status] || left.status}`,
    `A Word: ${left.outputPath || "-"}`,
    `A QA: ${left.qaPath || "-"}`,
    `B: ${fileName(right.inputPath)} (${right.id})`,
    `B 状态: ${STATUS_LABELS[right.status] || right.status}`,
    `B Word: ${right.outputPath || "-"}`,
    `B QA: ${right.qaPath || "-"}`,
  ].join("\n");
}

function makeRetryOptions(task: TaskView, fallback: DesktopTaskOptions | null): DesktopTaskOptions | undefined {
  if (!fallback && !task.appOptions) return undefined;
  return {
    wordMode:
      task.appOptions?.wordMode === "bilingual-table" || task.appOptions?.wordMode === "source-then-zh"
        ? task.appOptions.wordMode
        : fallback?.wordMode || "zh-only",
    templateId: task.appOptions?.templateId || fallback?.templateId || "translation-only",
    glossary: task.appOptions?.glossary || fallback?.glossary || [],
  };
}

function matchesTaskFilter(task: TaskView, filter: TaskFilter) {
  if (filter === "all") return true;
  if (filter === "active") return task.status === "queued" || task.status === "running";
  return task.status === filter;
}

function summarizeTasks(tasks: TaskView[]) {
  return tasks.reduce(
    (summary, task) => {
      summary.total += 1;
      if (task.status === "queued" || task.status === "running") {
        summary.active += 1;
      } else if (task.status === "done") {
        summary.done += 1;
      } else if (task.status === "failed") {
        summary.failed += 1;
      } else if (task.status === "blocked") {
        summary.blocked += 1;
      }
      return summary;
    },
    { total: 0, active: 0, done: 0, failed: 0, blocked: 0 },
  );
}

function getPreflightIssues(settings: DesktopSettings): PreflightIssue[] {
  const issues: PreflightIssue[] = [];
  if (!settings.mineruToken.trim()) {
    issues.push({ field: "mineruToken", message: "请填写 MinerU 密钥。" });
  }
  if (!settings.translatorApiKey.trim()) {
    issues.push({ field: "translatorApiKey", message: "请填写翻译接口密钥。" });
  }
  if (!settings.outputDir.trim()) {
    issues.push({ field: "outputDir", message: "请选择或填写中文 Word 输出目录。" });
  }
  if (!settings.cacheDir.trim()) {
    issues.push({ field: "cacheDir", message: "请选择或填写缓存目录。" });
  }
  if (settings.proxyMode === "manual" && !isValidManualProxyUrl(settings.proxyUrl)) {
    issues.push({
      field: "proxyUrl",
      message: "手动代理地址格式不正确，请使用 http://、https://、socks4:// 或 socks5:// 开头的完整 URL。",
    });
  }
  return issues;
}

function isValidManualProxyUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const url = new URL(trimmed);
    return ["http:", "https:", "socks4:", "socks5:"].includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function fileName(path: string) {
  return path.split(/[\\/]/).pop() || path || "未命名文件";
}

function createPreviewApi(): Window["cnpaper"] {
  const previewSettings: DesktopSettings = {
    mineruToken: "",
    translatorApiKey: "",
    translatorEndpoint: "https://api.openai.com/v1/chat/completions",
    translatorModel: "gpt-4o-mini",
    outputDir: "C:\\Users\\用户名\\Documents\\中文文献",
    cacheDir: "C:\\Users\\用户名\\AppData\\Roaming\\中文文献翻译器\\cache",
    proxyMode: "system",
    proxyUrl: "",
    concurrency: 1,
    strictQA: true,
    keepIntermediate: false,
    wordMode: "zh-only",
    glossary: [],
    templateId: "translation-only",
    compareServices: [],
    activeProjectId: "",
  };
  return {
    getSettings: async () => previewSettings,
    saveSettings: async (settings) => Object.assign(previewSettings, settings),
    pickPdf: async () => [],
    pickDir: async () => "",
    getDroppedFilePath: () => "",
    startTasks: async () => [],
    cancelTask: async () => false,
    openPath: async () => undefined,
    copyText: async () => undefined,
    compareTranslations: async () => [],
    listHistory: async () => [],
    queryRag: async () => ({ answer: "", snippets: [] }),
    listExportArtifacts: async () => [],
    auditPrivacy: async () => ({
      generatedAt: new Date().toISOString(),
      cacheDir: previewSettings.cacheDir,
      outputDir: previewSettings.outputDir,
      items: [],
    }),
    requestOcrRegionRerun: async () => ({ requestId: "preview", queuePath: previewSettings.cacheDir }),
    listProjects: async () => [
      {
        id: "preview-project",
        name: "预览项目",
        description: "CN Paper Studio 本地预览工作区",
        rootDir: previewSettings.outputDir,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        paperCount: 0,
        glossaryCount: previewSettings.glossary.length,
      },
    ],
    createProject: async (request) => ({
      id: `preview-${Date.now()}`,
      name: request.name,
      description: request.description,
      rootDir: request.rootDir || previewSettings.outputDir,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      paperCount: 0,
      glossaryCount: previewSettings.glossary.length,
    }),
    getProjectDashboard: async () => ({
      project: {
        id: "preview-project",
        name: "预览项目",
        description: "CN Paper Studio 本地预览工作区",
        rootDir: previewSettings.outputDir,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        paperCount: 0,
        glossaryCount: previewSettings.glossary.length,
      },
      stats: {
        papers: 0,
        parsed: 0,
        translated: 0,
        notes: 0,
        failed: 0,
        ragIndexes: 0,
        artifacts: 0,
        privacyRisks: 0,
      },
      recentPapers: [],
      matrixPreview: [],
      reproducibilityPlan: [],
      generatedAt: new Date().toISOString(),
    }),
    listProjectRecommendations: async () => [],
    onTaskEvent: () => () => undefined,
  };
}

createRoot(document.getElementById("root")!).render(<App />);
