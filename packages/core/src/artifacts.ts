import { basename, dirname, join } from "node:path";
import { buildSinglePaperKnowledgeIndex, buildReviewMatrix, knowledgeIndexToRagIndex } from "./knowledgeBase.js";
import { readingReportToHtml, readingReportToMarkdown, reviewMatrixToCsv } from "./exports.js";
import { sanitizeForLocalArtifacts } from "./reportEngine.js";
import { ensureDirectory, readJSON, safeFilename, writeTextAtomic } from "./storage.js";
import type {
  PipelineArtifacts,
  PipelineHistoryEntry,
  PrivacyAudit,
  RagIndex,
  ReadingReport,
  ReproductionPlan,
  ReviewMatrix,
} from "./types.js";

type ReportKey =
  | "coreQuestion"
  | "method"
  | "data"
  | "model"
  | "results"
  | "innovations"
  | "limitations"
  | "reproducibility";

export async function writePipelineArtifacts(options: {
  sourceFile: string;
  sourceMarkdown: string;
  translatedMarkdown: string;
  outputPath: string;
  taskDir: string;
  history: PipelineHistoryEntry[];
  translatorName: string;
  mineruBatchId?: string;
}): Promise<PipelineArtifacts> {
  await ensureDirectory(options.taskDir);
  const sourceMarkdown = sanitizeForLocalArtifacts(options.sourceMarkdown);
  const translatedMarkdown = sanitizeForLocalArtifacts(options.translatedMarkdown);
  const knowledgeIndex = buildSinglePaperKnowledgeIndex({
    sourceFile: options.sourceFile,
    markdown: sourceMarkdown,
    translatedMarkdown,
  });
  const report = knowledgeIndex.papers[0]?.report;
  if (!report) {
    throw new Error("Failed to build CN Paper Studio reading report.");
  }
  const ragIndex = knowledgeIndexToRagIndex(knowledgeIndex);
  const reviewMatrix = buildReviewMatrix(knowledgeIndex);
  const reproductionPlan = buildReproductionPlanFromMatrix(reviewMatrix);
  const privacyAudit = buildPrivacyAudit(options);
  const base = safeFilename(basename(options.outputPath).replace(/\.docx$/i, ""));
  const readingReportPath = join(options.taskDir, `${base}.reading-report.json`);
  const readingReportMarkdownPath = join(options.taskDir, `${base}.reading-report.md`);
  const readingReportHtmlPath = join(options.taskDir, `${base}.reading-report.html`);
  const ragIndexPath = join(options.taskDir, `${base}.rag.json`);
  const knowledgeIndexPath = join(options.taskDir, `${base}.knowledge.json`);
  const privacyAuditPath = join(options.taskDir, `${base}.privacy.json`);
  const markdownPath = options.outputPath.replace(/\.docx$/i, ".md");
  const htmlPath = options.outputPath.replace(/\.docx$/i, ".html");
  const obsidianPath = options.outputPath.replace(/\.docx$/i, ".obsidian.md");
  const versionDiffPath = join(options.taskDir, `${base}.version-diff.md`);
  const reviewMatrixCsvPath = join(options.taskDir, `${base}.review-matrix.csv`);
  const reproductionPlanPath = join(options.taskDir, `${base}.reproduction-plan.md`);
  const methodFlowchartPath = join(options.taskDir, `${base}.method-flowchart.mmd`);
  await Promise.all([
    writeTextAtomic(readingReportPath, JSON.stringify(report, null, 2)),
    writeTextAtomic(readingReportMarkdownPath, readingReportToMarkdown(report)),
    writeTextAtomic(readingReportHtmlPath, readingReportToHtml(report)),
    writeTextAtomic(ragIndexPath, JSON.stringify(ragIndex, null, 2)),
    writeTextAtomic(knowledgeIndexPath, JSON.stringify(knowledgeIndex, null, 2)),
    writeTextAtomic(privacyAuditPath, JSON.stringify(privacyAudit, null, 2)),
    writeTextAtomic(markdownPath, translatedMarkdown),
    writeTextAtomic(obsidianPath, toObsidianMarkdown(report, translatedMarkdown)),
    writeTextAtomic(htmlPath, markdownToHtml(translatedMarkdown)),
    writeTextAtomic(versionDiffPath, buildVersionDiff(options.history)),
    writeTextAtomic(reviewMatrixCsvPath, reviewMatrixToCsv(reviewMatrix)),
    writeTextAtomic(reproductionPlanPath, reproductionPlan.markdown),
    writeTextAtomic(methodFlowchartPath, report.methodFlowchartMermaid),
  ]);
  return {
    readingReportPath,
    readingReportMarkdownPath,
    readingReportHtmlPath,
    ragIndexPath,
    knowledgeIndexPath,
    privacyAuditPath,
    markdownPath,
    htmlPath,
    obsidianPath,
    versionDiffPath,
    reviewMatrixCsvPath,
    reproductionPlanPath,
    methodFlowchartPath,
  };
}

export async function answerFromRagIndex(indexPath: string, question: string): Promise<string> {
  const index = await readJSON<RagIndex>(indexPath, {
    sourceFile: "",
    createdAt: "",
    chunks: [],
  });
  const query = keywords(question);
  const scored = index.chunks
    .map((chunk) => ({
      chunk,
      score: chunk.keywords.filter((word) => query.includes(word)).length + overlapScore(chunk.text, query),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .filter((item) => item.score > 0);
  if (!scored.length) {
    return "本地索引中没有找到足够相关的内容。";
  }
  return scored
    .map((item) => `【${item.chunk.heading || item.chunk.id}】${item.chunk.text.slice(0, 500)}`)
    .join("\n\n");
}

function buildPrivacyAudit(options: {
  sourceFile: string;
  translatorName: string;
  mineruBatchId?: string;
}): PrivacyAudit {
  return {
    sourceFile: options.sourceFile,
    createdAt: new Date().toISOString(),
    sentToMinerU: [
      "原始 PDF 文件内容",
      options.mineruBatchId ? `MinerU batch_id: ${options.mineruBatchId}` : "MinerU batch_id: 未返回",
    ],
    sentToTranslator: ["清洗后的 Markdown 正文块", `翻译服务: ${options.translatorName}`],
    localOnly: ["DOCX 写入", "QA 报告", "RAG 索引", "精读报告", "Markdown/HTML/Obsidian 导出", "历史版本记录"],
  };
}

function toObsidianMarkdown(report: ReadingReport, translatedMarkdown: string): string {
  return [
    "---",
    `source: ${report.sourceFile}`,
    `title: ${report.title}`,
    `created: ${report.createdAt}`,
    "type: cn-paper-reading-report",
    "---",
    "",
    readingReportToMarkdown(report),
    "",
    "# 译文正文",
    translatedMarkdown,
  ].join("\n");
}

function markdownToHtml(markdown: string): string {
  const body = markdown
    .split(/\r?\n/)
    .map((line) => {
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = heading[1].length;
        return `<h${level}>${escapeHtml(heading[2])}</h${level}>`;
      }
      if (!line.trim()) {
        return "";
      }
      return `<p>${escapeHtml(line)}</p>`;
    })
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>CN Paper Export</title></head><body>${body}</body></html>`;
}

function buildVersionDiff(history: PipelineHistoryEntry[]): string {
  const recent = history.slice(0, 8);
  return [
    "# 多版本导出对比",
    "",
    "| 时间 | 状态 | 翻译服务 | 模式 | 模板 | 输出 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...recent.map((item) =>
      [
        item.updatedAt,
        item.status,
        item.translator.model || item.translator.kind,
        item.outputMode,
        item.templatePreset,
        item.outputPath || "",
      ]
        .map((value) => String(value).replace(/\|/g, "\\|"))
        .join(" | "),
    ).map((row) => `| ${row} |`),
  ].join("\n");
}

function buildReproductionPlanFromMatrix(matrix: ReviewMatrix): ReproductionPlan {
  const row = matrix.rows[0];
  const title = row?.title || "本地论文";
  const difficulty = Number(row?.reproductionDifficultyScore || 0);
  const missing = [
    row?.reproducibility && row.reproducibility !== "未识别" ? "" : "代码、数据、参数或环境说明仍需人工补全。",
  ].filter(Boolean);
  const steps = [
    {
      id: "step-1",
      phase: "环境准备",
      action: "根据论文方法和模型描述建立运行环境，记录语言版本、依赖包和硬件需求。",
      inputs: ["论文方法部分", "模型部分", "补充材料"],
      outputs: ["environment.yml 或 requirements.txt"],
      risks: missing,
      estimatedDifficulty: Math.max(20, Math.min(90, difficulty)),
    },
    {
      id: "step-2",
      phase: "数据准备",
      action: "按论文数据来源下载或整理数据，复刻纳入排除标准与预处理流程。",
      inputs: [row?.data || "数据说明"],
      outputs: ["可复现实验数据目录", "数据字典"],
      risks: row?.data ? [] : ["未识别到明确数据来源。"],
      estimatedDifficulty: Math.max(25, Math.min(95, difficulty + 8)),
    },
    {
      id: "step-3",
      phase: "模型实现",
      action: "按论文方法实现核心模型，并保留随机种子、训练参数和评估脚本。",
      inputs: [row?.method || "方法说明", row?.model || "模型说明"],
      outputs: ["训练脚本", "评估脚本", "模型配置"],
      risks: row?.model ? [] : ["未识别到明确模型细节。"],
      estimatedDifficulty: Math.max(30, Math.min(98, difficulty + 12)),
    },
    {
      id: "step-4",
      phase: "结果校验",
      action: "复现论文主要指标，并与原文结果、消融或外部验证结果对齐。",
      inputs: [row?.results || "结果说明"],
      outputs: ["复现指标表", "差异分析"],
      risks: row?.results ? [] : ["未识别到明确评价指标或结果。"],
      estimatedDifficulty: Math.max(25, Math.min(95, difficulty + 5)),
    },
  ];
  const markdown = [
    `# ${title} 复现计划书`,
    "",
    `- 总体难度评分：${difficulty}`,
    "",
    "## 前置条件",
    "",
    "- 明确数据访问权限",
    "- 明确代码、参数、依赖和硬件要求",
    "- 建立独立复现实验目录",
    "",
    "## 步骤",
    "",
    ...steps.flatMap((step) => [
      `### ${step.phase}`,
      "",
      `- 行动：${step.action}`,
      `- 输入：${step.inputs.join("；")}`,
      `- 输出：${step.outputs.join("；")}`,
      `- 风险：${step.risks.length ? step.risks.join("；") : "暂无高置信风险"}`,
      "",
    ]),
    "## 缺失信息",
    "",
    ...(missing.length ? missing.map((item) => `- ${item}`) : ["- 暂未发现明显缺失项。"]),
  ].join("\n");
  return {
    title,
    sourcePaperIds: row ? [row.paperId] : [],
    createdAt: new Date().toISOString(),
    overallDifficultyScore: difficulty,
    prerequisites: ["数据访问", "代码/参数", "运行环境", "评价指标"],
    steps,
    validationChecklist: ["主要指标是否接近原文", "随机种子是否固定", "预处理是否一致", "是否记录失败案例"],
    missingInformation: missing,
    markdown,
  };
}

function keywords(text: string): string[] {
  const words =
    text
      .toLowerCase()
      .match(/[\p{Script=Han}]{2,}|[a-z][a-z0-9-]{2,}/gu) || [];
  return [...new Set(words.filter((word) => !STOP_WORDS.has(word)).slice(0, 80))];
}

function overlapScore(text: string, query: string[]): number {
  const lower = text.toLowerCase();
  return query.filter((word) => lower.includes(word)).length;
}

function reportTitle(key: ReportKey): string {
  return {
    coreQuestion: "核心问题",
    method: "方法",
    data: "数据",
    model: "模型",
    results: "结果",
    innovations: "创新点",
    limitations: "局限",
    reproducibility: "可复现性",
  }[key];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "were",
  "was",
  "are",
  "本文",
  "研究",
  "结果",
]);
