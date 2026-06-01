export type PipelinePhase =
  | "queued"
  | "hashing"
  | "cache"
  | "submitting"
  | "uploading"
  | "waiting"
  | "running"
  | "converting"
  | "downloading"
  | "extracting"
  | "translating"
  | "qa"
  | "docx"
  | "done"
  | "failed";

export interface PipelineProgress {
  phase: PipelinePhase;
  message: string;
  current?: number;
  total?: number;
}

export interface Logger {
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

export interface ProxyOptions {
  mode: "system" | "direct" | "manual";
  url?: string;
}

export interface MinerUOptions {
  token: string;
  proxy?: ProxyOptions;
  force?: boolean;
}

export type TranslatorKind = "openai-compatible" | "passthrough";

export interface TranslatorConfig {
  kind: TranslatorKind;
  apiKey?: string;
  endpoint?: string;
  model?: string;
  systemPrompt?: string;
  temperature?: number;
  proxy?: ProxyOptions;
}

export interface TranslationCompareService {
  id: string;
  name: string;
  translator: TranslatorConfig;
}

export interface TranslationCompareResult {
  id: string;
  name: string;
  ok: boolean;
  output?: string;
  error?: string;
  elapsedMs: number;
}

export interface TranslateTextOptions {
  retry?: boolean;
  glossary?: GlossaryEntry[];
}

export type TranslateText = (text: string, options?: TranslateTextOptions) => Promise<string>;

export type WordOutputMode = "zh-only" | "bilingual-table" | "source-then-zh";

export type WordTemplatePreset =
  | "intensive-reading"
  | "coursework"
  | "review-material"
  | "translation-only";

export interface GlossaryEntry {
  source: string;
  target: string;
}

export interface PipelineHistoryEntry {
  id: string;
  inputPath: string;
  outputPath?: string;
  qaPath: string;
  logPath: string;
  cacheKey: string;
  status: PipelineResult["status"] | "failed";
  sourceHash: string;
  mineruBatchId?: string;
  translator: {
    kind: TranslatorKind;
    endpoint?: string;
    model?: string;
  };
  outputMode: WordOutputMode;
  templatePreset: WordTemplatePreset;
  glossaryHash: string;
  cacheHit: boolean;
  checkpoint: {
    zipPath?: string;
    markdownPath?: string;
    translatedMarkdownPath?: string;
  };
  qaSummary?: {
    critical: number;
    warnings: number;
    notes: number;
    fidelity?: unknown;
  };
  artifacts?: PipelineArtifacts;
  privacyAuditPath?: string;
  readingReportPath?: string;
  ragIndexPath?: string;
  createdAt: string;
  updatedAt: string;
}

export type ReportSectionKey =
  | "coreQuestion"
  | "method"
  | "data"
  | "model"
  | "results"
  | "innovations"
  | "limitations"
  | "reproducibility";

export interface CitationLocation {
  sourceFile: string;
  paperId?: string;
  paperTitle?: string;
  section: string;
  lineStart?: number;
  lineEnd?: number;
  chunkId?: string;
}

export interface EvidenceSnippet {
  id: string;
  text: string;
  location: CitationLocation;
  score?: number;
}

export interface ReadingSummaryVariants {
  oneSentence: string;
  threeSentences: string[];
  detailed: string[];
}

export interface ReportTopic {
  summary: string;
  points: string[];
  evidence: EvidenceSnippet[];
}

export type ScoreLevel = "low" | "medium" | "high";

export interface ScoreDimension {
  score: number;
  rationale: string;
  signals: string[];
}

export interface InnovationScore {
  score: number;
  level: ScoreLevel | "breakthrough";
  dimensions: {
    novelty: ScoreDimension;
    methodologicalRigor: ScoreDimension;
    empiricalSupport: ScoreDimension;
    practicalValue: ScoreDimension;
  };
  signals: string[];
}

export interface PaperWaterinessAssessment {
  score: number;
  level: ScoreLevel;
  signals: string[];
  warnings: string[];
}

export interface ReproductionAssessment {
  feasibilityScore: number;
  difficultyScore: number;
  difficultyLevel: "easy" | "moderate" | "hard" | "very-hard";
  availableAssets: string[];
  missingAssets: string[];
  blockers: string[];
}

export interface BorrowableWritingPattern {
  id: string;
  category:
    | "research-gap"
    | "objective"
    | "method"
    | "result"
    | "contribution"
    | "limitation";
  pattern: string;
  example: string;
  reusableTemplate: string;
  caution?: string;
}

export interface ReadingReport {
  version: "cn-paper-studio-report-v2";
  sourceFile: string;
  title: string;
  createdAt: string;
  summary: ReadingSummaryVariants;
  researchQuestion: ReportTopic;
  data: ReportTopic;
  methods: ReportTopic;
  models: ReportTopic;
  results: ReportTopic;
  innovations: ReportTopic;
  limitations: ReportTopic;
  reproducibility: ReportTopic;
  reproduction: ReproductionAssessment;
  methodFlowchartMermaid: string;
  innovationScore: InnovationScore;
  wateriness: PaperWaterinessAssessment;
  writingPatterns: BorrowableWritingPattern[];
  sections: Record<ReportSectionKey, string[]>;
}

export interface RagChunk {
  id: string;
  heading: string;
  text: string;
  keywords: string[];
  paperId?: string;
  sourceFile?: string;
  title?: string;
  location?: CitationLocation;
}

export interface RagIndex {
  schemaVersion?: string;
  sourceFile: string;
  createdAt: string;
  paperId?: string;
  title?: string;
  projectId?: string;
  papers?: KnowledgePaperRecord[];
  chunks: RagChunk[];
}

export interface ProjectWorkspacePaths {
  rootDir: string;
  papersDir: string;
  reportsDir: string;
  indexesDir: string;
  exportsDir: string;
  cacheDir: string;
  terminologyPath: string;
  projectConfigPath: string;
  projectIndexPath: string;
}

export interface ProjectCacheModel {
  rootDir: string;
  projectCacheDir: string;
  pipelineCacheDir: string;
  paperCacheDir: string;
  reportCacheDir: string;
  indexCacheDir: string;
  tempDir: string;
}

export interface ProjectWorkspace {
  schemaVersion: "cn-paper-studio-workspace-v2";
  id: string;
  name: string;
  rootDir: string;
  createdAt: string;
  updatedAt: string;
  paths: ProjectWorkspacePaths;
  cache: ProjectCacheModel;
}

export interface ProjectTerminologyEntry extends GlossaryEntry {
  id: string;
  aliases?: string[];
  domain?: string;
  note?: string;
  sourcePaperId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDashboard {
  workspace: ProjectWorkspace;
  counts: {
    papers: number;
    chunks: number;
    reports: number;
    terminologyEntries: number;
  };
  recentPapers: Array<{
    id: string;
    title: string;
    sourceFile: string;
    updatedAt: string;
  }>;
  reproducibility: {
    averageFeasibilityScore: number;
    averageDifficultyScore: number;
    hardPapers: number;
  };
  quality: {
    averageInnovationScore: number;
    averageWaterinessScore: number;
    highWaterinessPapers: number;
  };
  topTerms: string[];
  paths: ProjectWorkspacePaths;
}

export interface KnowledgePaperInput {
  id?: string;
  sourceFile: string;
  markdown: string;
  translatedMarkdown?: string;
  title?: string;
  projectId?: string;
  report?: ReadingReport;
  tags?: string[];
}

export interface KnowledgePaperRecord {
  id: string;
  sourceFile: string;
  title: string;
  abstract: string;
  keywords: string[];
  tags: string[];
  report?: ReadingReport;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeChunk {
  id: string;
  paperId: string;
  sourceFile: string;
  title: string;
  section: string;
  text: string;
  keywords: string[];
  location: CitationLocation;
  citationLabel: string;
}

export interface KnowledgeBaseIndex {
  schemaVersion: "cn-paper-studio-kb-v2";
  projectId?: string;
  sourceFile?: string;
  createdAt: string;
  updatedAt: string;
  papers: KnowledgePaperRecord[];
  chunks: KnowledgeChunk[];
  glossary?: ProjectTerminologyEntry[];
}

export interface KnowledgeSearchResult {
  chunk: KnowledgeChunk;
  score: number;
  highlights: string[];
}

export interface KnowledgeAnswer {
  question: string;
  answer: string;
  citations: EvidenceSnippet[];
  results: KnowledgeSearchResult[];
}

export interface CrossPaperComparisonCell {
  paperId: string;
  paperTitle: string;
  dimension: ReportSectionKey;
  value: string;
  citations: EvidenceSnippet[];
}

export interface CrossPaperComparison {
  dimensions: ReportSectionKey[];
  papers: Array<{ id: string; title: string; sourceFile: string }>;
  cells: CrossPaperComparisonCell[];
  markdown: string;
}

export interface SimilarPaperRecommendation {
  paperId: string;
  title: string;
  sourceFile: string;
  score: number;
  sharedKeywords: string[];
  rationale: string;
}

export interface ReviewMatrixRow {
  paperId: string;
  title: string;
  sourceFile: string;
  researchQuestion: string;
  data: string;
  method: string;
  model: string;
  results: string;
  innovations: string;
  limitations: string;
  reproducibility: string;
  innovationScore: number;
  waterinessScore: number;
  reproductionDifficultyScore: number;
}

export interface ReviewMatrix {
  rows: ReviewMatrixRow[];
  columns: Array<keyof ReviewMatrixRow>;
}

export interface ReproductionPlanStep {
  id: string;
  phase: string;
  action: string;
  inputs: string[];
  outputs: string[];
  risks: string[];
  estimatedDifficulty: number;
}

export interface ReproductionPlan {
  title: string;
  sourcePaperIds: string[];
  createdAt: string;
  overallDifficultyScore: number;
  prerequisites: string[];
  steps: ReproductionPlanStep[];
  validationChecklist: string[];
  missingInformation: string[];
  markdown: string;
}

export interface TabularSheet {
  name: string;
  columns: string[];
  rows: Array<Record<string, string | number | boolean>>;
}

export interface ExportTextBundle {
  markdown: string;
  html: string;
  csv?: string;
  sheets?: TabularSheet[];
}

export interface PrivacyAudit {
  sourceFile: string;
  createdAt: string;
  sentToMinerU: string[];
  sentToTranslator: string[];
  localOnly: string[];
}

export interface PipelineArtifacts {
  readingReportPath?: string;
  readingReportMarkdownPath?: string;
  readingReportHtmlPath?: string;
  ragIndexPath?: string;
  knowledgeIndexPath?: string;
  privacyAuditPath?: string;
  markdownPath?: string;
  htmlPath?: string;
  obsidianPath?: string;
  versionDiffPath?: string;
  reviewMatrixCsvPath?: string;
  reproductionPlanPath?: string;
  methodFlowchartPath?: string;
}

export interface PipelineOptions {
  inputPath: string;
  outputDir: string;
  cacheDir: string;
  mineru: MinerUOptions;
  translator: TranslatorConfig;
  force?: boolean;
  keepIntermediate?: boolean;
  strictQA?: boolean;
  outputMode?: WordOutputMode;
  templatePreset?: WordTemplatePreset;
  glossary?: GlossaryEntry[];
  glossaryPath?: string;
  resume?: boolean;
  enableStructureHeadings?: boolean;
  onProgress?: (progress: PipelineProgress) => void;
  logger?: Logger;
}

export interface PipelineResult {
  status: "done" | "blocked" | "cached";
  outputPath?: string;
  qaPath: string;
  logPath: string;
  markdownPath?: string;
  translatedMarkdownPath?: string;
  cacheKey: string;
  historyPath?: string;
  mineruBatchId?: string;
  artifacts?: PipelineArtifacts;
}
