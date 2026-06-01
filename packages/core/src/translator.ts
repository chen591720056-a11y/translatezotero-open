import { fetchJson } from "./http.js";
import { isAdequateChineseTranslation } from "./qa.js";
import type {
  GlossaryEntry,
  TranslateText,
  TranslateTextOptions,
  TranslationCompareResult,
  TranslationCompareService,
  TranslatorConfig,
} from "./types.js";

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

export function createTranslator(config: TranslatorConfig): TranslateText {
  if (config.kind === "passthrough") {
    return async (text) => text;
  }
  return async (text) => translateWithOpenAICompatible(text, config);
}

export async function assertTranslatorCanProduceChinese(
  translateText: TranslateText,
): Promise<void> {
  const sample =
    "This paper proposes a computational method for single-cell multi-omics analysis.";
  const output = await translateText(sample, { retry: true });
  if (!isAdequateChineseTranslation(sample, output)) {
    throw new Error(
      "翻译接口自检失败：服务返回内容不是有效中文译文。请检查接口地址、模型名称和密钥，确认当前模型支持中文翻译。",
    );
  }
}

export async function compareTranslations(
  text: string,
  services: TranslationCompareService[],
  options: TranslateTextOptions = {},
): Promise<TranslationCompareResult[]> {
  return Promise.all(
    services.map(async (service) => {
      const started = Date.now();
      try {
        const output = await createTranslator(service.translator)(text, options);
        return {
          id: service.id,
          name: service.name,
          ok: true,
          output,
          elapsedMs: Date.now() - started,
        };
      } catch (error) {
        return {
          id: service.id,
          name: service.name,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          elapsedMs: Date.now() - started,
        };
      }
    }),
  );
}

async function translateWithOpenAICompatible(
  text: string,
  config: TranslatorConfig,
  options: TranslateTextOptions = {},
): Promise<string> {
  const apiKey = config.apiKey?.trim();
  if (!apiKey) {
    throw new Error("未配置翻译接口密钥。");
  }
  const endpoint = config.endpoint?.trim() || "https://api.openai.com/v1/chat/completions";
  const model = config.model?.trim() || "gpt-4o-mini";
  const userPrompt = options.retry
    ? buildStrictRetryPrompt(text, options.glossary)
    : buildTranslationPrompt(text, options.glossary);
  const payload = await fetchJson<ChatCompletionResponse>(endpoint, {
    method: "POST",
    proxy: config.proxy,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: config.temperature ?? 0,
      messages: [
        {
          role: "system",
          content:
            config.systemPrompt ||
            [
              "你是严谨的英文学术论文中文翻译器。",
              "必须把英文论文正文翻译成自然、准确的简体中文；不得进行英文改写、英文摘要或英译英。",
              "如果输入中包含英文叙述性正文，输出必须包含对应的中文叙述性正文。",
              "只输出译文，不要输出解释、前言、提示词、Markdown 代码围栏或总结。",
              "所有 __TZCNWORD_TOKEN_数字__ 占位符必须原样保留。",
              "公式、代码、URL、DOI、邮箱、作者名、数据库名、算法名、基因符号和明显专有名词必须原样保留。",
              "参考文献条目和专名默认保留英文。",
            ].join(" "),
        },
        {
          role: "user",
          content: userPrompt,
        },
      ],
    }),
    timeoutMs: 180000,
  });
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error(payload.error?.message || "Translator returned no content.");
  }
  return content;
}

function buildTranslationPrompt(text: string, glossary: GlossaryEntry[] = []): string {
  return [
    "请将下面的英文学术论文正文翻译为简体中文。",
    "要求：",
    "1. 只输出中文译文；不要解释，不要复述任务。",
    "2. 保留 __TZCNWORD_TOKEN_数字__ 占位符、公式、URL、DOI、邮箱、作者名、数据库名、算法名和基因符号。",
    "3. 如果原文包含英文句子，必须翻译成中文句子；不要输出英文改写。",
    ...formatGlossaryPrompt(glossary),
    "",
    "原文：",
    text,
  ].join("\n");
}

function buildStrictRetryPrompt(text: string, glossary: GlossaryEntry[] = []): string {
  return [
    "上一次输出没有形成有效的简体中文译文。请重新翻译下面内容。",
    "硬性要求：英文叙述性正文必须翻译成简体中文；禁止英译英；禁止解释；禁止添加标题或提示词。",
    "保留所有 __TZCNWORD_TOKEN_数字__ 占位符及公式、URL、DOI、邮箱、作者名、数据库名、算法名、基因符号。",
    ...formatGlossaryPrompt(glossary),
    "",
    "需要翻译的原文：",
    text,
  ].join("\n");
}

function formatGlossaryPrompt(glossary: GlossaryEntry[]): string[] {
  const entries = glossary
    .map((entry) => [entry.source.trim(), entry.target.trim()])
    .filter(([source, target]) => source && target)
    .slice(0, 200);
  if (!entries.length) {
    return [];
  }
  return [
    "必须遵守以下术语表；出现左侧术语时统一译为右侧：",
    ...entries.map(([source, target]) => `- ${source} = ${target}`),
  ];
}
