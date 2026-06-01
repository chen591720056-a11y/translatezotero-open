export const CNWORD_PIPELINE_VERSION = "cnword-v5";
export const CNWORD_GLOSSARY_VERSION = "glossary-v2";
export const CNWORD_PROMPT_VERSION = "prompt-v2";
export const CNWORD_DEBUG_MODE = false;

export type QAPriority = "P0" | "P1" | "P2";

export interface CNWordQAFinding {
  priority: QAPriority;
  rule: string;
  blockId: string;
  action: string;
  message?: string;
  sample?: string;
}

export interface CNWordQAReport {
  pipelineVersion: string;
  sourceFile: string;
  createdAt: string;
  options: {
    debugMode: boolean;
    figureOcrPolicy: "drop";
    failurePolicy: "keep-original";
    properNamePolicy: "preserve-english";
  };
  versions: {
    glossaryVersion: string;
    promptVersion: string;
  };
  stats: {
    blocksTotal: number;
    blocksTranslated: number;
    blocksSkippedEmpty: number;
    blocksFailedAndKeptEnglish: number;
    figOcrBlocksDropped: number;
    formulasProtected: number;
    tablesKept: number;
    tablesDroppedAsPseudoOcr: number;
    hallucinationOutputsBlocked: number;
    tokensRemoved: number;
  };
  criticalFindings: CNWordQAFinding[];
  warnings: CNWordQAFinding[];
  notes: CNWordQAFinding[];
}

const PROMPT_LEAK_PATTERNS = [
  /请提供(?:需要)?翻译的(?:学术)?(?:文本|内容)/i,
  /请将以下英文文本翻译为中文/i,
  /请直接输出翻译结果/i,
  /无需额外说明/i,
  /原文如下/i,
  /以下是翻译/i,
  /作为一名学术专家/i,
  /您提供的文本/i,
  /没有实际内容/i,
  /缺少待翻译内容/i,
  /待翻译文本/i,
  /学术论文上下文/i,
  /The user's request is to translate/i,
  /Text to translate:/i,
  /Context from the academic paper:/i,
  /I cannot produce a translation/i,
  /There is no text to translate/i,
  /\bI(?:'m| am) ready to translate\b/i,
  /\bI(?:'m| am) unable to translate\b/i,
  /\bAs an academic/i,
  /抱歉/i,
  /我无法/i,
];

const FIGURE_OCR_PATTERNS = [
  /\b(?:line|scatter|radar|heatmap|bar|boxplot)\b/i,
  /散点图|雷达|热力图|条线|柱状图|箱线图/,
  /阶段\s*[-:：]\s*数值/,
  /时间\s*[-:：]\s*AUC/i,
  /(?:^|\b)TOKEN(?:\b|_)/i,
  /<nl>/i,
  /144144/,
  /\balpha\s*=\s*\d+/i,
  /\bTCOA\b/i,
  /Lasso\s*\+\s*CoxBoost/i,
];

const FORMULA_SIGNAL_PATTERNS = [
  /\bTMI\s*=/i,
  /\b[A-Z0-9]{2,}\s*exp\b/,
  /[+\-−]\s*\d+\.\d+\s*[*∗×]\s*[A-Z0-9-]+/,
  /\bLambda\.Min\b|\blambda\.1se\b/i,
  /[βλΔ∑≤≥<>χα]/,
];

const BAD_TMI_TRANSLATIONS = [
  /肿瘤微环境免疫(?:评分|特征|指数)\s*[（(]?\s*TMI\s*[）)]?/,
  /TMI\s*(?:评分|特征)\s*表示\s*肿瘤微环境免疫/,
];

const FORBIDDEN_FINAL_PATTERNS = [
  /TZCNWORD_TOKEN/i,
  /(?:```|~~~)mermaid/i,
  /(?:```|~~~)\s*(?:html|xml)/i,
  /<\s*\/?\s*html\b/i,
  ...PROMPT_LEAK_PATTERNS,
];

export function createCNWordQAReport(sourceFile: string): CNWordQAReport {
  return {
    pipelineVersion: CNWORD_PIPELINE_VERSION,
    sourceFile,
    createdAt: new Date().toISOString(),
    options: {
      debugMode: CNWORD_DEBUG_MODE,
      figureOcrPolicy: "drop",
      failurePolicy: "keep-original",
      properNamePolicy: "preserve-english",
    },
    versions: {
      glossaryVersion: CNWORD_GLOSSARY_VERSION,
      promptVersion: CNWORD_PROMPT_VERSION,
    },
    stats: {
      blocksTotal: 0,
      blocksTranslated: 0,
      blocksSkippedEmpty: 0,
      blocksFailedAndKeptEnglish: 0,
      figOcrBlocksDropped: 0,
      formulasProtected: 0,
      tablesKept: 0,
      tablesDroppedAsPseudoOcr: 0,
      hallucinationOutputsBlocked: 0,
      tokensRemoved: 0,
    },
    criticalFindings: [],
    warnings: [],
    notes: [],
  };
}

export function addQAFinding(
  report: CNWordQAReport | undefined,
  finding: CNWordQAFinding,
): void {
  if (!report) {
    return;
  }
  if (finding.priority === "P0") {
    report.criticalFindings.push(finding);
  } else if (finding.priority === "P1") {
    report.warnings.push(finding);
  } else {
    report.notes.push(finding);
  }
}

export function hasBlockingFindings(report: CNWordQAReport): boolean {
  return report.criticalFindings.length > 0;
}

export function isEmptyOrStructuralBlock(text: string): boolean {
  const cleaned = text
    .replace(/!\[[^\]]*]\([^)]+\)/g, "")
    .replace(/[|\s_\-—–=<>()[\]{}.,;:，。；：/\\]+/g, "")
    .trim();
  return cleaned.length === 0;
}

export function isFormulaLikeText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return false;
  }
  if (/^\$\$[\s\S]*\$\$$/.test(trimmed) || /^\\\[/.test(trimmed) || /^\\\(/.test(trimmed)) {
    return true;
  }
  return FORMULA_SIGNAL_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isPromptLeakText(text: string): boolean {
  return PROMPT_LEAK_PATTERNS.some((pattern) => pattern.test(text));
}

export function hasTokenResidue(text: string): boolean {
  return /TZCNWORD_TOKEN/i.test(text);
}

export function hasForbiddenFinalText(text: string): boolean {
  return FORBIDDEN_FINAL_PATTERNS.some((pattern) => pattern.test(text));
}

export function isCoreTermMistranslated(text: string): boolean {
  return BAD_TMI_TRANSLATIONS.some((pattern) => pattern.test(text));
}

export function isFigureCaption(text: string): boolean {
  return /^(?:#{1,6}\s*)?(?:fig(?:ure)?\.?|图)\s*\d+/i.test(text.trim());
}

export function isTableCaption(text: string): boolean {
  return /^(?:#{1,6}\s*)?(?:table|表|表格)\s*\d+/i.test(text.trim());
}

export function isHeading(text: string): boolean {
  return /^#{1,2}\s+\S+/.test(text.trim());
}

export function isImageOnly(text: string): boolean {
  return /^!\[[^\]]*]\([^)]+\)\s*$/.test(text.trim());
}

export function isForbiddenCodeFenceBlock(text: string): boolean {
  return /^(?:```|~~~)(?:mermaid|html|xml)\b/i.test(text.trim());
}

export function isLikelyFigureOcrText(text: string): boolean {
  const compact = text.replace(/\s+/g, " ").trim();
  if (!compact) {
    return false;
  }
  if (FIGURE_OCR_PATTERNS.some((pattern) => pattern.test(compact))) {
    return true;
  }
  const words = compact.split(/\s+/).filter(Boolean);
  const shortRatio =
    words.filter((word) => word.replace(/[^\p{L}\p{N}.+-]/gu, "").length <= 12).length /
    Math.max(1, words.length);
  const numericRatio =
    words.filter((word) => /^[-+]?\d+(?:\.\d+)?%?$/.test(word)).length /
    Math.max(1, words.length);
  return words.length >= 6 && shortRatio > 0.85 && numericRatio > 0.25;
}

export function looksLikePseudoFigureTableText(text: string): boolean {
  if (isTableCaption(text)) {
    return false;
  }
  const cells = extractTableCells(text).map((cell) => cleanCell(cell));
  return looksLikePseudoFigureTableCells(cells);
}

export function looksLikePseudoFigureTableRows(rows: string[][]): boolean {
  return looksLikePseudoFigureTableCells(rows.flat().map((cell) => cleanCell(cell)));
}

export function looksLikePseudoFigureTableCells(cells: string[]): boolean {
  const nonEmpty = cells.filter(Boolean);
  if (nonEmpty.length < 4) {
    return false;
  }
  const joined = nonEmpty.join(" ");
  if (FIGURE_OCR_PATTERNS.some((pattern) => pattern.test(joined))) {
    return true;
  }
  const shortRatio =
    nonEmpty.filter((cell) => cell.length <= 12).length / Math.max(1, nonEmpty.length);
  const numericRatio =
    nonEmpty.filter((cell) => /^[-+]?\d+(?:\.\d+)?%?$/.test(cell)).length /
    Math.max(1, nonEmpty.length);
  const figureTerms = nonEmpty.filter((cell) =>
    /^(?:Stage|阶段|value|数值|time|时间|AUC|Low|High|低|高|Group|组|Normal|Tumou?r|癌|C\d+|MMP\d{1,2})$/i.test(
      cell,
    ),
  ).length;
  const uniqueRatio = new Set(nonEmpty).size / Math.max(1, nonEmpty.length);
  return (
    (shortRatio > 0.75 && (numericRatio > 0.35 || figureTerms >= 2)) ||
    (nonEmpty.length >= 12 && uniqueRatio < 0.5 && shortRatio > 0.7)
  );
}

export function countFormulaSignals(markdown: string): number {
  let count = 0;
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let inMath = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "$$") {
      count += inMath ? 0 : 1;
      inMath = !inMath;
      continue;
    }
    if (!inMath && isCoreFormulaLine(trimmed)) {
      count += 1;
    }
  }
  return count;
}

function isCoreFormulaLine(text: string): boolean {
  return (
    /\bTMI\s*=/i.test(text) ||
    /\b[A-Z0-9]{2,}\s*exp\b/.test(text) ||
    /[+\-−]\s*\d+\.\d+\s*[*∗×]\s*[A-Z0-9-]+/.test(text) ||
    /\bLambda\.Min\b|\blambda\.1se\b/i.test(text) ||
    /[βλΔ∑]/.test(text)
  );
}

export function runFinalMarkdownQA(
  sourceMarkdown: string,
  translatedMarkdown: string,
  report: CNWordQAReport,
): void {
  const forbidden = firstMatch(FORBIDDEN_FINAL_PATTERNS, translatedMarkdown);
  if (forbidden) {
    addQAFinding(report, {
      priority: "P0",
      rule: "FORBIDDEN_FINAL_TEXT",
      blockId: "final",
      action: "blocked_docx",
      message: `Final Markdown contains forbidden text: ${forbidden}`,
    });
  }
  if (isCoreTermMistranslated(translatedMarkdown)) {
    addQAFinding(report, {
      priority: "P0",
      rule: "CORE_TERM_MISTRANSLATION",
      blockId: "final",
      action: "blocked_docx",
      message: "TMI was mistranslated as a tumor microenvironment immune score/feature.",
    });
  }
  const sourceFormulaCount = countFormulaSignals(sourceMarkdown);
  const translatedFormulaCount = countFormulaSignals(translatedMarkdown);
  if (sourceFormulaCount > 0 && translatedFormulaCount < sourceFormulaCount) {
    addQAFinding(report, {
      priority: "P0",
      rule: "CORE_FORMULA_MISSING",
      blockId: "final",
      action: "blocked_docx",
      message: `Formula signal count decreased from ${sourceFormulaCount} to ${translatedFormulaCount}.`,
    });
  }
}

export function applyFixedTerminology(text: string): string {
  return text
    .replace(/Tumou?r\s+Metastasis-related\s+Index/gi, "肿瘤转移相关指数")
    .replace(/tumou?r\s+metastasis\s+index/gi, "肿瘤转移指数")
    .replace(/tumou?r\s+immune\s+microenvironment/gi, "肿瘤免疫微环境")
    .replace(/ESTIMATE\s+score/gi, "ESTIMATE 评分")
    .replace(/tumou?r\s+purity/gi, "肿瘤纯度")
    .replace(/anoikis/gi, "失巢凋亡")
    .replace(/epithelial-mesenchymal\s+transition/gi, "上皮-间充质转化")
    .replace(/\bEMT\b/g, "EMT")
    .replace(/basement\s+membrane/gi, "基底膜");
}

function firstMatch(patterns: RegExp[], text: string): string {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[0]) {
      return match[0];
    }
  }
  return "";
}

function extractTableCells(text: string): string[] {
  if (/<t[dh]\b/i.test(text)) {
    return [...text.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) =>
      m[1].replace(/<[^>]+>/g, "").trim(),
    );
  }
  return text
    .split("\n")
    .filter((line) => line.includes("|"))
    .flatMap((line) =>
      line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim()),
    )
    .filter((cell) => !/^:?-{3,}:?$/.test(cell));
}

function cleanCell(cell: string): string {
  return cell
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, "")
    .trim();
}
