import type {
  CrossPaperComparison,
  ExportTextBundle,
  KnowledgeAnswer,
  KnowledgeBaseIndex,
  ReadingReport,
  ReproductionPlan,
  ReviewMatrix,
  TabularSheet,
} from "./types.js";

export function readingReportToMarkdown(report: ReadingReport): string {
  return [
    `# ${report.title}`,
    "",
    "## 中文精读报告 2.0",
    "",
    "### 总结",
    "",
    `- 1 句总结：${report.summary.oneSentence}`,
    "- 3 句总结：",
    ...report.summary.threeSentences.map((line) => `  - ${line}`),
    "- 详细总结：",
    ...report.summary.detailed.map((line) => `  - ${line}`),
    "",
    ...topicMarkdown("研究问题", report.researchQuestion),
    ...topicMarkdown("数据", report.data),
    ...topicMarkdown("方法", report.methods),
    ...topicMarkdown("模型", report.models),
    ...topicMarkdown("结果", report.results),
    ...topicMarkdown("创新点", report.innovations),
    ...topicMarkdown("局限", report.limitations),
    ...topicMarkdown("复现可行性", report.reproducibility),
    "## 方法流程图",
    "",
    "```mermaid",
    report.methodFlowchartMermaid,
    "```",
    "",
    "## 创新点评分",
    "",
    `- 总分：${report.innovationScore.score}（${report.innovationScore.level}）`,
    ...Object.entries(report.innovationScore.dimensions).map(
      ([key, value]) => `- ${innovationDimensionLabel(key)}：${value.score}。${value.rationale}`,
    ),
    "",
    "## 论文水分检测",
    "",
    `- 水分风险：${report.wateriness.score}（${report.wateriness.level}）`,
    ...report.wateriness.warnings.map((warning) => `- ${warning}`),
    "",
    "## 复现难度",
    "",
    `- 可行性评分：${report.reproduction.feasibilityScore}`,
    `- 复现难度评分：${report.reproduction.difficultyScore}（${report.reproduction.difficultyLevel}）`,
    ...report.reproduction.availableAssets.map((asset) => `- 已识别：${asset}`),
    ...report.reproduction.missingAssets.map((asset) => `- 缺失：${asset}`),
    ...report.reproduction.blockers.map((blocker) => `- 阻碍：${blocker}`),
    "",
    "## 借鉴写法",
    "",
    ...(report.writingPatterns.length
      ? report.writingPatterns.flatMap((pattern) => [
          `### ${writingCategoryLabel(pattern.category)}`,
          "",
          `- 写法：${pattern.pattern}`,
          `- 例句：${pattern.example}`,
          `- 可复用模板：${pattern.reusableTemplate}`,
          ...(pattern.caution ? [`- 注意：${pattern.caution}`] : []),
          "",
        ])
      : ["- 暂未提取到高置信写法。", ""]),
  ].join("\n");
}

export function readingReportToHtml(report: ReadingReport): string {
  return markdownToHtml(readingReportToMarkdown(report), report.title);
}

export function reviewMatrixToCsv(matrix: ReviewMatrix): string {
  return tableToCsv(
    matrix.columns.map(String),
    matrix.rows.map((row) => ({ ...row })),
  );
}

export function knowledgeIndexToSheets(index: KnowledgeBaseIndex): TabularSheet[] {
  return [
    {
      name: "papers",
      columns: ["id", "title", "sourceFile", "abstract", "keywords", "innovationScore", "waterinessScore", "difficultyScore"],
      rows: index.papers.map((paper) => ({
        id: paper.id,
        title: paper.title,
        sourceFile: paper.sourceFile,
        abstract: paper.abstract,
        keywords: paper.keywords.join("; "),
        innovationScore: paper.report?.innovationScore.score || 0,
        waterinessScore: paper.report?.wateriness.score || 0,
        difficultyScore: paper.report?.reproduction.difficultyScore || 0,
      })),
    },
    {
      name: "chunks",
      columns: ["id", "paperId", "title", "section", "text", "keywords", "sourceFile", "lineStart", "lineEnd"],
      rows: index.chunks.map((chunk) => ({
        id: chunk.id,
        paperId: chunk.paperId,
        title: chunk.title,
        section: chunk.section,
        text: chunk.text,
        keywords: chunk.keywords.join("; "),
        sourceFile: chunk.sourceFile,
        lineStart: chunk.location.lineStart || "",
        lineEnd: chunk.location.lineEnd || "",
      })),
    },
  ];
}

export function reviewMatrixToSheets(matrix: ReviewMatrix): TabularSheet[] {
  return [
    {
      name: "review_matrix",
      columns: matrix.columns.map(String),
      rows: matrix.rows.map((row) => ({ ...row })),
    },
  ];
}

export function answerToMarkdown(answer: KnowledgeAnswer): string {
  return [
    `# 引用定位回答`,
    "",
    `**问题**：${answer.question}`,
    "",
    answer.answer,
    "",
    "## 引用",
    "",
    ...(answer.citations.length
      ? answer.citations.map((citation, index) => {
          const location = citation.location;
          const line = location.lineStart ? `:${location.lineStart}` : "";
          return `- [${index + 1}] ${location.paperTitle || location.sourceFile} / ${location.section}${line}`;
        })
      : ["- 无"]),
  ].join("\n");
}

export function comparisonToExportBundle(comparison: CrossPaperComparison): ExportTextBundle {
  const rows = comparison.cells.map((cell) => ({
    paperId: cell.paperId,
    paperTitle: cell.paperTitle,
    dimension: cell.dimension,
    value: cell.value,
    citations: cell.citations.map((citation) => citation.location.section).join("; "),
  }));
  return {
    markdown: comparison.markdown,
    html: markdownToHtml(comparison.markdown, "跨论文对比"),
    csv: tableToCsv(["paperId", "paperTitle", "dimension", "value", "citations"], rows),
    sheets: [
      {
        name: "cross_paper_comparison",
        columns: ["paperId", "paperTitle", "dimension", "value", "citations"],
        rows,
      },
    ],
  };
}

export function reproductionPlanToMarkdown(plan: ReproductionPlan): string {
  return plan.markdown;
}

export function exportReportBundle(report: ReadingReport): ExportTextBundle {
  const markdown = readingReportToMarkdown(report);
  return {
    markdown,
    html: markdownToHtml(markdown, report.title),
    sheets: [
      {
        name: "report_sections",
        columns: ["section", "summary", "points"],
        rows: [
          { section: "researchQuestion", summary: report.researchQuestion.summary, points: report.researchQuestion.points.join("; ") },
          { section: "data", summary: report.data.summary, points: report.data.points.join("; ") },
          { section: "methods", summary: report.methods.summary, points: report.methods.points.join("; ") },
          { section: "models", summary: report.models.summary, points: report.models.points.join("; ") },
          { section: "results", summary: report.results.summary, points: report.results.points.join("; ") },
          { section: "innovations", summary: report.innovations.summary, points: report.innovations.points.join("; ") },
          { section: "limitations", summary: report.limitations.summary, points: report.limitations.points.join("; ") },
          { section: "reproducibility", summary: report.reproducibility.summary, points: report.reproducibility.points.join("; ") },
        ],
      },
      {
        name: "scores",
        columns: ["metric", "score", "level"],
        rows: [
          { metric: "innovation", score: report.innovationScore.score, level: report.innovationScore.level },
          { metric: "wateriness", score: report.wateriness.score, level: report.wateriness.level },
          { metric: "reproductionFeasibility", score: report.reproduction.feasibilityScore, level: "" },
          { metric: "reproductionDifficulty", score: report.reproduction.difficultyScore, level: report.reproduction.difficultyLevel },
        ],
      },
    ],
  };
}

export function tableToCsv<T extends Record<string, unknown>>(columns: string[], rows: T[]): string {
  return [
    columns.map(csvCell).join(","),
    ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(",")),
  ].join("\n");
}

export function sheetsToJsonWorkbook(sheets: TabularSheet[]): string {
  return JSON.stringify(
    {
      format: "xlsx-friendly-json",
      sheets,
    },
    null,
    2,
  );
}

function topicMarkdown(title: string, topic: ReadingReport["researchQuestion"]): string[] {
  return [
    `## ${title}`,
    "",
    `- 概要：${topic.summary}`,
    ...topic.points.slice(1).map((point) => `- ${point}`),
    ...topic.evidence.slice(0, 3).map((evidence, index) => {
      const line = evidence.location.lineStart ? `:${evidence.location.lineStart}` : "";
      return `- 证据 [${index + 1}]：${evidence.text}（${evidence.location.section}${line}）`;
    }),
    "",
  ];
}

function markdownToHtml(markdown: string, title: string): string {
  const body = markdown
    .split(/\r?\n/)
    .map((line) => {
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = heading[1].length;
        return `<h${level}>${escapeHtml(heading[2])}</h${level}>`;
      }
      const bullet = line.match(/^\s*-\s+(.+)$/);
      if (bullet) {
        return `<p class="bullet">• ${inlineMarkdown(escapeHtml(bullet[1]))}</p>`;
      }
      if (!line.trim()) {
        return "";
      }
      if (/^```/.test(line)) {
        return "";
      }
      return `<p>${inlineMarkdown(escapeHtml(line))}</p>`;
    })
    .join("\n");
  return [
    "<!doctype html>",
    "<html>",
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    "<style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.65;max-width:960px;margin:32px auto;padding:0 20px;color:#222}h1,h2,h3{line-height:1.25}.bullet{margin-left:1em}code,pre{background:#f6f8fa;padding:2px 4px;border-radius:4px}</style>",
    "</head>",
    `<body>${body}</body>`,
    "</html>",
  ].join("");
}

function inlineMarkdown(value: string): string {
  return value.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function innovationDimensionLabel(key: string): string {
  return {
    novelty: "新颖性",
    methodologicalRigor: "方法严谨性",
    empiricalSupport: "实证支持",
    practicalValue: "应用价值",
  }[key] || key;
}

function writingCategoryLabel(category: string): string {
  return {
    "research-gap": "研究空白写法",
    objective: "目标写法",
    method: "方法写法",
    result: "结果写法",
    contribution: "贡献写法",
    limitation: "局限写法",
  }[category] || category;
}
