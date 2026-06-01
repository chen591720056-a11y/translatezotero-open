export {};

declare global {
  interface Window {
    cnpaper: {
      getSettings(): Promise<DesktopSettings>;
      saveSettings(settings: DesktopSettings): Promise<DesktopSettings>;
      pickPdf(): Promise<string[]>;
      pickDir(): Promise<string>;
      getDroppedFilePath(file: File): string;
      startTasks(paths: string[], options?: DesktopTaskOptions): Promise<unknown>;
      cancelTask(taskId: string): Promise<boolean>;
      openPath(path: string): Promise<void>;
      copyText(text: string): Promise<void>;
      compareTranslations(text: string): Promise<TranslationCompareResult[]>;
      listHistory(): Promise<PipelineHistoryEntry[]>;
      queryRag(request: RagQueryRequest): Promise<RagQueryResult>;
      listExportArtifacts(): Promise<ExportArtifact[]>;
      auditPrivacy(): Promise<PrivacyAuditResult>;
      requestOcrRegionRerun(request: OcrRegionRerunRequest): Promise<OcrRegionRerunResult>;
      listProjects(): Promise<ProjectSummary[]>;
      createProject(request: CreateProjectRequest): Promise<ProjectSummary>;
      getProjectDashboard(projectId?: string): Promise<ProjectDashboard>;
      listProjectRecommendations(projectId?: string): Promise<ProjectRecommendation[]>;
      onTaskEvent(callback: (event: TaskEventEnvelope) => void): () => void;
    };
  }
}

export interface DesktopSettings {
  mineruToken: string;
  translatorApiKey: string;
  translatorEndpoint: string;
  translatorModel: string;
  outputDir: string;
  cacheDir: string;
  proxyMode: "system" | "direct" | "manual";
  proxyUrl: string;
  concurrency: number;
  strictQA: boolean;
  keepIntermediate: boolean;
  wordMode: "zh-only" | "bilingual-table" | "source-then-zh";
  glossary: GlossaryTerm[];
  templateId: string;
  compareServices: CompareServiceSettings[];
  activeProjectId: string;
}

export interface GlossaryTerm {
  source: string;
  target: string;
  note: string;
}

export interface DesktopTaskOptions {
  wordMode: DesktopSettings["wordMode"];
  glossary: GlossaryTerm[];
  templateId: string;
}

export interface CompareServiceSettings {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  apiKey: string;
}

export interface TranslationCompareResult {
  id: string;
  name: string;
  ok: boolean;
  output?: string;
  error?: string;
  elapsedMs: number;
}

export interface RagQueryRequest {
  query: string;
  scopePath?: string;
}

export interface RagSnippet {
  id: string;
  title: string;
  sourcePath?: string;
  page?: number;
  score?: number;
  text: string;
}

export interface RagQueryResult {
  indexPath?: string;
  answer: string;
  snippets: RagSnippet[];
  updatedAt?: string;
}

export interface ExportArtifact {
  id: string;
  title: string;
  kind:
    | "report"
    | "rag"
    | "privacy"
    | "markdown"
    | "html"
    | "obsidian"
    | "version-diff"
    | "word"
    | "qa"
    | "log";
  path: string;
  sourcePath?: string;
  updatedAt?: string;
}

export interface PrivacyAuditItem {
  id: string;
  label: string;
  status: "ok" | "warn" | "risk";
  detail: string;
}

export interface PrivacyAuditResult {
  generatedAt: string;
  cacheDir: string;
  outputDir: string;
  items: PrivacyAuditItem[];
  projectId?: string;
  projectName?: string;
  riskScore?: number;
}

export interface OcrRegionRerunRequest {
  taskId?: string;
  inputPath: string;
  page: number;
  region: string;
  note?: string;
}

export interface OcrRegionRerunResult {
  requestId: string;
  queuePath: string;
}

export interface PipelineHistoryEntry {
  id: string;
  inputPath: string;
  outputPath?: string;
  qaPath: string;
  logPath: string;
  cacheKey: string;
  status: string;
  mineruBatchId?: string;
  outputMode: DesktopSettings["wordMode"];
  templatePreset: string;
  cacheHit: boolean;
  qaSummary?: {
    critical: number;
    warnings: number;
    notes: number;
    fidelity?: any;
  };
  updatedAt: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description?: string;
  rootDir: string;
  createdAt: string;
  updatedAt: string;
  paperCount: number;
  glossaryCount: number;
}

export interface CreateProjectRequest {
  name: string;
  description?: string;
  rootDir?: string;
}

export interface ProjectDashboard {
  project: ProjectSummary | null;
  stats: {
    papers: number;
    parsed: number;
    translated: number;
    notes: number;
    failed: number;
    ragIndexes: number;
    artifacts: number;
    privacyRisks: number;
  };
  recentPapers: ProjectPaper[];
  matrixPreview: ReviewMatrixRow[];
  reproducibilityPlan: ReproducibilityPlanSection[];
  generatedAt: string;
}

export interface ProjectPaper {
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

export interface ReviewMatrixRow {
  id: string;
  title: string;
  method: string;
  dataset: string;
  metrics: string;
  limitations: string;
  sourcePath?: string;
}

export interface ReproducibilityPlanSection {
  id: string;
  title: string;
  status: "ready" | "partial" | "missing";
  detail: string;
}

export interface ProjectRecommendation {
  id: string;
  title: string;
  sourcePath: string;
  reason: string;
  score: number;
  overlaps: string[];
}

export interface TaskEventEnvelope {
  type: string;
  payload: any;
}
