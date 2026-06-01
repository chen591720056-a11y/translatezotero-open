import {
  addQAFinding,
  applyFixedTerminology,
  CNWORD_DEBUG_MODE,
  CNWordQAReport,
  hasTokenResidue,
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
} from "./qa";

type TranslateText = (text: string) => Promise<string>;

type MarkdownBlock =
  | { type: "verbatim"; text: string }
  | { type: "table"; text: string }
  | { type: "html"; text: string }
  | { type: "text"; text: string };

const PLACEHOLDER_PREFIX = "__TZCNWORD_TOKEN_";
const MAX_MERGED_TEXT_LENGTH = 1800;

export async function translateMarkdownToChinese(
  markdown: string,
  translateText: TranslateText,
  onProgress?: (message: string) => void,
  qaReport?: CNWordQAReport,
): Promise<string> {
  const blocks = mergeTextBlocks(
    prepareBlocksForTranslation(splitMarkdownBlocks(cleanMinerUMarkdown(markdown)), qaReport),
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
        await translateWithFallback(block.text, `block-${index}`, qaReport, () =>
          translateMarkdownTable(block.text, translateText, qaReport, `block-${index}`),
        ),
      );
    } else {
      translated.push(
        await translateWithFallback(block.text, `block-${index}`, qaReport, () =>
          translateMarkdownTextBlock(block.text, translateText, qaReport, `block-${index}`),
        ),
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

    if (isTableCaptionBlock(text) || isHeading(text)) {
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

    prepared.push(block);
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
    const match = line.match(/^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)+)(.+)$/);
    const prefix = match?.[1] || "";
    const body = match?.[2] || line;
    if (isEmptyOrStructuralBlock(body) || isFormulaLikeText(body)) {
      qaReport && isFormulaLikeText(body) && (qaReport.stats.formulasProtected += 1);
      translated.push(line);
      continue;
    }
    translated.push(
      prefix + (await translateProtected(body, translateText, qaReport, blockId)),
    );
  }
  return translated.join("\n");
}

async function translateMarkdownTable(
  block: string,
  translateText: TranslateText,
  qaReport?: CNWordQAReport,
  blockId = "table",
): Promise<string> {
  const lines = block.split("\n");
  const translated: string[] = [];
  for (const line of lines) {
    if (isTableSeparator(line)) {
      translated.push(line);
      continue;
    }
    const cells = splitTableRow(line);
    const nextCells: string[] = [];
    for (const cell of cells) {
      const trimmed = cell.trim();
      nextCells.push(
        trimmed && !isFormulaLikeText(trimmed)
          ? await translateProtected(trimmed, translateText, qaReport, blockId)
          : cell,
      );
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
): Promise<string> {
  const protectedValues: string[] = [];
  const sourceText = applyFixedTerminology(text);
  if (isPromptLeakText(sourceText)) {
    throw new Error("Source block looks like a prompt leak or empty-input reply.");
  }
  const protectedText = sourceText.replace(
    protectedPatternForText(sourceText),
    (value) => {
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
  let translated = await translateText(protectedText);
  translated = sanitizeTranslationOutput(translated, protectedText, qaReport);
  validateTranslationOutput(translated, protectedText, blockId, true);
  validateProtectedTokensPreserved(translated, protectedValues.length, blockId);
  protectedValues.forEach((value, i) => {
    translated = translated.replaceAll(`${PLACEHOLDER_PREFIX}${i}__`, value);
  });
  validateTranslationOutput(translated, sourceText, blockId, false);
  return translated.trim();
}

function validateProtectedTokensPreserved(
  text: string,
  tokenCount: number,
  blockId: string,
): void {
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
      addQAFinding(qaReport, {
        priority: "P1",
        rule: "TRANSLATION_BLOCK_FAILED",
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
    .replace(/x_j\s*表示第 i/g, "x_i 表示第 i")
    .replace(/O_j\s*表示/g, "O_i 表示")
    .replace(/Δ_j\s*表示/g, "Δ_i 表示");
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
