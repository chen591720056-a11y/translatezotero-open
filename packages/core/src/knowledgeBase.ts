import { basename } from "node:path";
import { buildReadingReportV2, extractKeywords, sanitizeForLocalArtifacts } from "./reportEngine.js";
import type {
  CrossPaperComparison,
  CrossPaperComparisonCell,
  EvidenceSnippet,
  KnowledgeAnswer,
  KnowledgeBaseIndex,
  KnowledgeChunk,
  KnowledgePaperInput,
  KnowledgePaperRecord,
  KnowledgeSearchResult,
  RagChunk,
  RagIndex,
  ReadingReport,
  ReportSectionKey,
  ReviewMatrix,
  ReviewMatrixRow,
  SimilarPaperRecommendation,
} from "./types.js";

const KB_SCHEMA = "cn-paper-studio-kb-v2";
const RAG_SCHEMA = "cn-paper-studio-rag-v2";

const DEFAULT_COMPARE_DIMENSIONS: ReportSectionKey[] = [
  "coreQuestion",
  "data",
  "method",
  "model",
  "results",
  "innovations",
  "limitations",
  "reproducibility",
];

const QUERY_STOP_WORDS = new Set([
  "what",
  "which",
  "where",
  "when",
  "how",
  "why",
  "does",
  "this",
  "that",
  "paper",
  "论文",
  "本文",
  "什么",
  "如何",
  "哪些",
  "是否",
  "研究",
]);

export function buildSinglePaperKnowledgeIndex(input: KnowledgePaperInput): KnowledgeBaseIndex {
  const report =
    input.report ||
    buildReadingReportV2({
      sourceFile: input.sourceFile,
      markdown: input.markdown,
      translatedMarkdown: input.translatedMarkdown,
      title: input.title,
    });
  const paper = makePaperRecord(input, report);
  const chunks = chunkPaper(input, paper, report);
  const now = new Date().toISOString();
  return {
    schemaVersion: KB_SCHEMA,
    projectId: input.projectId,
    sourceFile: input.sourceFile,
    createdAt: now,
    updatedAt: now,
    papers: [paper],
    chunks,
  };
}

export function mergeKnowledgeIndexes(
  indexes: KnowledgeBaseIndex[],
  options: { projectId?: string } = {},
): KnowledgeBaseIndex {
  const papersById = new Map<string, KnowledgePaperRecord>();
  const chunksById = new Map<string, KnowledgeChunk>();
  for (const index of indexes) {
    for (const paper of index.papers || []) {
      papersById.set(paper.id, paper);
    }
    for (const chunk of index.chunks || []) {
      chunksById.set(chunk.id, chunk);
    }
  }
  const now = new Date().toISOString();
  return {
    schemaVersion: KB_SCHEMA,
    projectId: options.projectId || indexes.find((index) => index.projectId)?.projectId,
    createdAt: indexes.map((index) => index.createdAt).sort()[0] || now,
    updatedAt: now,
    papers: [...papersById.values()].sort((a, b) => a.title.localeCompare(b.title)),
    chunks: [...chunksById.values()].sort((a, b) => a.id.localeCompare(b.id)),
    glossary: indexes.flatMap((index) => index.glossary || []),
  };
}

export function knowledgeIndexToRagIndex(index: KnowledgeBaseIndex): RagIndex {
  return {
    schemaVersion: RAG_SCHEMA,
    sourceFile: index.sourceFile || "",
    projectId: index.projectId,
    createdAt: index.createdAt,
    papers: index.papers,
    chunks: index.chunks.map<RagChunk>((chunk) => ({
      id: chunk.id,
      heading: chunk.section,
      text: chunk.text,
      keywords: chunk.keywords,
      paperId: chunk.paperId,
      sourceFile: chunk.sourceFile,
      title: chunk.title,
      location: chunk.location,
    })),
  };
}

export function ragIndexToKnowledgeIndex(index: RagIndex): KnowledgeBaseIndex {
  const papers = index.papers?.length
    ? index.papers
    : [
        {
          id: index.paperId || stableId(index.sourceFile || "paper"),
          sourceFile: index.sourceFile || "",
          title: index.title || basename(index.sourceFile || "Paper"),
          abstract: "",
          keywords: [],
          tags: [],
          createdAt: index.createdAt || new Date().toISOString(),
          updatedAt: index.createdAt || new Date().toISOString(),
        },
      ];
  const defaultPaper = papers[0];
  return {
    schemaVersion: KB_SCHEMA,
    projectId: index.projectId,
    sourceFile: index.sourceFile,
    createdAt: index.createdAt || new Date().toISOString(),
    updatedAt: index.createdAt || new Date().toISOString(),
    papers,
    chunks: (index.chunks || []).map<KnowledgeChunk>((chunk) => ({
      id: chunk.id,
      paperId: chunk.paperId || defaultPaper.id,
      sourceFile: chunk.sourceFile || index.sourceFile || defaultPaper.sourceFile,
      title: chunk.title || index.title || defaultPaper.title,
      section: chunk.heading || "正文",
      text: sanitizeForLocalArtifacts(chunk.text),
      keywords: chunk.keywords || extractKeywords(chunk.text),
      location: chunk.location || {
        sourceFile: chunk.sourceFile || index.sourceFile || defaultPaper.sourceFile,
        paperId: chunk.paperId || defaultPaper.id,
        paperTitle: chunk.title || defaultPaper.title,
        section: chunk.heading || "正文",
        chunkId: chunk.id,
      },
      citationLabel: buildCitationLabel(chunk.title || defaultPaper.title, chunk.heading || "正文", chunk.id),
    })),
  };
}

export function searchKnowledgeIndex(
  index: KnowledgeBaseIndex | RagIndex,
  query: string,
  options: { limit?: number; paperId?: string } = {},
): KnowledgeSearchResult[] {
  const kb = isRagIndex(index) ? ragIndexToKnowledgeIndex(index) : index;
  const queryTerms = queryKeywords(query);
  const limit = options.limit || 8;
  return kb.chunks
    .filter((chunk) => !options.paperId || chunk.paperId === options.paperId)
    .map((chunk) => ({
      chunk,
      score: scoreChunk(chunk, queryTerms, query),
      highlights: highlightTerms(chunk.text, queryTerms),
    }))
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id))
    .slice(0, limit);
}

export function answerWithCitations(
  index: KnowledgeBaseIndex | RagIndex,
  question: string,
  options: { limit?: number; paperId?: string } = {},
): KnowledgeAnswer {
  const results = searchKnowledgeIndex(index, question, options);
  if (!results.length) {
    return {
      question,
      answer: "本地知识库中没有找到足够相关的证据。可尝试换用论文标题、方法名、数据集名或具体指标检索。",
      citations: [],
      results: [],
    };
  }
  const citations = results.slice(0, options.limit || 5).map<EvidenceSnippet>((result, idx) => ({
    id: `C${idx + 1}`,
    text: result.chunk.text.slice(0, 520),
    location: result.chunk.location,
    score: result.score,
  }));
  const answer = [
    synthesizeAnswer(question, citations),
    "",
    ...citations.map((citation, index) => `[${index + 1}] ${citation.text}（${formatCitation(citation)}）`),
  ].join("\n");
  return { question, answer, citations, results };
}

export function comparePapers(
  index: KnowledgeBaseIndex | RagIndex,
  options: { paperIds?: string[]; dimensions?: ReportSectionKey[] } = {},
): CrossPaperComparison {
  const kb = isRagIndex(index) ? ragIndexToKnowledgeIndex(index) : index;
  const dimensions = options.dimensions || DEFAULT_COMPARE_DIMENSIONS;
  const selectedPapers = kb.papers.filter((paper) => !options.paperIds?.length || options.paperIds.includes(paper.id));
  const cells: CrossPaperComparisonCell[] = [];
  for (const paper of selectedPapers) {
    for (const dimension of dimensions) {
      const value = reportDimensionValue(paper.report, dimension) || bestChunkValue(kb, paper.id, dimension);
      const citations = searchKnowledgeIndex(kb, value || dimension, { paperId: paper.id, limit: 2 }).map<EvidenceSnippet>(
        (result, idx) => ({
          id: `${paper.id}-${dimension}-${idx + 1}`,
          text: result.chunk.text.slice(0, 420),
          location: result.chunk.location,
          score: result.score,
        }),
      );
      cells.push({
        paperId: paper.id,
        paperTitle: paper.title,
        dimension,
        value: value || "未识别",
        citations,
      });
    }
  }
  return {
    dimensions,
    papers: selectedPapers.map((paper) => ({
      id: paper.id,
      title: paper.title,
      sourceFile: paper.sourceFile,
    })),
    cells,
    markdown: comparisonToMarkdown(selectedPapers, dimensions, cells),
  };
}

export function recommendSimilarPapers(
  index: KnowledgeBaseIndex | RagIndex,
  targetPaperId: string,
  options: { limit?: number } = {},
): SimilarPaperRecommendation[] {
  const kb = isRagIndex(index) ? ragIndexToKnowledgeIndex(index) : index;
  const target = kb.papers.find((paper) => paper.id === targetPaperId);
  if (!target) {
    return [];
  }
  const targetKeywords = new Set([
    ...target.keywords,
    ...kb.chunks.filter((chunk) => chunk.paperId === target.id).flatMap((chunk) => chunk.keywords),
  ]);
  return kb.papers
    .filter((paper) => paper.id !== target.id)
    .map((paper) => {
      const paperKeywords = new Set([
        ...paper.keywords,
        ...kb.chunks.filter((chunk) => chunk.paperId === paper.id).flatMap((chunk) => chunk.keywords),
      ]);
      const sharedKeywords = [...paperKeywords].filter((keyword) => targetKeywords.has(keyword)).slice(0, 16);
      const score = Math.round((sharedKeywords.length / Math.max(1, Math.sqrt(targetKeywords.size * paperKeywords.size))) * 100);
      return {
        paperId: paper.id,
        title: paper.title,
        sourceFile: paper.sourceFile,
        score,
        sharedKeywords,
        rationale: sharedKeywords.length
          ? `共享关键词：${sharedKeywords.slice(0, 8).join("、")}`
          : "关键词重合较少，仅作为低置信候选。",
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, options.limit || 6);
}

export function buildReviewMatrix(index: KnowledgeBaseIndex | RagIndex): ReviewMatrix {
  const kb = isRagIndex(index) ? ragIndexToKnowledgeIndex(index) : index;
  const rows = kb.papers.map<ReviewMatrixRow>((paper) => ({
    paperId: paper.id,
    title: paper.title,
    sourceFile: paper.sourceFile,
    researchQuestion: reportDimensionValue(paper.report, "coreQuestion") || bestChunkValue(kb, paper.id, "coreQuestion"),
    data: reportDimensionValue(paper.report, "data") || bestChunkValue(kb, paper.id, "data"),
    method: reportDimensionValue(paper.report, "method") || bestChunkValue(kb, paper.id, "method"),
    model: reportDimensionValue(paper.report, "model") || bestChunkValue(kb, paper.id, "model"),
    results: reportDimensionValue(paper.report, "results") || bestChunkValue(kb, paper.id, "results"),
    innovations: reportDimensionValue(paper.report, "innovations") || bestChunkValue(kb, paper.id, "innovations"),
    limitations: reportDimensionValue(paper.report, "limitations") || bestChunkValue(kb, paper.id, "limitations"),
    reproducibility: reportDimensionValue(paper.report, "reproducibility") || bestChunkValue(kb, paper.id, "reproducibility"),
    innovationScore: paper.report?.innovationScore.score || 0,
    waterinessScore: paper.report?.wateriness.score || 0,
    reproductionDifficultyScore: paper.report?.reproduction.difficultyScore || 0,
  }));
  return {
    rows,
    columns: [
      "paperId",
      "title",
      "sourceFile",
      "researchQuestion",
      "data",
      "method",
      "model",
      "results",
      "innovations",
      "limitations",
      "reproducibility",
      "innovationScore",
      "waterinessScore",
      "reproductionDifficultyScore",
    ],
  };
}

function makePaperRecord(input: KnowledgePaperInput, report: ReadingReport): KnowledgePaperRecord {
  const sourceText = sanitizeForLocalArtifacts(input.translatedMarkdown || input.markdown);
  const id = input.id || stableId(`${input.sourceFile}:${report.title}`);
  return {
    id,
    sourceFile: input.sourceFile,
    title: input.title || report.title || basename(input.sourceFile),
    abstract: report.summary.oneSentence || firstParagraph(sourceText),
    keywords: extractKeywords(`${report.title}\n${sourceText}`, 48),
    tags: input.tags || [],
    report,
    createdAt: report.createdAt,
    updatedAt: new Date().toISOString(),
  };
}

function chunkPaper(input: KnowledgePaperInput, paper: KnowledgePaperRecord, report: ReadingReport): KnowledgeChunk[] {
  const markdown = sanitizeForLocalArtifacts(input.translatedMarkdown || input.markdown);
  const chunks: KnowledgeChunk[] = [];
  let heading = "正文";
  let buffer: Array<{ text: string; lineNumber: number }> = [];
  const flush = () => {
    const text = buffer.map((item) => item.text).join("\n").trim();
    if (text.length >= 40) {
      const id = `${paper.id}:chunk-${chunks.length + 1}`;
      chunks.push({
        id,
        paperId: paper.id,
        sourceFile: paper.sourceFile,
        title: paper.title,
        section: heading,
        text,
        keywords: extractKeywords(`${heading}\n${text}`, 80),
        location: {
          sourceFile: paper.sourceFile,
          paperId: paper.id,
          paperTitle: paper.title,
          section: heading,
          lineStart: buffer[0]?.lineNumber,
          lineEnd: buffer.at(-1)?.lineNumber,
          chunkId: id,
        },
        citationLabel: buildCitationLabel(paper.title, heading, id),
      });
    }
    buffer = [];
  };
  markdown.replace(/\r\n/g, "\n").split("\n").forEach((line, index) => {
    const title = line.match(/^#{1,6}\s+(.+)$/);
    if (title) {
      flush();
      heading = title[1].trim();
      return;
    }
    buffer.push({ text: line, lineNumber: index + 1 });
    if (buffer.map((item) => item.text).join("\n").length > 1400) {
      flush();
    }
  });
  flush();
  for (const [key, values] of Object.entries(report.sections) as Array<[ReportSectionKey, string[]]>) {
    for (const value of values.slice(0, 2)) {
      const id = `${paper.id}:report-${key}-${chunks.length + 1}`;
      chunks.push({
        id,
        paperId: paper.id,
        sourceFile: paper.sourceFile,
        title: paper.title,
        section: reportSectionTitle(key),
        text: value,
        keywords: extractKeywords(value, 40),
        location: {
          sourceFile: paper.sourceFile,
          paperId: paper.id,
          paperTitle: paper.title,
          section: reportSectionTitle(key),
          chunkId: id,
        },
        citationLabel: buildCitationLabel(paper.title, reportSectionTitle(key), id),
      });
    }
  }
  return chunks;
}

function scoreChunk(chunk: KnowledgeChunk, queryTerms: string[], rawQuery: string): number {
  const lower = `${chunk.title}\n${chunk.section}\n${chunk.text}`.toLowerCase();
  const exact = rawQuery.length >= 4 && lower.includes(rawQuery.toLowerCase()) ? 20 : 0;
  const keywordOverlap = chunk.keywords.filter((keyword) => queryTerms.includes(keyword)).length * 5;
  const textOverlap = queryTerms.filter((term) => lower.includes(term)).length * 3;
  const sectionBoost = queryTerms.some((term) => chunk.section.toLowerCase().includes(term)) ? 4 : 0;
  return exact + keywordOverlap + textOverlap + sectionBoost;
}

function queryKeywords(query: string): string[] {
  return extractKeywords(query, 32).filter((term) => !QUERY_STOP_WORDS.has(term));
}

function highlightTerms(text: string, terms: string[]): string[] {
  const highlights: string[] = [];
  for (const term of terms) {
    const index = text.toLowerCase().indexOf(term.toLowerCase());
    if (index >= 0) {
      highlights.push(text.slice(Math.max(0, index - 40), Math.min(text.length, index + term.length + 80)).trim());
    }
  }
  return [...new Set(highlights)].slice(0, 3);
}

function synthesizeAnswer(question: string, citations: EvidenceSnippet[]): string {
  const first = citations[0];
  const rest = citations.slice(1, 3);
  const supporting = rest.length ? ` 相关证据还包括：${rest.map((item) => item.text.slice(0, 90)).join("；")}。` : "";
  return `针对“${question}”，本地证据最相关的结论是：${first.text}${supporting}`;
}

function reportDimensionValue(report: ReadingReport | undefined, dimension: ReportSectionKey): string {
  if (!report) {
    return "";
  }
  const map: Record<ReportSectionKey, string> = {
    coreQuestion: report.researchQuestion.summary,
    data: report.data.summary,
    method: report.methods.summary,
    model: report.models.summary,
    results: report.results.summary,
    innovations: report.innovations.summary,
    limitations: report.limitations.summary,
    reproducibility: report.reproducibility.summary,
  };
  return map[dimension] || report.sections[dimension]?.[0] || "";
}

function bestChunkValue(kb: KnowledgeBaseIndex, paperId: string, dimension: ReportSectionKey): string {
  const query = reportSectionTitle(dimension);
  return searchKnowledgeIndex(kb, query, { paperId, limit: 1 })[0]?.chunk.text.slice(0, 360) || "";
}

function comparisonToMarkdown(
  papers: KnowledgePaperRecord[],
  dimensions: ReportSectionKey[],
  cells: CrossPaperComparisonCell[],
): string {
  const header = ["维度", ...papers.map((paper) => paper.title)];
  const rows = dimensions.map((dimension) => [
    reportSectionTitle(dimension),
    ...papers.map((paper) => {
      const cell = cells.find((item) => item.paperId === paper.id && item.dimension === dimension);
      return cell?.value || "未识别";
    }),
  ]);
  return [
    "# 跨论文对比",
    "",
    `| ${header.map(escapeMarkdownCell).join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map((value) => escapeMarkdownCell(String(value).slice(0, 260))).join(" | ")} |`),
  ].join("\n");
}

function reportSectionTitle(key: ReportSectionKey): string {
  return {
    coreQuestion: "研究问题",
    data: "数据",
    method: "方法",
    model: "模型",
    results: "结果",
    innovations: "创新点",
    limitations: "局限",
    reproducibility: "复现",
  }[key];
}

function formatCitation(citation: EvidenceSnippet): string {
  const location = citation.location;
  const line = location.lineStart ? `:${location.lineStart}` : "";
  return `${location.paperTitle || basename(location.sourceFile)} / ${location.section}${line}`;
}

function buildCitationLabel(title: string, section: string, id: string): string {
  return `${title} - ${section} - ${id.split(":").pop()}`;
}

function firstParagraph(markdown: string): string {
  return (
    markdown
      .split(/\n{2,}/)
      .map((part) => part.replace(/^#{1,6}\s+/, "").trim())
      .find((part) => part.length >= 40)
      ?.slice(0, 520) || ""
  );
}

function isRagIndex(index: KnowledgeBaseIndex | RagIndex): index is RagIndex {
  return !("schemaVersion" in index) || index.schemaVersion === RAG_SCHEMA || "chunks" in index && !("papers" in index && "updatedAt" in index);
}

function stableId(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `paper-${(hash >>> 0).toString(16)}`;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}
