export const CNWORD_PIPELINE_VERSION = "cnword-v7";
export const CNWORD_GLOSSARY_VERSION = "glossary-v3";
export const CNWORD_PROMPT_VERSION = "prompt-v4";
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
    fidelity: {
      sourceFormulas: number;
      outputFormulas: number;
      sourceTables: number;
      outputTables: number;
      sourceImages: number;
      outputImages: number;
      skippedImages: number;
      translatedCaptions: number;
    };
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
  /需要翻译的原文/i,
  /以下是翻译/i,
  /作为一名学术专家/i,
  /您提供的文本/i,
  /没有实际内容/i,
  /缺少待翻译内容/i,
  /待翻译文本/i,
  /学术论文上下文/i,
  /The user's request is to translate/i,
  /Text to translate:/i,
  /Translate the following/i,
  /翻译为简体中文/i,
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
  /[βλΔ∑≤≥χ]/,
  /(?:^|[\s([{])(?:<|>|<=|>=)\s*-?\d+(?:\.\d+)?/,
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
      fidelity: {
        sourceFormulas: 0,
        outputFormulas: 0,
        sourceTables: 0,
        outputTables: 0,
        sourceImages: 0,
        outputImages: 0,
        skippedImages: 0,
        translatedCaptions: 0,
      },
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
  if (!FORMULA_SIGNAL_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return false;
  }

  const withoutInlineMath = trimmed
    .replace(/\$[^$\n]+\$/g, " ")
    .replace(/\\\[[\s\S]*?\\\]/g, " ")
    .replace(/\\\([\s\S]*?\\\)/g, " ");
  const proseWords = getLatinProseWords(withoutInlineMath);
  const hanCount = countHanCharacters(withoutInlineMath);
  const formulaChars = (
    trimmed.match(/[=+\-−*/∗×^_{}()[\]\\βλΔ∑≤≥<>χ]|\b(?:frac|sum|sqrt|exp|log|mathbb|mathbf|pmb|tilde|hat|bar|lambda|beta|Delta)\b/gi) ||
    []
  ).join("").length;
  const plainChars = withoutInlineMath.replace(/\s+/g, "").length;
  const lineCount = trimmed.split(/\n+/).filter((line) => line.trim()).length;

  if (lineCount <= 3 && proseWords.length <= 6 && formulaChars >= 2) {
    return true;
  }
  if (lineCount <= 4 && formulaChars >= Math.max(8, plainChars * 0.28) && hanCount < 8) {
    return true;
  }
  return false;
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
      message: `最终译文包含禁止进入 Word 的内容：${forbidden}`,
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
  report.stats.fidelity.sourceFormulas = Math.max(report.stats.fidelity.sourceFormulas, sourceFormulaCount);
  report.stats.fidelity.outputFormulas = Math.max(report.stats.fidelity.outputFormulas, translatedFormulaCount);
  report.stats.fidelity.sourceTables = Math.max(report.stats.fidelity.sourceTables, countMarkdownTables(sourceMarkdown));
  report.stats.fidelity.outputTables = Math.max(report.stats.fidelity.outputTables, countMarkdownTables(translatedMarkdown));
  report.stats.fidelity.sourceImages = Math.max(report.stats.fidelity.sourceImages, countMarkdownImages(sourceMarkdown));
  report.stats.fidelity.outputImages = Math.max(report.stats.fidelity.outputImages, countMarkdownImages(translatedMarkdown));
  report.stats.fidelity.translatedCaptions = countTranslatedCaptions(translatedMarkdown);
  const allowedFormulaLoss = Math.max(2, Math.floor(sourceFormulaCount * 0.15));
  if (sourceFormulaCount > 0 && translatedFormulaCount + allowedFormulaLoss < sourceFormulaCount) {
    addQAFinding(report, {
      priority: "P0",
      rule: "CORE_FORMULA_MISSING",
      blockId: "final",
      action: "blocked_docx",
      message: `Formula signal count decreased from ${sourceFormulaCount} to ${translatedFormulaCount}.`,
    });
  } else if (sourceFormulaCount > 0 && translatedFormulaCount < sourceFormulaCount) {
    addQAFinding(report, {
      priority: "P1",
      rule: "FORMULA_SIGNAL_COUNT_DECREASED",
      blockId: "final",
      action: "warning",
      message: `Formula signal count decreased from ${sourceFormulaCount} to ${translatedFormulaCount}.`,
    });
  }
  const chineseAdequacy = assessChineseTranslationAdequacy(
    stripReferencesSection(sourceMarkdown),
    stripReferencesSection(translatedMarkdown),
  );
  if (!chineseAdequacy.ok) {
    addQAFinding(report, {
      priority: "P0",
      rule: "LOW_CHINESE_TRANSLATION_CONTENT",
      blockId: "final",
      action: "blocked_docx",
      message: chineseAdequacy.reason,
    });
  }
}

export function addFidelityQA(report: CNWordQAReport): void {
  const fidelity = report.stats.fidelity;
  if (fidelity.sourceImages > 0 && fidelity.outputImages < fidelity.sourceImages) {
    addQAFinding(report, {
      priority: "P1",
      rule: "IMAGE_COUNT_DECREASED",
      blockId: "fidelity",
      action: "warning",
      message: `Image count changed from ${fidelity.sourceImages} to ${fidelity.outputImages}.`,
    });
  }
  if (fidelity.sourceTables > 0 && fidelity.outputTables < fidelity.sourceTables) {
    addQAFinding(report, {
      priority: "P1",
      rule: "TABLE_COUNT_DECREASED",
      blockId: "fidelity",
      action: "warning",
      message: `Table count changed from ${fidelity.sourceTables} to ${fidelity.outputTables}.`,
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

export function needsChineseTranslation(text: string): boolean {
  const cleaned = stripLanguageNeutralContent(text);
  const latinWords = getLatinProseWords(cleaned);
  const hanCount = countHanCharacters(cleaned);
  return latinWords.length >= 5 && latinWords.join("").length >= 24 && hanCount < 8;
}

export function isAdequateChineseTranslation(source: string, output: string): boolean {
  return assessChineseTranslationAdequacy(source, output).ok;
}

export function assessChineseTranslationAdequacy(
  source: string,
  output: string,
): { ok: boolean; reason: string } {
  if (!needsChineseTranslation(source)) {
    return { ok: true, reason: "" };
  }
  const sourceText = stripLanguageNeutralContent(source);
  const outputText = stripLanguageNeutralContent(output);
  const sourceLatinWords = getLatinProseWords(sourceText);
  const outputLatinWords = getLatinProseWords(outputText);
  const sourceLatinChars = sourceLatinWords.join("").length;
  const outputLatinChars = outputLatinWords.join("").length;
  const outputHanChars = countHanCharacters(outputText);
  const minHanChars =
    sourceLatinChars >= 500
      ? 80
      : sourceLatinChars < 140
        ? Math.max(3, Math.ceil(sourceLatinChars * 0.06))
        : Math.max(10, Math.ceil(sourceLatinChars * 0.12));

  if (outputHanChars < minHanChars) {
    return {
      ok: false,
      reason: `译文中文正文过少：中文字符 ${outputHanChars}，最低要求 ${minHanChars}。`,
    };
  }

  const sourceSet = new Set(sourceLatinWords.map((word) => word.toLowerCase()));
  const outputSet = new Set(outputLatinWords.map((word) => word.toLowerCase()));
  const overlap = [...outputSet].filter((word) => sourceSet.has(word)).length;
  const overlapRatio = overlap / Math.max(1, Math.min(sourceSet.size, outputSet.size));
  if (sourceLatinWords.length >= 12 && outputLatinChars > outputHanChars * 2.4 && overlapRatio > 0.55) {
    return {
      ok: false,
      reason: `译文疑似保留大量英文正文：英文字符 ${outputLatinChars}，中文字符 ${outputHanChars}，英文重合率 ${overlapRatio.toFixed(2)}。`,
    };
  }

  const normalizedSource = normalizeForCopyCheck(sourceText);
  const normalizedOutput = normalizeForCopyCheck(outputText);
  if (
    normalizedSource.length >= 120 &&
    normalizedOutput.includes(normalizedSource.slice(0, Math.min(180, normalizedSource.length)))
  ) {
    return { ok: false, reason: "译文疑似直接包含英文原文，未完成中文翻译。" };
  }
  return { ok: true, reason: "" };
}

export function formatChineseAdequacyFailure(source: string, output: string): string {
  return assessChineseTranslationAdequacy(source, output).reason || "译文不是有效简体中文。";
}

function stripReferencesSection(markdown: string): string {
  return markdown.split(/\n#{1,6}\s*(?:references|参考文献)\b/i)[0] || markdown;
}

function countMarkdownImages(markdown: string): number {
  return markdown.match(/!\[[^\]]*]\([^)]+\)/g)?.length || 0;
}

function countMarkdownTables(markdown: string): number {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let count = 0;
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (lines[i].includes("|") && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      count += 1;
    }
  }
  count += markdown.match(/<table[\s>]/gi)?.length || 0;
  return count;
}

function countTranslatedCaptions(markdown: string): number {
  return markdown
    .split(/\n+/)
    .filter((line) => (isFigureCaption(line) || isTableCaption(line)) && /\p{Script=Han}/u.test(line))
    .length;
}

function stripLanguageNeutralContent(text: string): string {
  return text
    .replace(/!\[[^\]]*]\([^)]+\)/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/\$[^$\n]+\$/g, " ")
    .replace(/\\\[[\s\S]*?\\\]/g, " ")
    .replace(/\\\([\s\S]*?\\\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\bdoi:\s*10\.\S+/gi, " ")
    .replace(/\b10\.\d{4,9}\/\S+/g, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, " ")
    .replace(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,4}\b/g, " ")
    .replace(/__TZCNWORD_TOKEN_\d+__/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\b(?:TMI|TIMER2?|Oncomine|GEPIA2?|LinkedOmics|Linkedomics|cBioPortal|STRING|DAVID|TCGA|GEO|UCSC|Xena|HNSC|OSCC|GO|KEGG|GSEA|ROC|AUC|OS|DFS|PFS|PPI|EMT|ESTIMATE|LASSO|CoxBoost|Enet|RSF|GBM|StepCox|C-index|PMID)\b/gi, " ")
    .replace(/\b[A-Z][A-Z0-9-]{1,9}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getLatinProseWords(text: string): string[] {
  return (
    text.match(/\b[A-Za-z][A-Za-z'-]{2,}\b/g)?.filter((word) => {
      if (/^[A-Z0-9-]{2,}$/.test(word)) {
        return false;
      }
      return !COMMON_NON_PROSE_WORDS.has(word.toLowerCase());
    }) || []
  );
}

const COMMON_NON_PROSE_WORDS = new Set([
  "fig",
  "figure",
  "table",
  "supplementary",
  "et",
  "al",
  "vol",
  "no",
  "pp",
  "http",
  "https",
  "www",
]);

function countHanCharacters(text: string): number {
  return text.match(/\p{Script=Han}/gu)?.length || 0;
}

function normalizeForCopyCheck(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
