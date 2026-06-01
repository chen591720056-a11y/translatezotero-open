import {
  addQAFinding,
  applyFixedTerminology,
  CNWORD_DEBUG_MODE,
  CNWordQAReport,
  hasTokenResidue,
  formatChineseAdequacyFailure,
  isAdequateChineseTranslation,
  isCoreTermMistranslated,
  isEmptyOrStructuralBlock,
  isFigureCaption as isFigureCaptionBlock,
  isFormulaLikeText,
  isHeading,
  isImageOnly as isImageOnlyBlock,
  isForbiddenCodeFenceBlock,
  isLikelyFigureOcrText,
  isPromptLeakText,
  isTableCaption as isTableCaptionBlock,
  looksLikePseudoFigureTableText,
  needsChineseTranslation,
} from "./qa.js";
import type { TranslateText } from "./types.js";
import type { GlossaryEntry, WordOutputMode } from "./types.js";

type MarkdownBlock =
  | { type: "verbatim"; text: string }
  | { type: "table"; text: string }
  | { type: "html"; text: string }
  | { type: "text"; text: string };

const PLACEHOLDER_PREFIX = "__TZCNWORD_TOKEN_";
const MAX_MERGED_TEXT_LENGTH = 1800;
const MAX_TRANSLATION_UNIT_LENGTH = 760;

export async function translateMarkdownToChinese(
  markdown: string,
  translateText: TranslateText,
  onProgress?: (message: string) => void,
  qaReport?: CNWordQAReport,
  options: {
    outputMode?: WordOutputMode;
    glossary?: GlossaryEntry[];
    enableStructureHeadings?: boolean;
  } = {},
): Promise<string> {
  const blocks = mergeTextBlocks(
    prepareBlocksForTranslation(
      splitMarkdownBlocks(cleanMinerUMarkdown(markdown)),
      qaReport,
      options,
    ),
  );
  const translated: string[] = [];
  let index = 0;
  let inReferences = false;
  for (const block of blocks) {
    index += 1;
    qaReport && (qaReport.stats.blocksTotal += 1);
    onProgress?.(`翻译正文块 ${index}/${blocks.length}`);
    if (isReferenceHeading(block.text)) {
      inReferences = true;
      translated.push(block.text.replace(/references/i, "参考文献"));
      continue;
    }
    if (inReferences) {
      translated.push(block.text);
      continue;
    }
    if (block.type === "verbatim" || block.type === "html") {
      translated.push(block.text);
    } else if (block.type === "table") {
      translated.push(
        await translateMarkdownTable(block.text, translateText, qaReport, `block-${index}`, options),
      );
    } else {
      translated.push(
        await translateMarkdownTextBlock(block.text, translateText, qaReport, `block-${index}`, options),
      );
    }
  }
  return translated.join("\n\n").trim() + "\n";
}

function cleanMinerUMarkdown(markdown: string): string {
  return markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(cleanPlaceholderLine)
    .filter((line) => !isFooterArtifactLine(line))
    .filter((line) => !isPlaceholderOnlyLine(line))
    .join("\n");
}

export function splitMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let current: string[] = [];
  let inFence = false;
  let inMath = false;
  let inHtmlTable = false;

  const flush = (type?: MarkdownBlock["type"]) => {
    const text = current.join("\n").trimEnd();
    current = [];
    if (!text.trim()) {
      return;
    }
    blocks.push({ type: type || classifyBlock(text), text } as MarkdownBlock);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const startsFence = /^(```|~~~)/.test(trimmed);
    const startsMath = trimmed === "$$";
    const startsHtmlTable = /<table[\s>]/i.test(trimmed);

    if (inFence || inMath || inHtmlTable) {
      current.push(line);
      if (inFence && startsFence) {
        inFence = false;
        flush("verbatim");
      } else if (inMath && startsMath) {
        inMath = false;
        flush("verbatim");
      } else if (inHtmlTable && /<\/table>/i.test(trimmed)) {
        inHtmlTable = false;
        flush("html");
      }
      continue;
    }

    if (startsFence) {
      flush();
      inFence = true;
      current.push(line);
      continue;
    }
    if (startsMath) {
      flush();
      inMath = true;
      current.push(line);
      continue;
    }
    if (startsHtmlTable) {
      flush();
      current.push(line);
      if (/<\/table>/i.test(trimmed)) {
        flush("html");
      } else {
        inHtmlTable = true;
      }
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush(inFence || inMath ? "verbatim" : inHtmlTable ? "html" : undefined);
  return blocks;
}

function mergeTextBlocks(blocks: MarkdownBlock[]): MarkdownBlock[] {
  const merged: MarkdownBlock[] = [];
  let buffer: string[] = [];
  const flush = () => {
    if (buffer.length) {
      merged.push({ type: "text", text: buffer.join("\n\n") });
      buffer = [];
    }
  };
  for (const block of blocks) {
    if (
      block.type === "text" &&
      buffer.join("\n\n").length + block.text.length + 2 <= MAX_MERGED_TEXT_LENGTH
    ) {
      buffer.push(block.text);
      continue;
    }
    flush();
    merged.push(block);
  }
  flush();
  return merged;
}

function prepareBlocksForTranslation(
  blocks: MarkdownBlock[],
  qaReport?: CNWordQAReport,
  options: { enableStructureHeadings?: boolean } = {},
): MarkdownBlock[] {
  const prepared: MarkdownBlock[] = [];
  let inReferences = false;
  let inFigureRegion = false;
  let normalTextAfterFigure = 0;

  blocks.forEach((block, index) => {
    const blockId = `source-${index + 1}`;
    const text = block.text.trim();
    if (!text) {
      return;
    }
    if (block.type === "verbatim" && isForbiddenCodeFenceBlock(text)) {
      addQAFinding(qaReport, {
        priority: "P1",
        rule: "FORBIDDEN_CODE_FENCE_BLOCK",
        blockId,
        action: "dropped",
        sample: sampleText(text),
      });
      return;
    }
    if (isImageOnlyBlock(text) || isFigureCaptionBlock(text)) {
      inFigureRegion = true;
      normalTextAfterFigure = 0;
      prepared.push(block);
      return;
    }
    if (isEmptyOrStructuralBlock(text)) {
      qaReport && (qaReport.stats.blocksSkippedEmpty += 1);
      addQAFinding(qaReport, {
        priority: "P2",
        rule: "EMPTY_OR_STRUCTURAL_BLOCK",
        blockId,
        action: "skipped",
      });
      return;
    }

    if (isReferenceHeading(text)) {
      inReferences = true;
      inFigureRegion = false;
      prepared.push(block);
      return;
    }
    if (inReferences) {
      prepared.push({ type: "verbatim", text: block.text });
      return;
    }

    if (isTableCaptionBlock(text) || isHeading(text) || isRecognizedPaperSection(text)) {
      inFigureRegion = false;
      normalTextAfterFigure = 0;
    }

    if (isFormulaLikeText(text)) {
      qaReport && (qaReport.stats.formulasProtected += 1);
      prepared.push({ type: "verbatim", text: block.text });
      return;
    }

    if (block.type === "table" || block.type === "html") {
      if (inFigureRegion || !hasOfficialTableContext(blocks, index)) {
        if (looksLikePseudoFigureTableText(block.text) || inFigureRegion) {
          qaReport && (qaReport.stats.tablesDroppedAsPseudoOcr += 1);
          addQAFinding(qaReport, {
            priority: "P1",
            rule: "FIGURE_OCR_TABLE",
            blockId,
            action: "dropped",
            sample: sampleText(block.text),
          });
          return;
        }
      }
      qaReport && (qaReport.stats.tablesKept += 1);
      prepared.push(block);
      return;
    }

    if (inFigureRegion && isLikelyFigureOcrText(text)) {
      qaReport && (qaReport.stats.figOcrBlocksDropped += 1);
      addQAFinding(qaReport, {
        priority: "P1",
        rule: "FIGURE_OCR_TEXT",
        blockId,
        action: "dropped",
        sample: sampleText(block.text),
      });
      return;
    }

    if (inFigureRegion && isNormalProseBlock(text)) {
      normalTextAfterFigure += 1;
      if (normalTextAfterFigure >= 2) {
        inFigureRegion = false;
      }
    }

    prepared.push(
      options.enableStructureHeadings === false
        ? block
        : { ...block, text: normalizePaperSectionHeading(block.text) },
    );
  });

  return prepared;
}

function hasOfficialTableContext(blocks: MarkdownBlock[], index: number): boolean {
  const from = Math.max(0, index - 3);
  const to = Math.min(blocks.length - 1, index + 3);
  for (let i = from; i <= to; i += 1) {
    if (i !== index && isTableCaptionBlock(blocks[i].text)) {
      return true;
    }
  }
  return false;
}

function isNormalProseBlock(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 80 || isFigureCaptionBlock(trimmed) || isTableCaptionBlock(trimmed)) {
    return false;
  }
  if (isLikelyFigureOcrText(trimmed)) {
    return false;
  }
  return /[.!?。！？]\s*$/.test(trimmed);
}

function markReferenceBlocks(blocks: MarkdownBlock[]): MarkdownBlock[] {
  let inReferences = false;
  return blocks.map((block) => {
    if (isReferenceHeading(block.text)) {
      inReferences = true;
      return block;
    }
    return inReferences ? { type: "verbatim", text: block.text } : block;
  });
}

function filterPseudoFigureTables(blocks: MarkdownBlock[]): MarkdownBlock[] {
  const filtered: MarkdownBlock[] = [];
  let recentFigure = false;
  for (const block of blocks) {
    if (
      (block.type === "table" || block.type === "html") &&
      recentFigure &&
      looksLikePseudoFigureTable(block.text)
    ) {
      continue;
    }
    filtered.push(block);
    if (isImageOnly(block.text) || isFigureCaption(block.text)) {
      recentFigure = true;
    } else if (block.type === "text" && block.text.length > 260) {
      recentFigure = false;
    } else if (isTableCaption(block.text)) {
      recentFigure = false;
    }
  }
  return filtered;
}

async function translateMarkdownTextBlock(
  block: string,
  translateText: TranslateText,
  qaReport?: CNWordQAReport,
  blockId = "block",
  options: { outputMode?: WordOutputMode; glossary?: GlossaryEntry[] } = {},
): Promise<string> {
  if (isImageOnly(block)) {
    return block;
  }
  const lines = block.split("\n");
  const translated: string[] = [];
  for (const line of lines) {
    if (!line.trim() || isImageOnly(line)) {
      translated.push(line);
      continue;
    }
    const metadataLine = translateMetadataLine(line);
    if (metadataLine) {
      translated.push(metadataLine);
      continue;
    }
    const match = line.match(/^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)+)(.+)$/);
    const prefix = match?.[1] || "";
    const body = match?.[2] || line;
    if (isEmptyOrStructuralBlock(body) || isFormulaLikeText(body)) {
      qaReport && isFormulaLikeText(body) && (qaReport.stats.formulasProtected += 1);
      translated.push(line);
      continue;
    }
    const translatedBody = await translateBody(body, translateText, qaReport, blockId, options);
    translated.push(formatOutputMode(prefix, body, translatedBody, options.outputMode));
  }
  return translated.join("\n");
}

async function translateBody(
  body: string,
  translateText: TranslateText,
  qaReport?: CNWordQAReport,
  blockId = "block",
  options: { glossary?: GlossaryEntry[] } = {},
): Promise<string> {
  const units = splitLongTranslationUnit(body, MAX_TRANSLATION_UNIT_LENGTH);
  const translated: string[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    const unitId = units.length > 1 ? `${blockId}.${i + 1}` : blockId;
    if (!unit.trim() || isEmptyOrStructuralBlock(unit) || isFormulaLikeText(unit)) {
      translated.push(unit);
      continue;
    }
    translated.push(
      await translateWithFallback(unit, unitId, qaReport, () =>
        translateProtected(unit, translateText, qaReport, unitId, options.glossary),
      ),
    );
  }
  return translated.join(" ").replace(/\s+([,.;:!?，。；：！？])/g, "$1");
}

function splitLongTranslationUnit(text: string, maxLength: number): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) {
    return [text];
  }
  const sentences = trimmed
    .split(/(?<=[.!?。！？])\s+(?=(?:[A-Z0-9(]|#{1,6}\s+|Fig\.|Table\s+))/)
    .filter(Boolean);
  if (sentences.length <= 1) {
    return splitByLength(trimmed, maxLength);
  }
  const units: string[] = [];
  let buffer = "";
  for (const sentence of sentences) {
    if (!buffer) {
      buffer = sentence;
      continue;
    }
    if (buffer.length + sentence.length + 1 <= maxLength) {
      buffer += ` ${sentence}`;
      continue;
    }
    units.push(buffer);
    buffer = sentence;
  }
  if (buffer) {
    units.push(buffer);
  }
  return units.flatMap((unit) =>
    unit.length > maxLength * 1.25 ? splitByLength(unit, maxLength) : [unit],
  );
}

function splitByLength(text: string, maxLength: number): string[] {
  const units: string[] = [];
  let rest = text.trim();
  while (rest.length > maxLength) {
    const window = rest.slice(0, maxLength);
    let cut = Math.max(window.lastIndexOf("; "), window.lastIndexOf(", "), window.lastIndexOf(" "));
    if (cut < Math.floor(maxLength * 0.4)) {
      cut = maxLength;
    }
    units.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) {
    units.push(rest);
  }
  return units;
}

async function translateMarkdownTable(
  block: string,
  translateText: TranslateText,
  qaReport?: CNWordQAReport,
  blockId = "table",
  options: { outputMode?: WordOutputMode; glossary?: GlossaryEntry[] } = {},
): Promise<string> {
  const lines = block.split("\n");
  const translated: string[] = [];
  for (let rowIndex = 0; rowIndex < lines.length; rowIndex += 1) {
    const line = lines[rowIndex];
    if (isTableSeparator(line)) {
      translated.push(line);
      continue;
    }
    const cells = splitTableRow(line);
    const nextCells: string[] = [];
    for (let cellIndex = 0; cellIndex < cells.length; cellIndex += 1) {
      const cell = cells[cellIndex];
      const trimmed = cell.trim();
      if (trimmed && !isFormulaLikeText(trimmed)) {
        const translatedCell = await translateWithFallback(
          trimmed,
          `${blockId}.r${rowIndex + 1}c${cellIndex + 1}`,
          qaReport,
          () =>
            translateProtected(
              trimmed,
              translateText,
              qaReport,
              `${blockId}.r${rowIndex + 1}c${cellIndex + 1}`,
              options.glossary,
            ),
        );
        nextCells.push(formatTableCellOutputMode(trimmed, translatedCell, options.outputMode));
      } else {
        nextCells.push(cell);
      }
    }
    translated.push(`| ${nextCells.join(" | ")} |`);
  }
  return translated.join("\n");
}

async function translateProtected(
  text: string,
  translateText: TranslateText,
  qaReport?: CNWordQAReport,
  blockId = "block",
  glossary: GlossaryEntry[] = [],
): Promise<string> {
  const protectedValues: string[] = [];
  const sourceText = applyUserGlossary(applyFixedTerminology(text), glossary);
  if (isPromptLeakText(sourceText)) {
    throw new Error("Source block looks like a prompt leak or empty-input reply.");
  }
  const protectedText = sourceText.replace(
    protectedPatternForText(sourceText),
    (value: string) => {
      const token = `${PLACEHOLDER_PREFIX}${protectedValues.length}__`;
      protectedValues.push(value);
      return token;
    },
  );
  if (isTokenOnlyText(protectedText)) {
    return sourceText.trim();
  }
  if (isEmptyOrStructuralBlock(protectedText)) {
    throw new Error("Source block contains no translatable content.");
  }
  try {
    return await runProtectedTranslation(
      sourceText,
      protectedText,
      protectedValues,
      translateText,
      qaReport,
      blockId,
      false,
      glossary,
    );
  } catch (error) {
    if (!/NOT_CHINESE_TRANSLATION|Prompt leak|empty-input|Markup leakage|echoed/i.test(formatError(error))) {
      throw error;
    }
    return runProtectedTranslation(
      sourceText,
      protectedText,
      protectedValues,
      translateText,
      qaReport,
      blockId,
      true,
      glossary,
    );
  }
}

async function runProtectedTranslation(
  sourceText: string,
  protectedText: string,
  protectedValues: string[],
  translateText: TranslateText,
  qaReport: CNWordQAReport | undefined,
  blockId: string,
  retry: boolean,
  glossary: GlossaryEntry[],
): Promise<string> {
  let translated = await translateText(protectedText, { retry, glossary });
  translated = sanitizeTranslationOutput(translated, protectedText, qaReport);
  validateTranslationOutput(translated, protectedText, blockId, true);
  validateProtectedTokensPreserved(translated, protectedValues.length, blockId);
  protectedValues.forEach((value, i) => {
    translated = translated.replaceAll(`${PLACEHOLDER_PREFIX}${i}__`, value);
  });
  translated = applyUserGlossary(translated, glossary);
  translated = postprocessAcademicText(translated);
  validateTranslationOutput(translated, sourceText, blockId, false);
  return translated.trim();
}

function validateProtectedTokensPreserved(text: string, tokenCount: number, blockId: string): void {
  for (let i = 0; i < tokenCount; i += 1) {
    const token = `${PLACEHOLDER_PREFIX}${i}__`;
    if (!text.includes(token)) {
      throw new Error(`Protected placeholder ${token} was not preserved in ${blockId}.`);
    }
  }
}

async function translateWithFallback(
  original: string,
  blockId: string,
  qaReport: CNWordQAReport | undefined,
  run: () => Promise<string>,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const result = await run();
      qaReport && (qaReport.stats.blocksTranslated += 1);
      return result;
    } catch (error) {
      lastError = error;
      qaReport && (qaReport.stats.hallucinationOutputsBlocked += 1);
      const notChinese = /NOT_CHINESE_TRANSLATION/.test(formatError(error));
      const severeNotChinese = notChinese && attempt >= 2 && original.length >= 900;
      addQAFinding(qaReport, {
        priority: severeNotChinese ? "P0" : "P1",
        rule: notChinese ? "NOT_CHINESE_TRANSLATION" : "TRANSLATION_BLOCK_FAILED",
        blockId,
        action: attempt < 2 ? "retry" : "kept_original",
        message: formatError(error),
        sample: sampleText(original),
      });
      if (attempt < 2) {
        await delay(800 * attempt);
      }
    }
  }
  qaReport && (qaReport.stats.blocksFailedAndKeptEnglish += 1);
  return CNWORD_DEBUG_MODE
    ? `${original}\n\n[CN Word: 此段未翻译，疑似模型输出异常。${formatError(lastError)}]`
    : original;
}

function classifyBlock(text: string): MarkdownBlock["type"] {
  if (isHtmlControlBlock(text) || isHtmlTableBlock(text)) {
    return "html";
  }
  if (isTableBlock(text)) {
    return "table";
  }
  if (isImageOnly(text)) {
    return "verbatim";
  }
  return "text";
}

function isTableBlock(text: string): boolean {
  const lines = text.split("\n").filter((line) => line.trim());
  return (
    lines.length >= 2 &&
    lines.every((line) => line.includes("|")) &&
    lines.some(isTableSeparator)
  );
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function formatOutputMode(
  prefix: string,
  source: string,
  translated: string,
  outputMode: WordOutputMode = "zh-only",
): string {
  if (outputMode === "source-then-zh") {
    return `${prefix}${source}\n${prefix}${translated}`;
  }
  if (outputMode === "bilingual-table") {
    return `${prefix}${source}\n${prefix}> ${translated}`;
  }
  return `${prefix}${translated}`;
}

function formatTableCellOutputMode(
  source: string,
  translated: string,
  outputMode: WordOutputMode = "zh-only",
): string {
  if (outputMode === "source-then-zh") {
    return `${source}<br>${translated}`;
  }
  if (outputMode === "bilingual-table") {
    return `${translated}<br><small>${source}</small>`;
  }
  return translated;
}

function normalizePaperSectionHeading(text: string): string {
  const trimmed = text.trim();
  if (/^#{1,6}\s+/.test(trimmed)) {
    return text;
  }
  const section = sectionHeadingLabel(trimmed);
  if (!section) {
    return text;
  }
  return `## ${section}`;
}

function isRecognizedPaperSection(text: string): boolean {
  return Boolean(sectionHeadingLabel(text.trim()));
}

function sectionHeadingLabel(text: string): string {
  const cleaned = text.replace(/^\d+(?:\.\d+)*\s+/, "").replace(/[:：]\s*$/, "").trim();
  const lower = cleaned.toLowerCase();
  const map: Record<string, string> = {
    title: "标题",
    abstract: "摘要",
    introduction: "引言",
    background: "背景",
    methods: "方法",
    methodology: "方法",
    materials: "材料",
    "materials and methods": "材料与方法",
    results: "结果",
    discussion: "讨论",
    conclusion: "结论",
    conclusions: "结论",
    references: "参考文献",
    acknowledgements: "致谢",
    acknowledgments: "致谢",
  };
  return map[lower] || "";
}

function applyUserGlossary(text: string, glossary: GlossaryEntry[] = []): string {
  let output = text;
  for (const entry of glossary) {
    const source = entry.source.trim();
    const target = entry.target.trim();
    if (!source || !target) {
      continue;
    }
    output = output.replace(new RegExp(escapeRegExp(source), "gi"), target);
  }
  return output;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isImageOnly(text: string): boolean {
  return /^!\[[^\]]*]\([^)]+\)\s*$/.test(text.trim());
}

function isHtmlTableBlock(text: string): boolean {
  return /<table[\s>]/i.test(text) && /<\/table>/i.test(text);
}

function isHtmlControlBlock(text: string): boolean {
  return /^<\/?(details|summary)\b/i.test(text.trim());
}

function protectedPatternForText(text: string): RegExp {
  const authorNamePattern = looksLikeAuthorMetadata(text) && text.length <= 600
    ? "\\b[A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,3}\\b"
    : "";
  return new RegExp(
    [
      "`[^`]+`",
      "\\$\\$[\\s\\S]+?\\$\\$",
      "\\$[^$\\n]+\\$",
      "\\\\\\[[\\s\\S]+?\\\\\\]",
      "\\\\\\([\\s\\S]+?\\\\\\)",
      "https?:\\/\\/\\S+",
      "doi:\\s*10\\.\\S+",
      "10\\.\\d{4,9}\\/\\S+",
      "\\[[0-9,\\s\\-–—]+\\]",
      "\\([A-Z][A-Za-z'\\-]+(?:\\s+et\\s+al\\.)?,?\\s+(?:19|20)\\d{2}[a-z]?\\)",
      "\\([A-Z][A-Za-z'\\-]+\\s+(?:and|&)\\s+[A-Z][A-Za-z'\\-]+,?\\s+(?:19|20)\\d{2}[a-z]?\\)",
      "\\b[A-Z][A-Za-z'\\-]+\\s+et\\s+al\\.\\s*\\((?:19|20)\\d{2}[a-z]?\\)",
      "[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}",
      "\\b(?:TMI|TIMER2?|Oncomine|GEPIA2?|LinkedOmics|Linkedomics|cBioPortal|STRING|DAVID|TCGA|GEO|UCSC\\s+Xena|HNSC|OSCC|GO|KEGG|GSEA|ROC|AUC|OS|DFS|PFS|PPI|EMT|ESTIMATE|LASSO|CoxBoost|Enet|RSF|GBM|StepCox|C-index|PMID)\\b",
      "\\b[A-Z]{2,8}\\d+[A-Z0-9-]*\\b",
      "\\b[A-Z]+(?:-[A-Z0-9]+){1,3}\\b",
      authorNamePattern,
    ]
      .filter(Boolean)
      .join("|"),
    "gi",
  );
}

function validateTranslationOutput(
  text: string,
  source: string,
  blockId: string,
  allowTokens: boolean,
): void {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error(`Empty translation output for ${blockId}.`);
  }
  if (isPromptLeakText(trimmed)) {
    throw new Error(`Prompt leak or empty-input reply detected in ${blockId}.`);
  }
  if (!allowTokens && hasTokenResidue(trimmed)) {
    throw new Error(`Unrestored placeholder token detected in ${blockId}.`);
  }
  if (/```(?:mermaid|html|xml)?/i.test(trimmed) || /<\s*\/?\s*(?:html|table|tr|td|th)\b/i.test(trimmed)) {
    throw new Error(`Markup leakage detected in ${blockId}.`);
  }
  if (isCoreTermMistranslated(trimmed)) {
    throw new Error(`Core TMI terminology was mistranslated in ${blockId}.`);
  }
  if (!allowTokens && needsChineseTranslation(source) && !isAdequateChineseTranslation(source, trimmed)) {
    throw new Error(
      `NOT_CHINESE_TRANSLATION: ${formatChineseAdequacyFailure(source, trimmed)} (${blockId})`,
    );
  }
  if (trimmed.includes(source) && trimmed.length > source.length * 1.8) {
    throw new Error(`Translation output echoed the prompt/source in ${blockId}.`);
  }
}

function sanitizeTranslationOutput(
  text: string,
  source: string,
  qaReport?: CNWordQAReport,
): string {
  let output = text
    .replace(/🔤/g, "")
    .replace(/<\/?(details|summary)>/gi, "")
    .replace(/(?:```|~~~)(?:mermaid|markdown|html)?/gi, "")
    .replace(/<\/?sourceText>/gi, "")
    .trim();
  const leakMarkers = [
    "Context from the academic paper:",
    "Text to translate:",
    "学术论文上下文",
    "待翻译文本",
  ];
  for (const marker of leakMarkers) {
    const index = output.indexOf(marker);
    if (index >= 0) {
      qaReport && (qaReport.stats.tokensRemoved += 1);
      output = output.slice(index + marker.length).trim();
    }
  }
  if (output.includes(source) && output.length > source.length * 1.5) {
    output = output.replace(source, "").trim();
  }
  return postprocessAcademicText(output);
}

function looksLikeAuthorMetadata(text: string): boolean {
  return (
    /(?:^|,)\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}(?:,|$)/.test(text) ||
    /\b(?:correspondence|author|affiliation|email|通讯作者|作者)\b/i.test(text)
  );
}

function isTokenOnlyText(text: string): boolean {
  const withoutTokens = text
    .replace(new RegExp(`${PLACEHOLDER_PREFIX}\\d+__`, "g"), "")
    .replace(/[|\s_\-—–=<>()[\]{}.,;:，。；：/\\]+/g, "")
    .trim();
  return withoutTokens.length === 0;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sampleText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

async function delay(ms: number): Promise<void> {
  const zoteroPromise = (globalThis as any).Zotero?.Promise;
  if (zoteroPromise?.delay) {
    await zoteroPromise.delay(ms);
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function isReferenceHeading(text: string): boolean {
  return /^#{1,6}\s*(references|参考文献)\s*$/i.test(text.trim());
}

function isFooterArtifactLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    /^check\s+for\s+updates$/i.test(trimmed) ||
    /^oi\.org\/10\./i.test(trimmed) ||
    /^https?:\/\/doi\.org\/10\./i.test(trimmed) ||
    /^doi:\s*10\./i.test(trimmed) ||
    /^PLOS\s+ONE\s*\|/i.test(trimmed)
  );
}

function postprocessAcademicText(text: string): string {
  return applyFixedTerminology(text)
    .replace(/🔤/g, "")
    .replace(/\babc\b\s*/gi, "")
    .replace(/肿瘤微环境免疫(?:评分|特征|指数)\s*[（(]\s*TMI\s*[）)]/g, "肿瘤转移相关指数（TMI）")
    .replace(/\bTMI\s*(?:评分|特征)\b/g, "TMI")
    .replace(/定时器(?=\s*数据库|\s*分析|\s*结果|\s*显示|[，。,；;])/g, "TIMER")
    .replace(/链接组学/g, "LinkedOmics")
    .replace(/Linkedomics/g, "LinkedOmics")
    .replace(/癌症基因组图谱/g, "TCGA")
    .replace(/王大连|大勇·王|大勇\s*王/g, "Dayong Wang")
    .replace(/小陈/g, "Xiao Chen")
    .replace(/闵海聂/g, "Minhai Nie")
    .replace(/徐谦\s*刘/g, "Xuqian Liu")
    .replace(/P\s*\{\s*<\s*}\s*0\s*\.\s*0\s*5/g, "P < 0.05")
    .replace(/FC\s*\{\s*≥\s*}\s*2/g, "FC ≥ 2")
    .replace(/前\s*10\s*%/g, "前 10%")
    .replace(/组间\s*Transformer/g, "组学间 Transformer")
    .replace(/样本间图\s*Transformer/g, "样本间图 Transformer")
    .replace(/多组学生存分析/g, "多组学数据生存分析")
    .replace(/接收日期/g, "接受日期")
    .replace(/数据策管/g, "数据整理")
    .replace(/\bsingle[-‑–—]cell\b/gi, "单细胞")
    .replace(/\bsingle\s+cell\b/gi, "单细胞")
    .replace(/\bcell-by-gene\b/gi, "细胞-基因")
    .replace(/\bmulti-omics?\b/gi, "多组学")
    .replace(/\bmulti-omic\b/gi, "多组学")
    .replace(/\bmulti-batch\b/gi, "多批次")
    .replace(/\blarge-scale\b/gi, "大规模")
    .replace(/\bbroad-scale\b/gi, "大规模")
    .replace(/\bself-attention\b/gi, "自注意力")
    .replace(/\bcell type annotation\b/gi, "细胞类型注释")
    .replace(/\bbatch correction\b/gi, "批次校正")
    .replace(/x_j\s*表示第 i/g, "x_i 表示第 i")
    .replace(/O_j\s*表示/g, "O_i 表示")
    .replace(/Δ_j\s*表示/g, "Δ_i 表示");
}

function translateMetadataLine(line: string): string | null {
  const trimmed = line.trim();
  const leading = line.match(/^\s*/)?.[0] || "";
  const received = trimmed.match(/^Received\s*:\s*(.+)$/i);
  if (received) {
    return `${leading}收稿日期：${received[1]}`;
  }
  const accepted = trimmed.match(/^Accepted\s*:\s*(.+)$/i);
  if (accepted) {
    return `${leading}接受日期：${accepted[1]}`;
  }
  const published = trimmed.match(/^Published\s+online\s*:\s*(.+)$/i);
  if (published) {
    return `${leading}在线发表日期：${published[1]}`;
  }
  return null;
}

function cleanPlaceholderLine(line: string): string {
  return line
    .replace(/🔤/g, "")
    .replace(/^\s*abc\s*$/i, "")
    .replace(/^\s*\/?\s*abc\s*\/?\s*/i, "")
    .trimEnd();
}

function isPlaceholderOnlyLine(line: string): boolean {
  return /^(?:\s|\/|abc|🔤)*$/i.test(line);
}

function isFigureCaption(text: string): boolean {
  return /^(?:#{1,6}\s*)?(fig(?:ure)?\.?|图)\s*\d+/i.test(text.trim());
}

function isTableCaption(text: string): boolean {
  return /^(?:#{1,6}\s*)?(table|表)\s*\d+/i.test(text.trim());
}

function looksLikePseudoFigureTable(text: string): boolean {
  if (isTableCaption(text)) {
    return false;
  }
  const cells = extractTableCells(text);
  if (cells.length < 4) {
    return false;
  }
  const compact = cells.map((cell) => cell.replace(/\s+/g, ""));
  const shortRatio =
    compact.filter((cell) => cell.length > 0 && cell.length <= 12).length /
    Math.max(1, compact.length);
  const numericRatio =
    compact.filter((cell) => /^[-+]?\d+(?:\.\d+)?%?$/.test(cell)).length /
    Math.max(1, compact.length);
  const figureTerms = compact.filter((cell) =>
    /^(MMP\d{1,2}|Stage|阶段|value|数值|Low|High|低|高|Group|组|Normal|Tumou?r|癌|C\d+)$/.test(cell),
  ).length;
  return shortRatio > 0.75 && (numericRatio > 0.35 || figureTerms >= 2);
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
