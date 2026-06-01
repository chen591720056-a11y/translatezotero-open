import { basename } from "node:path";
import type {
  BorrowableWritingPattern,
  EvidenceSnippet,
  InnovationScore,
  PaperWaterinessAssessment,
  ReadingReport,
  ReportSectionKey,
  ReportTopic,
  ReproductionAssessment,
  ScoreDimension,
} from "./types.js";

interface ParsedLine {
  text: string;
  heading: string;
  lineNumber: number;
}

interface ReportBuildInput {
  sourceFile: string;
  markdown: string;
  translatedMarkdown?: string;
  title?: string;
  createdAt?: string;
}

type TopicKey =
  | "researchQuestion"
  | "data"
  | "methods"
  | "models"
  | "results"
  | "innovations"
  | "limitations"
  | "reproducibility";

const SECTION_RULES: Record<ReportSectionKey, RegExp[]> = {
  coreQuestion: [
    /aim|objective|purpose|question|hypothes|problem|motivat/i,
    /目的|问题|假设|动机|旨在|关注/,
  ],
  data: [
    /data|dataset|cohort|sample|database|corpus|benchmark|participant/i,
    /数据|样本|队列|数据库|语料|基准|受试者/,
  ],
  method: [
    /method|approach|pipeline|procedure|framework|experiment|analysis/i,
    /方法|流程|步骤|框架|实验|分析/,
  ],
  model: [
    /model|algorithm|network|regression|transformer|classifier|embedding|simulation/i,
    /模型|算法|网络|回归|分类器|嵌入|仿真/,
  ],
  results: [
    /result|finding|performance|accuracy|auc|f1|significant|outperform|improv/i,
    /结果|发现|性能|准确|显著|提升|优于/,
  ],
  innovations: [
    /novel|first|new|propos|contribution|innov|original|advance/i,
    /创新|首次|提出|新型|贡献|改进|原创/,
  ],
  limitations: [
    /limitation|bias|future work|uncertain|small sample|threat|weakness/i,
    /局限|偏倚|不足|未来工作|不确定|样本量|威胁/,
  ],
  reproducibility: [
    /code|available|repository|github|parameter|reproduc|supplement|implementation/i,
    /代码|仓库|参数|复现|补充|实现|开源/,
  ],
};

const TOPIC_TO_SECTION: Record<TopicKey, ReportSectionKey> = {
  researchQuestion: "coreQuestion",
  data: "data",
  methods: "method",
  models: "model",
  results: "results",
  innovations: "innovations",
  limitations: "limitations",
  reproducibility: "reproducibility",
};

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
  "into",
  "using",
  "used",
  "paper",
  "study",
  "研究",
  "本文",
  "结果",
  "方法",
  "数据",
]);

export function buildReadingReportV2(input: ReportBuildInput): ReadingReport {
  const markdown = sanitizeForLocalArtifacts(input.translatedMarkdown || input.markdown);
  const sourceMarkdown = sanitizeForLocalArtifacts(input.markdown);
  const lines = parseMarkdownLines(markdown);
  const fallbackLines = parseMarkdownLines(sourceMarkdown);
  const title = sanitizePlainText(
    input.title || detectTitle(lines) || detectTitle(fallbackLines) || basename(input.sourceFile),
  );
  const sections = buildLegacySections(lines, fallbackLines);
  const researchQuestion = buildTopic(input.sourceFile, title, "researchQuestion", lines, fallbackLines);
  const data = buildTopic(input.sourceFile, title, "data", lines, fallbackLines);
  const methods = buildTopic(input.sourceFile, title, "methods", lines, fallbackLines);
  const models = buildTopic(input.sourceFile, title, "models", lines, fallbackLines);
  const results = buildTopic(input.sourceFile, title, "results", lines, fallbackLines);
  const innovations = buildTopic(input.sourceFile, title, "innovations", lines, fallbackLines);
  const limitations = buildTopic(input.sourceFile, title, "limitations", lines, fallbackLines);
  const reproducibility = buildTopic(input.sourceFile, title, "reproducibility", lines, fallbackLines);
  const reproduction = assessReproduction(sourceMarkdown, markdown);
  const innovationScore = scoreInnovation(sourceMarkdown, markdown);
  const wateriness = detectPaperWateriness(sourceMarkdown, markdown);
  const summary = buildSummary({
    title,
    researchQuestion,
    data,
    methods,
    models,
    results,
    innovations,
    limitations,
    reproducibility,
  });

  return {
    version: "cn-paper-studio-report-v2",
    sourceFile: input.sourceFile,
    title,
    createdAt: input.createdAt || new Date().toISOString(),
    summary,
    researchQuestion,
    data,
    methods,
    models,
    results,
    innovations,
    limitations,
    reproducibility,
    reproduction,
    methodFlowchartMermaid: buildMethodFlowchartMermaid({
      researchQuestion,
      data,
      methods,
      models,
      results,
    }),
    innovationScore,
    wateriness,
    writingPatterns: extractBorrowableWritingPatterns(markdown, sourceMarkdown, input.sourceFile, title),
    sections,
  };
}

export function buildMethodFlowchartMermaid(topics: {
  researchQuestion: ReportTopic;
  data: ReportTopic;
  methods: ReportTopic;
  models: ReportTopic;
  results: ReportTopic;
}): string {
  const steps = [
    topicLabel("研究问题", topics.researchQuestion.summary),
    topicLabel("数据/样本", topics.data.summary),
    topicLabel("处理与方法", topics.methods.summary),
    topicLabel("模型/算法", topics.models.summary),
    topicLabel("评估与结果", topics.results.summary),
    "结论与应用",
  ].map((step) => mermaidLabel(step));
  return [
    "flowchart TD",
    `  A["${steps[0]}"] --> B["${steps[1]}"]`,
    `  B --> C["${steps[2]}"]`,
    `  C --> D["${steps[3]}"]`,
    `  D --> E["${steps[4]}"]`,
    `  E --> F["${steps[5]}"]`,
  ].join("\n");
}

export function scoreInnovation(sourceMarkdown: string, translatedMarkdown = sourceMarkdown): InnovationScore {
  const text = `${sourceMarkdown}\n${translatedMarkdown}`;
  const novelty = scoreDimension(text, {
    positive: [/novel|first|new|propos|original|创新|首次|提出|新型|原创/gi],
    negative: [/incremental|minor|简单|常规|已有/gi],
    label: "新颖性",
  });
  const methodologicalRigor = scoreDimension(text, {
    positive: [/baseline|ablation|cross[-\s]?validation|external validation|statistical|对照|消融|交叉验证|外部验证|统计/gi],
    negative: [/without validation|未验证|缺乏验证|no baseline/gi],
    label: "方法严谨性",
  });
  const empiricalSupport = scoreDimension(text, {
    positive: [/\bauc\b|\bf1\b|accuracy|precision|recall|p\s*[<=>]|significant|提升|显著|准确|优于/gi],
    negative: [/qualitative only|仅定性|没有实验|no experiment/gi],
    label: "实证支持",
  });
  const practicalValue = scoreDimension(text, {
    positive: [/clinical|application|deploy|open[-\s]?source|repository|github|实践|应用|临床|开源|工具/gi],
    negative: [/toy|proof of concept only|概念验证/gi],
    label: "应用价值",
  });
  const score = clamp(
    Math.round(
      novelty.score * 0.32 +
        methodologicalRigor.score * 0.26 +
        empiricalSupport.score * 0.26 +
        practicalValue.score * 0.16,
    ),
    0,
    100,
  );
  return {
    score,
    level: score >= 85 ? "breakthrough" : score >= 68 ? "high" : score >= 42 ? "medium" : "low",
    dimensions: {
      novelty,
      methodologicalRigor,
      empiricalSupport,
      practicalValue,
    },
    signals: [
      ...novelty.signals,
      ...methodologicalRigor.signals,
      ...empiricalSupport.signals,
      ...practicalValue.signals,
    ].slice(0, 16),
  };
}

export function detectPaperWateriness(
  sourceMarkdown: string,
  translatedMarkdown = sourceMarkdown,
): PaperWaterinessAssessment {
  const text = `${sourceMarkdown}\n${translatedMarkdown}`;
  const metrics = countMatches(text, /\b(?:auc|accuracy|f1|precision|recall|p\s*[<=>]|ci|rmse|mae|r2)\b|准确|显著|提升|置信区间/gi);
  const methods = countMatches(text, /method|model|algorithm|dataset|baseline|ablation|方法|模型|算法|数据|对照|消融/gi);
  const vague = countMatches(text, /important|significant|effective|promising|robust|novel|显著|重要|有效|有前景|稳健|创新/gi);
  const overclaim = countMatches(text, /prove|guarantee|perfect|state[-\s]?of[-\s]?the[-\s]?art|证明了|完全|最佳|颠覆/gi);
  const limitation = countMatches(text, /limitation|future work|bias|局限|不足|未来工作|偏倚/gi);
  const dataAvailability = countMatches(text, /available|repository|github|dataset|supplement|可获得|仓库|开源|补充/gi);

  let score = 28;
  const signals: string[] = [];
  const warnings: string[] = [];
  if (vague > metrics * 2 + 8) {
    score += 22;
    warnings.push("形容性结论多于可核验指标，可能存在表达水分。");
    signals.push(`vague:${vague}`);
  }
  if (metrics < 3) {
    score += 18;
    warnings.push("量化指标较少，结果支撑不足。");
  } else {
    score -= 10;
    signals.push(`metrics:${metrics}`);
  }
  if (methods < 6) {
    score += 14;
    warnings.push("方法、数据或模型细节偏少。");
  } else {
    score -= 8;
    signals.push(`method-signals:${methods}`);
  }
  if (overclaim > 0) {
    score += Math.min(18, overclaim * 6);
    warnings.push("检测到绝对化或过度声称。");
  }
  if (limitation > 0) {
    score -= Math.min(12, limitation * 4);
    signals.push(`limitations:${limitation}`);
  }
  if (dataAvailability > 1) {
    score -= 8;
    signals.push(`availability:${dataAvailability}`);
  }
  const finalScore = clamp(Math.round(score), 0, 100);
  return {
    score: finalScore,
    level: finalScore >= 67 ? "high" : finalScore >= 38 ? "medium" : "low",
    signals,
    warnings: warnings.length ? warnings : ["未发现明显水分信号；仍建议人工核查实验设计和统计细节。"],
  };
}

export function assessReproduction(sourceMarkdown: string, translatedMarkdown = sourceMarkdown): ReproductionAssessment {
  const text = `${sourceMarkdown}\n${translatedMarkdown}`;
  const availableAssets: string[] = [];
  const missingAssets: string[] = [];
  const blockers: string[] = [];
  if (/github|repository|code available|source code|代码|仓库|开源/i.test(text)) {
    availableAssets.push("代码或仓库线索");
  } else {
    missingAssets.push("代码仓库");
  }
  if (/dataset|data available|geo|tcga|kaggle|zenodo|figshare|数据|数据库|补充数据/i.test(text)) {
    availableAssets.push("数据集或数据来源线索");
  } else {
    missingAssets.push("原始数据或数据访问说明");
  }
  if (/parameter|hyperparameter|setting|implementation detail|参数|超参数|实现细节/i.test(text)) {
    availableAssets.push("参数或实现细节");
  } else {
    missingAssets.push("关键参数与实现细节");
  }
  if (/external validation|cross[-\s]?validation|baseline|ablation|外部验证|交叉验证|对照|消融/i.test(text)) {
    availableAssets.push("验证设计线索");
  }
  if (/private|proprietary|不可公开|隐私|伦理|受限/i.test(text)) {
    blockers.push("数据可能受隐私、伦理或商业限制。");
  }
  if (/expensive|specialized equipment|GPU cluster|专用设备|大型集群|高成本/i.test(text)) {
    blockers.push("复现可能需要专用设备或较高算力成本。");
  }

  const feasibilityScore = clamp(30 + availableAssets.length * 16 - blockers.length * 14, 0, 100);
  const difficultySignals = countMatches(text, /deep learning|transformer|multi[-\s]?omics|simulation|large[-\s]?scale|prospective|多组学|深度学习|大规模|前瞻性|仿真/gi);
  const difficultyScore = clamp(35 + difficultySignals * 7 + blockers.length * 12 - availableAssets.length * 5, 0, 100);
  return {
    feasibilityScore,
    difficultyScore,
    difficultyLevel:
      difficultyScore >= 78 ? "very-hard" : difficultyScore >= 58 ? "hard" : difficultyScore >= 36 ? "moderate" : "easy",
    availableAssets,
    missingAssets,
    blockers,
  };
}

export function extractBorrowableWritingPatterns(
  markdown: string,
  sourceMarkdown = markdown,
  sourceFile = "",
  title = "",
): BorrowableWritingPattern[] {
  const parsed = parseMarkdownLines(`${markdown}\n${sourceMarkdown}`);
  const categories: Array<{
    category: BorrowableWritingPattern["category"];
    pattern: RegExp;
    label: string;
    template: string;
    caution?: string;
  }> = [
    {
      category: "research-gap",
      pattern: /however|although|despite|remain|limited|gap|然而|尽管|仍然|不足|空白/i,
      label: "先承认已有工作，再指出未解决缺口。",
      template: "尽管已有研究已经揭示了 A，但 B 仍缺乏系统解释，因此需要 C。",
    },
    {
      category: "objective",
      pattern: /we aim|this study aims|objective|we sought|旨在|本研究|目标/i,
      label: "用明确目标句收束研究问题。",
      template: "本研究旨在通过 A，回答 B，并为 C 提供依据。",
    },
    {
      category: "method",
      pattern: /we propose|we develop|we construct|using|based on|提出|构建|采用|基于/i,
      label: "用动作动词串起方法设计。",
      template: "我们首先 A，随后 B，最后通过 C 评估 D。",
    },
    {
      category: "result",
      pattern: /show|demonstrat|outperform|improv|significant|显示|表明|优于|提升|显著/i,
      label: "结果句同时给方向和证据。",
      template: "结果显示，相比 A，B 在 C 指标上提高了 D，说明 E。",
    },
    {
      category: "contribution",
      pattern: /contribution|novel|first|advance|创新|贡献|首次|推进/i,
      label: "贡献句突出新对象、新方法或新证据。",
      template: "本文的主要贡献在于 A，并通过 B 证明其对 C 的价值。",
    },
    {
      category: "limitation",
      pattern: /limitation|future work|bias|局限|不足|未来工作|偏倚/i,
      label: "局限句说明边界并给出下一步。",
      template: "本研究仍受 A 限制，后续可通过 B 进一步验证 C。",
      caution: "借鉴时保留边界条件，避免把局限改写成贡献。",
    },
  ];
  const used = new Set<string>();
  const patterns: BorrowableWritingPattern[] = [];
  for (const item of categories) {
    const line = parsed.find((candidate) => item.pattern.test(candidate.text) && candidate.text.length >= 28);
    if (!line) {
      continue;
    }
    const example = sanitizePlainText(line.text).slice(0, 360);
    if (used.has(`${item.category}:${example}`)) {
      continue;
    }
    used.add(`${item.category}:${example}`);
    patterns.push({
      id: `${item.category}-${patterns.length + 1}`,
      category: item.category,
      pattern: item.label,
      example,
      reusableTemplate: item.template,
      caution: item.caution || (title ? `请按《${title}》的研究语境改写，不要照搬原句。` : undefined),
    });
  }
  if (!patterns.length && sourceFile) {
    patterns.push({
      id: "method-1",
      category: "method",
      pattern: "按研究问题、数据、方法、验证、结论的顺序组织段落。",
      example: basename(sourceFile),
      reusableTemplate: "为回答 A，本文基于 B 构建 C，并通过 D 验证 E。",
      caution: "启发式未提取到高置信原句，模板仅作结构参考。",
    });
  }
  return patterns.slice(0, 8);
}

export function sanitizeForLocalArtifacts(text: string): string {
  return text
    .replace(
      /\b(OPENAI_API_KEY|MINERU_TOKEN|API_KEY|TOKEN)\s*[:=]\s*["']?[^"'\s,;]+/gi,
      "$1=[REDACTED_SECRET]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [REDACTED_SECRET]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/gi, "[REDACTED_SECRET]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|secret[_-]?key)\s*[:=]\s*["']?[^"'\s,;]+/gi,
      "$1=[REDACTED_SECRET]",
    );
}

export function extractKeywords(text: string, limit = 60): string[] {
  const words =
    sanitizeForLocalArtifacts(text)
      .toLowerCase()
      .match(/[\p{Script=Han}]{2,}|[a-z][a-z0-9-]{2,}/gu) || [];
  const counts = new Map<string, number>();
  for (const word of words) {
    if (STOP_WORDS.has(word) || word.length > 40) {
      continue;
    }
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([word]) => word)
    .slice(0, limit);
}

function buildLegacySections(lines: ParsedLine[], fallbackLines: ParsedLine[]): ReadingReport["sections"] {
  return {
    coreQuestion: sectionPoints("coreQuestion", lines, fallbackLines),
    data: sectionPoints("data", lines, fallbackLines),
    method: sectionPoints("method", lines, fallbackLines),
    model: sectionPoints("model", lines, fallbackLines),
    results: sectionPoints("results", lines, fallbackLines),
    innovations: sectionPoints("innovations", lines, fallbackLines),
    limitations: sectionPoints("limitations", lines, fallbackLines),
    reproducibility: sectionPoints("reproducibility", lines, fallbackLines),
  };
}

function buildTopic(
  sourceFile: string,
  title: string,
  key: TopicKey,
  lines: ParsedLine[],
  fallbackLines: ParsedLine[],
): ReportTopic {
  const sectionKey = TOPIC_TO_SECTION[key];
  const evidence = collectEvidence(sourceFile, title, sectionKey, lines, fallbackLines, 5);
  const points = evidence.map((item) => item.text).slice(0, 5);
  return {
    summary: points[0] || defaultTopicSummary(key),
    points: points.length ? points : [defaultTopicSummary(key)],
    evidence,
  };
}

function collectEvidence(
  sourceFile: string,
  title: string,
  key: ReportSectionKey,
  lines: ParsedLine[],
  fallbackLines: ParsedLine[],
  limit: number,
): EvidenceSnippet[] {
  const picked = [...pickLines(key, lines, limit), ...pickLines(key, fallbackLines, limit)]
    .filter((line) => line.text.length >= 18)
    .slice(0, limit);
  const seen = new Set<string>();
  const evidence: EvidenceSnippet[] = [];
  for (const line of picked) {
    const text = sanitizePlainText(line.text).slice(0, 520);
    const fingerprint = text.slice(0, 120);
    if (seen.has(fingerprint)) {
      continue;
    }
    seen.add(fingerprint);
    evidence.push({
      id: `${key}-${evidence.length + 1}`,
      text,
      location: {
        sourceFile,
        paperTitle: title,
        section: line.heading || reportTitle(key),
        lineStart: line.lineNumber,
        lineEnd: line.lineNumber,
      },
      score: scoreLineForSection(line, key),
    });
  }
  return evidence;
}

function pickLines(key: ReportSectionKey, lines: ParsedLine[], limit: number): ParsedLine[] {
  const patterns = SECTION_RULES[key];
  return lines
    .map((line) => ({ line, score: scoreLineForSection(line, key) + headingBoost(line.heading, patterns) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.line.lineNumber - b.line.lineNumber)
    .map((item) => item.line)
    .slice(0, limit);
}

function sectionPoints(key: ReportSectionKey, lines: ParsedLine[], fallbackLines: ParsedLine[]): string[] {
  return [...pickLines(key, lines, 8), ...pickLines(key, fallbackLines, 8)]
    .map((line) => sanitizePlainText(line.text).slice(0, 420))
    .filter(uniqueText)
    .slice(0, 8);
}

function scoreLineForSection(line: ParsedLine, key: ReportSectionKey): number {
  return SECTION_RULES[key].reduce((score, pattern) => score + (pattern.test(line.text) ? 4 : 0), 0);
}

function headingBoost(heading: string, patterns: RegExp[]): number {
  return patterns.some((pattern) => pattern.test(heading)) ? 2 : 0;
}

function buildSummary(topics: Record<TopicKey | "title", ReportTopic | string>): ReadingReport["summary"] {
  const title = String(topics.title);
  const rq = (topics.researchQuestion as ReportTopic).summary;
  const method = (topics.methods as ReportTopic).summary;
  const data = (topics.data as ReportTopic).summary;
  const result = (topics.results as ReportTopic).summary;
  const innovation = (topics.innovations as ReportTopic).summary;
  const limitation = (topics.limitations as ReportTopic).summary;
  const oneSentence = conciseSentence(
    `《${title}》围绕${trimEnding(rq)}，基于${trimEnding(data)}，采用${trimEnding(method)}，主要得到${trimEnding(result)}。`,
    260,
  );
  const threeSentences = [
    conciseSentence(`研究问题：${rq}`, 220),
    conciseSentence(`数据与方法：${data}；${method}`, 260),
    conciseSentence(`结果与价值：${result}；创新点为${trimEnding(innovation)}。`, 260),
  ];
  const detailed = [
    `研究问题：${rq}`,
    `数据：${data}`,
    `方法：${method}`,
    `结果：${result}`,
    `创新：${innovation}`,
    `局限与复现：${limitation}`,
  ].map((item) => conciseSentence(item, 320));
  return { oneSentence, threeSentences, detailed };
}

function scoreDimension(
  text: string,
  options: { positive: RegExp[]; negative: RegExp[]; label: string },
): ScoreDimension {
  const positiveHits = options.positive.flatMap((pattern) => matches(text, pattern)).slice(0, 12);
  const negativeHits = options.negative.flatMap((pattern) => matches(text, pattern)).slice(0, 8);
  const score = clamp(35 + positiveHits.length * 8 - negativeHits.length * 10, 0, 100);
  return {
    score,
    rationale: `${options.label}启发式得分 ${score}：正向信号 ${positiveHits.length} 个，风险信号 ${negativeHits.length} 个。`,
    signals: [...new Set([...positiveHits, ...negativeHits])].slice(0, 8),
  };
}

function parseMarkdownLines(markdown: string): ParsedLine[] {
  const lines: ParsedLine[] = [];
  let heading = "正文";
  markdown.replace(/\r\n/g, "\n").split("\n").forEach((raw, index) => {
    const headingMatch = raw.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      heading = sanitizePlainText(headingMatch[1]);
      return;
    }
    for (const sentence of splitSentences(raw)) {
      const text = sanitizePlainText(sentence);
      if (text.length >= 12 && !isReferenceLike(text)) {
        lines.push({ text, heading, lineNumber: index + 1 });
      }
    }
  });
  return lines;
}

function splitSentences(text: string): string[] {
  const cleaned = text
    .replace(/!\[[^\]]*]\([^)]+\)/g, " ")
    .replace(/`[^`]+`/g, " ")
    .replace(/<[^>]+>/g, " ")
    .trim();
  if (!cleaned) {
    return [];
  }
  const parts = cleaned.split(/(?<=[。！？.!?])\s+/u).filter(Boolean);
  return parts.length ? parts : [cleaned];
}

function detectTitle(lines: ParsedLine[]): string {
  const candidate = lines.find((line) => line.heading !== "正文")?.heading || lines[0]?.text || "";
  return candidate.length > 160 ? candidate.slice(0, 160) : candidate;
}

function defaultTopicSummary(key: TopicKey): string {
  return {
    researchQuestion: "未在本地文本中识别到明确研究问题，需要人工补充。",
    data: "未识别到明确数据来源或样本信息。",
    methods: "未识别到足够清晰的方法流程。",
    models: "未识别到明确模型或算法细节。",
    results: "未识别到明确结果陈述。",
    innovations: "未识别到高置信创新点陈述。",
    limitations: "未识别到明确局限性陈述。",
    reproducibility: "未识别到代码、数据和参数等复现信息。",
  }[key];
}

function topicLabel(prefix: string, summary: string): string {
  const body = summary.replace(/^未识别到.+$/, "").slice(0, 34);
  return body ? `${prefix}: ${body}` : prefix;
}

function reportTitle(key: ReportSectionKey): string {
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

function sanitizePlainText(text: string): string {
  return sanitizeForLocalArtifacts(text)
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/^#+\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function uniqueText(value: string, index: number, array: string[]): boolean {
  const fingerprint = value.slice(0, 80);
  return array.findIndex((item) => item.slice(0, 80) === fingerprint) === index;
}

function conciseSentence(value: string, maxLength: number): string {
  const text = sanitizePlainText(value);
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

function trimEnding(value: string): string {
  return value.replace(/[。.!?！？]\s*$/u, "");
}

function countMatches(text: string, pattern: RegExp): number {
  return matches(text, pattern).length;
}

function matches(text: string, pattern: RegExp): string[] {
  return text.match(pattern)?.map((item) => sanitizePlainText(item)).filter(Boolean) || [];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function mermaidLabel(value: string): string {
  return sanitizePlainText(value).replace(/["\\[\]{}<>|]/g, " ").slice(0, 70);
}

function isReferenceLike(text: string): boolean {
  return /^references$/i.test(text) || /^\[\d+]|^\d+\.\s+[A-Z][a-z]+,/.test(text);
}
