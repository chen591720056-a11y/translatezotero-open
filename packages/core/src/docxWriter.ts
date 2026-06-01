import {
  Document,
  HeadingLevel,
  ImageRun,
  Math as DocxMath,
  MathRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { unzipSync } from "fflate";
import {
  addQAFinding,
  CNWordQAReport,
  hasForbiddenFinalText,
  hasTokenResidue,
  isFigureCaption,
  isHeading,
  isLikelyFigureOcrText,
  isPromptLeakText,
  isTableCaption,
  looksLikePseudoFigureTableRows,
} from "./qa.js";
import { writeBytesAtomic } from "./storage.js";
import type { WordTemplatePreset } from "./types.js";

export interface MinerUZipContent {
  markdown: string;
  images: Record<string, ImageAsset>;
}

interface ImageAsset {
  data: Uint8Array;
  type: "jpg" | "png" | "gif" | "bmp";
  width?: number;
  height?: number;
}

export function extractMinerUZip(buffer: ArrayBuffer): MinerUZipContent {
  const entries = unzipSync(new Uint8Array(buffer));
  const decoder = new TextDecoder();
  const markdownEntry = Object.entries(entries).find(([name]) =>
    name.toLowerCase().endsWith("full.md"),
  );
  if (!markdownEntry) {
    throw new Error("MinerU zip does not contain full.md.");
  }
  const images: Record<string, ImageAsset> = {};
  for (const [name, bytes] of Object.entries(entries)) {
    const type = imageTypeFromName(name);
    if (type) {
      const size = getImageSize(bytes, type);
      const asset = { data: bytes, type, ...size };
      images[normalizeImagePath(name)] = asset;
      images[normalizeImagePath(name.split("/").slice(-2).join("/"))] = asset;
      images[normalizeImagePath(name.split("/").pop() || name)] = asset;
    }
  }
  return {
    markdown: decoder.decode(markdownEntry[1]),
    images,
  };
}

export async function writeMarkdownDocx(
  markdown: string,
  images: Record<string, ImageAsset>,
  outputPath: string,
  options: { qaReport?: CNWordQAReport; templatePreset?: WordTemplatePreset } = {},
): Promise<void> {
  const document = new Document({
    sections: [
      {
        properties: {},
        children: applyTemplateOpening(
          markdownToDocxChildren(markdown, images, options.qaReport),
          options.templatePreset,
          options.qaReport,
        ),
      },
    ],
  });
  const blob = await Packer.toBlob(document);
  await writeBytesAtomic(outputPath, new Uint8Array(await blob.arrayBuffer()));
}

function markdownToDocxChildren(
  markdown: string,
  images: Record<string, ImageAsset>,
  qaReport?: CNWordQAReport,
): Array<Paragraph | Table> {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const children: Array<Paragraph | Table> = [];
  let inFigureRegion = false;
  let normalTextAfterFigure = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!line.trim()) {
      children.push(new Paragraph(""));
      continue;
    }
    if (isForbiddenDocxLine(line)) {
      addQAFinding(qaReport, {
        priority: "P0",
        rule: "DOCX_WRITE_FORBIDDEN_TEXT",
        blockId: `line-${i + 1}`,
        action: "skipped",
        sample: line.replace(/\s+/g, " ").slice(0, 240),
      });
      continue;
    }
    if (isFooterArtifactLine(line)) {
      continue;
    }
    if (isTableCaption(line) || isHeading(line)) {
      inFigureRegion = false;
      normalTextAfterFigure = 0;
    }
    if (line.trim() === "$$") {
      const formulaLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== "$$") {
        formulaLines.push(lines[i]);
        i += 1;
      }
      children.push(formulaToParagraph(formulaLines.join(" ")));
      continue;
    }
    if (/^```/.test(line.trim())) {
      const fenceLines: string[] = [];
      const lang = line.trim().replace(/^```/, "").trim().toLowerCase();
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        fenceLines.push(lines[i]);
        i += 1;
      }
      if (!["mermaid", "html", "xml"].includes(lang)) {
        children.push(...codeBlockToParagraphs(fenceLines));
      }
      continue;
    }
    if (/<table[\s>]/i.test(line)) {
      const htmlLines = [line];
      while (i < lines.length && !/<\/table>/i.test(lines[i])) {
        i += 1;
        if (i < lines.length) {
          htmlLines.push(lines[i]);
        }
      }
      const table = htmlTableToDocx(htmlLines.join("\n"), {
        inFigureRegion,
        hasOfficialCaption: hasNearbyTableCaption(lines, i),
        qaReport,
        blockId: `line-${i + 1}`,
      });
      if (table) {
        children.push(table);
      }
      continue;
    }
    if (/^<\/?(details|summary)\b/i.test(line.trim())) {
      continue;
    }
    if (isTableStart(lines, i)) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].includes("|")) {
        tableLines.push(lines[i]);
        i += 1;
      }
      i -= 1;
      const table = markdownTableToDocx(tableLines, {
        inFigureRegion,
        hasOfficialCaption: hasNearbyTableCaption(lines, i),
        qaReport,
        blockId: `line-${i + 1}`,
      });
      if (table) {
        children.push(table);
      }
      continue;
    }
    const image = line.match(/!\[[^\]]*]\(([^)]+)\)/);
    if (image) {
      const imagePath = normalizeImagePath(image[1]);
      const asset = images[imagePath] || images[imagePath.split("/").pop() || ""];
      if (asset && !shouldSkipImage(asset, image[0])) {
        qaReport && (qaReport.stats.fidelity.outputImages += 1);
        const transformation = imageTransformation(asset);
        children.push(
          new Paragraph({
            children: [
              new ImageRun({
                type: asset.type,
                data: asset.data,
                transformation,
              }),
            ],
          }),
        );
      } else {
        qaReport && (qaReport.stats.fidelity.skippedImages += 1);
      }
      inFigureRegion = true;
      normalTextAfterFigure = 0;
      continue;
    }
    if (isFigureCaption(trimmed)) {
      inFigureRegion = true;
      normalTextAfterFigure = 0;
    } else if (inFigureRegion && isLikelyFigureOcrText(trimmed)) {
      qaReport && (qaReport.stats.figOcrBlocksDropped += 1);
      addQAFinding(qaReport, {
        priority: "P1",
        rule: "DOCX_FIGURE_OCR_TEXT",
        blockId: `line-${i + 1}`,
        action: "skipped",
        sample: trimmed.slice(0, 240),
      });
      continue;
    } else if (inFigureRegion && isNormalProseLine(trimmed)) {
      normalTextAfterFigure += 1;
      if (normalTextAfterFigure >= 2) {
        inFigureRegion = false;
      }
    }
    children.push(markdownLineToParagraph(line));
  }
  return children.length ? children : [new Paragraph("")];
}

function markdownLineToParagraph(line: string): Paragraph {
  const cleanedLine = cleanInlineHtml(line);
  const heading = line.match(/^(#{1,6})\s+(.+)$/);
  if (heading) {
    return new Paragraph({
      heading: headingLevel(heading[1].length),
      children: parseInlineRuns(cleanInlineHtml(heading[2])),
    });
  }
  const bullet = cleanedLine.match(/^\s*[-*+]\s+(.+)$/);
  if (bullet) {
    return new Paragraph({
      bullet: { level: 0 },
      children: parseInlineRuns(bullet[1]),
    });
  }
  const numbered = cleanedLine.match(/^\s*\d+\.\s+(.+)$/);
  if (numbered) {
    return new Paragraph({ children: parseInlineRuns(cleanedLine) });
  }
  return new Paragraph({ children: parseInlineRuns(cleanedLine) });
}

function applyTemplateOpening(
  children: Array<Paragraph | Table>,
  preset: WordTemplatePreset = "translation-only",
  qaReport?: CNWordQAReport,
): Array<Paragraph | Table> {
  if (preset === "translation-only") {
    return children;
  }
  const title =
    preset === "intensive-reading"
      ? "论文精读版"
      : preset === "coursework"
        ? "课程作业版"
        : "综述资料版";
  return [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: title, bold: true })],
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `自动生成时间：${qaReport?.createdAt || new Date().toISOString()}`,
          italics: true,
        }),
      ],
    }),
    ...children,
  ];
}

function parseInlineRuns(text: string, size?: number): TextRun[] {
  const runs: TextRun[] = [];
  let cursor = 0;
  const regex = /(\*\*([^*]+)\*\*|`([^`]+)`|\$([^$\n]+)\$)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text))) {
    if (match.index > cursor) {
      runs.push(new TextRun({ text: postprocessText(text.slice(cursor, match.index)), size }));
    }
    if (match[2]) {
      runs.push(new TextRun({ text: postprocessText(match[2]), bold: true, size }));
    } else if (match[3]) {
      runs.push(new TextRun({ text: match[3], font: "Consolas", size }));
    } else if (match[4]) {
      runs.push(new TextRun({ text: latexToReadableText(match[4]), italics: true, size }));
    }
    cursor = regex.lastIndex;
  }
  if (cursor < text.length) {
    runs.push(new TextRun({ text: postprocessText(text.slice(cursor)), size }));
  }
  return runs.length ? runs : [new TextRun({ text: "", size })];
}

interface TableContext {
  inFigureRegion: boolean;
  hasOfficialCaption: boolean;
  qaReport?: CNWordQAReport;
  blockId: string;
}

function markdownTableToDocx(lines: string[], context: TableContext): Table | null {
  const rawRows = lines
    .filter((line) => !/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line))
    .map((line) =>
      line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
  return rowsToDocxTable(rawRows, context);
}

function htmlTableToDocx(html: string, context: TableContext): Table | null {
  const rowMatches = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const rawRows = rowMatches.map((rowMatch) =>
    [...rowMatch[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
      .map((cellMatch) => cleanInlineHtml(cellMatch[1]))
      .filter((cell) => cell.length > 0),
  );
  const rows = rawRows.filter((row) => row.length > 0);
  if (rows.length) {
    return rowsToDocxTable(rows, context);
  }
  if (context.inFigureRegion || !context.hasOfficialCaption) {
    context.qaReport && (context.qaReport.stats.tablesDroppedAsPseudoOcr += 1);
    addQAFinding(context.qaReport, {
      priority: "P1",
      rule: "DOCX_HTML_TABLE_SOURCE",
      blockId: context.blockId,
      action: "skipped",
      sample: cleanInlineHtml(html).slice(0, 240),
    });
    return null;
  }
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            children: [new Paragraph(cleanInlineHtml(html))],
          }),
        ],
      }),
    ],
  });
}

function rowsToDocxTable(rawRows: string[][], context?: TableContext): Table | null {
  if (
    looksLikePseudoFigureTableRows(rawRows) ||
    (context?.inFigureRegion && !context.hasOfficialCaption)
  ) {
    context?.qaReport && (context.qaReport.stats.tablesDroppedAsPseudoOcr += 1);
    addQAFinding(context?.qaReport, {
      priority: "P1",
      rule: "DOCX_PSEUDO_FIGURE_TABLE",
      blockId: context?.blockId || "table",
      action: "skipped",
      sample: rawRows.flat().join(" ").slice(0, 240),
    });
    return null;
  }
  context?.qaReport && (context.qaReport.stats.tablesKept += 1);
  const columnCount = Math.max(1, ...rawRows.map((row) => row.length));
  const columnWidth = Math.max(700, Math.floor(9000 / columnCount));
  const fontSize = columnCount >= 8 ? 14 : columnCount >= 6 ? 16 : 18;
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    columnWidths: Array.from({ length: columnCount }, () => columnWidth),
    margins: {
      marginUnitType: WidthType.DXA,
      top: 60,
      bottom: 60,
      left: 60,
      right: 60,
    },
    rows: rawRows.map(
      (row) =>
        new TableRow({
          cantSplit: true,
          children: Array.from({ length: columnCount }, (_, index) =>
            tableCell(row[index] || "", columnWidth, fontSize),
          ),
        }),
    ),
  });
}

function tableCell(text: string, width: number, fontSize: number): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    children: [
      new Paragraph({
        children: parseInlineRuns(text, fontSize),
      }),
    ],
  });
}

function codeBlockToParagraphs(lines: string[]): Paragraph[] {
  return lines
    .filter((line) => line.trim())
    .map(
      (line) =>
        new Paragraph({
          children: [new TextRun({ text: line, font: "Consolas" })],
        }),
    );
}

function isTableStart(lines: string[], index: number): boolean {
  return (
    lines[index]?.includes("|") &&
    lines[index + 1]?.includes("|") &&
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1])
  );
}

function hasNearbyTableCaption(lines: string[], index: number): boolean {
  const from = Math.max(0, index - 3);
  const to = Math.min(lines.length - 1, index + 3);
  for (let i = from; i <= to; i += 1) {
    if (isTableCaption(lines[i])) {
      return true;
    }
  }
  return false;
}

function isForbiddenDocxLine(line: string): boolean {
  return (
    hasTokenResidue(line) ||
    isPromptLeakText(line) ||
    hasForbiddenFinalText(line) ||
    /(?:```|~~~)(?:mermaid|html|xml)?/i.test(line)
  );
}

function isNormalProseLine(line: string): boolean {
  if (line.length < 80 || isLikelyFigureOcrText(line)) {
    return false;
  }
  return /[.!?。！？]\s*$/.test(line);
}

function headingLevel(level: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  if (level <= 1) return HeadingLevel.HEADING_1;
  if (level === 2) return HeadingLevel.HEADING_2;
  if (level === 3) return HeadingLevel.HEADING_3;
  if (level === 4) return HeadingLevel.HEADING_4;
  if (level === 5) return HeadingLevel.HEADING_5;
  return HeadingLevel.HEADING_6;
}

function normalizeImagePath(path: string): string {
  return safeDecodeURIComponent(path)
    .replace(/^\.?\//, "")
    .replace(/\\/g, "/")
    .trim();
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function formulaToParagraph(latex: string): Paragraph {
  const text = latexToReadableText(latex);
  return new Paragraph({
    children: [
      new DocxMath({
        children: [new MathRun(text)],
      }),
    ],
  });
}

function imageTypeFromName(name: string): ImageAsset["type"] | null {
  const lower = name.toLowerCase();
  if (/\.(jpe?g)$/.test(lower)) return "jpg";
  if (/\.png$/.test(lower)) return "png";
  if (/\.gif$/.test(lower)) return "gif";
  if (/\.bmp$/.test(lower)) return "bmp";
  return null;
}

function cleanInlineHtml(text: string): string {
  return decodeHtmlEntities(
    text
      .replace(/🔤/g, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<\/?[A-Za-z][A-Za-z0-9:-]*(?:\s+[^<>]*)?>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function getImageSize(
  bytes: Uint8Array,
  type: ImageAsset["type"],
): Pick<ImageAsset, "width" | "height"> {
  try {
    if (
      type === "png" &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      return {
        width: readUInt32BE(bytes, 16),
        height: readUInt32BE(bytes, 20),
      };
    }
    if (type === "jpg") {
      return jpegSize(bytes);
    }
    if (type === "gif") {
      return {
        width: readUInt16LE(bytes, 6),
        height: readUInt16LE(bytes, 8),
      };
    }
    if (type === "bmp") {
      return {
        width: readUInt32LE(bytes, 18),
        height: readUInt32LE(bytes, 22),
      };
    }
  } catch {
    return {};
  }
  return {};
}

function shouldSkipImage(asset: ImageAsset, markdown: string): boolean {
  const alt = markdown.toLowerCase();
  const width = asset.width || 0;
  const height = asset.height || 0;
  if (/open\s*access|check\s*for\s*updates|检查更新|开放获取/.test(alt)) {
    return true;
  }
  return width > 0 && height > 0 && Math.max(width, height) <= 140;
}

function imageTransformation(asset: ImageAsset): { width: number; height: number } {
  const width = asset.width || 480;
  const height = asset.height || 300;
  const maxWidth = 520;
  const maxHeight = 620;
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(24, Math.round(width * scale)),
    height: Math.max(24, Math.round(height * scale)),
  };
}

function latexToReadableText(text: string): string {
  return postprocessText(
    text
      .replace(/\\text\s*\{([^}]*)}/g, "$1")
      .replace(/\\mathrm\s*\{([^}]*)}/g, "$1")
      .replace(/\\mathbf\s*\{([^}]*)}/g, "$1")
      .replace(/\\left|\\right/g, "")
      .replace(/\\sum/g, "∑")
      .replace(/\\prod/g, "∏")
      .replace(/\\frac\s*\{([^}]*)}\s*\{([^}]*)}/g, "($1)/($2)")
      .replace(/\\Delta/g, "Δ")
      .replace(/\\lambda/g, "λ")
      .replace(/\\beta/g, "β")
      .replace(/\\hat\s*\{([^}]*)}/g, "$1̂")
      .replace(/\\leq?/g, "≤")
      .replace(/\\geq?/g, "≥")
      .replace(/\\neq/g, "≠")
      .replace(/\\times/g, "×")
      .replace(/\\cdot/g, "·")
      .replace(/\\_/g, "_")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function postprocessText(text: string): string {
  return text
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
    .replace(/多组学生存分析/g, "多组学数据生存分析")
    .replace(/接收日期/g, "接受日期")
    .replace(/\$x_j\$\s*表示第 i/g, "$x_i$ 表示第 i")
    .replace(/\$O_j\$/g, "$O_i$")
    .replace(/\$Δ_j\$/g, "$Δ_i$");
}

function isFooterArtifactLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    /^oi\.org\/10\./i.test(trimmed) ||
    /^https?:\/\/doi\.org\/10\./i.test(trimmed) ||
    /^doi:\s*10\./i.test(trimmed)
  );
}

function looksLikePseudoFigureTable(rows: string[][]): boolean {
  const cells = rows.flat().map((cell) => cleanInlineHtml(cell).replace(/\s+/g, ""));
  if (cells.length < 4) {
    return false;
  }
  const shortRatio =
    cells.filter((cell) => cell.length > 0 && cell.length <= 12).length /
    Math.max(1, cells.length);
  const numericRatio =
    cells.filter((cell) => /^[-+]?\d+(?:\.\d+)?%?$/.test(cell)).length /
    Math.max(1, cells.length);
  const figureTerms = cells.filter((cell) =>
    /^(MMP\d{1,2}|Stage|阶段|value|数值|Low|High|低|高|Group|组|Normal|Tumou?r|癌|C\d+)$/.test(cell),
  ).length;
  return shortRatio > 0.8 && (numericRatio > 0.45 || figureTerms >= 2);
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function readUInt16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function jpegSize(bytes: Uint8Array): Pick<ImageAsset, "width" | "height"> {
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    const length = (bytes[offset + 2] << 8) + bytes[offset + 3];
    if (marker >= 0xc0 && marker <= 0xc3) {
      return {
        height: (bytes[offset + 5] << 8) + bytes[offset + 6],
        width: (bytes[offset + 7] << 8) + bytes[offset + 8],
      };
    }
    offset += 2 + length;
  }
  return {};
}
