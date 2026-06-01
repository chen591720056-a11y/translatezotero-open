#!/usr/bin/env node
import { homedir } from "node:os";
import { resolve } from "node:path";
import { answerFromRagIndex } from "./artifacts.js";
import { translatePdf, makeDefaultCacheDir, makeDefaultOutputDir } from "./index.js";
import type {
  PipelineProgress,
  PipelineResult,
  ProxyOptions,
  TranslatorConfig,
  WordOutputMode,
  WordTemplatePreset,
} from "./types.js";

interface CLIArgs {
  inputPaths: string[];
  outputDir: string;
  cacheDir: string;
  mineruToken: string;
  translator: TranslatorConfig;
  proxy?: ProxyOptions;
  force: boolean;
  keepIntermediate: boolean;
  strictQA: boolean;
  continueOnError: boolean;
  jsonl: boolean;
  summary: boolean;
  dryRun: boolean;
  outputMode: WordOutputMode;
  templatePreset: WordTemplatePreset;
  glossaryPath?: string;
  resume: boolean;
}

interface ParsedOptions {
  inputPaths: string[];
  options: Map<string, string | boolean>;
}

interface CredentialCheck {
  ok: boolean;
  source: "cli" | "env" | "passthrough" | "missing";
}

interface PathCheck {
  ok: boolean;
  path: string;
}

interface DoctorResult {
  status: "ok" | "error";
  checks: {
    mineruToken: CredentialCheck;
    openaiApiKey: CredentialCheck;
    outputDir: PathCheck;
    cacheDir: PathCheck;
  };
  config: {
    translator: {
      kind: TranslatorConfig["kind"];
      endpoint?: string;
      model?: string;
    };
    proxy?: ProxyOptions;
  };
}

type BatchResult =
  | {
      inputPath: string;
      result: PipelineResult;
      error?: never;
    }
  | {
      inputPath: string;
      result?: never;
      error: string;
    };

async function main() {
  const argv = process.argv.slice(2);
  const command = argv.shift();
  if (command === "doctor") {
    console.log(JSON.stringify(runDoctor(argv), null, 2));
    return;
  }
  if (command === "ask") {
    const { inputPaths, options } = parseOptions(argv);
    const indexPath = stringOption(options, "index") || inputPaths[0];
    const question = stringOption(options, "question") || inputPaths.slice(1).join(" ");
    if (!indexPath || !question) {
      usage();
    }
    console.log(await answerFromRagIndex(resolve(indexPath), question));
    return;
  }
  if (command !== "translate") {
    usage();
  }
  const args = parseTranslateArgs(argv);
  if (args.dryRun) {
    const plan = makeDryRunPlan(args);
    if (args.jsonl) {
      writeJsonLine({ type: "dry-run", data: plan });
    } else {
      console.log(JSON.stringify(plan, null, 2));
    }
    if (args.summary) {
      const summary = { total: args.inputPaths.length, planned: args.inputPaths.length };
      if (args.jsonl) {
        writeJsonLine({ type: "summary", data: summary });
      } else {
        console.log(JSON.stringify(summary, null, 2));
      }
    }
    return;
  }
  const continueOnError = args.continueOnError && args.inputPaths.length > 1;
  const results: PipelineResult[] = [];
  const batchResults: BatchResult[] = [];
  for (const [index, inputPath] of args.inputPaths.entries()) {
    try {
      const result = await translatePdf({
        inputPath,
        outputDir: args.outputDir,
        cacheDir: args.cacheDir,
        mineru: {
          token: args.mineruToken,
          proxy: args.proxy,
          force: args.force,
        },
        translator: {
          ...args.translator,
          proxy: args.proxy,
        },
        force: args.force,
        keepIntermediate: args.keepIntermediate,
        strictQA: args.strictQA,
        outputMode: args.outputMode,
        templatePreset: args.templatePreset,
        glossaryPath: args.glossaryPath,
        resume: args.resume,
        onProgress: (progress) => {
          writeProgress(progress, args, inputPath, index);
        },
      });
      results.push(result);
      if (continueOnError) {
        batchResults.push({ inputPath, result });
      }
    } catch (error) {
      if (!continueOnError) {
        throw error;
      }
      batchResults.push({ inputPath, error: formatError(error) });
    }
  }
  const output = continueOnError ? batchResults : results.length === 1 ? results[0] : results;
  if (args.jsonl) {
    writeJsonLine({ type: "result", data: output });
  } else {
    console.log(JSON.stringify(output, null, 2));
  }
  if (args.summary) {
    const summary = makeSummary(batchResults, results, args.inputPaths.length);
    if (args.jsonl) {
      writeJsonLine({ type: "summary", data: summary });
    } else {
      console.log(JSON.stringify(summary, null, 2));
    }
  }
  if (results.some((result) => result.status === "blocked")) {
    process.exitCode = 2;
  } else if (batchResults.some((result) => result.error)) {
    process.exitCode = 1;
  }
}

function writeProgress(progress: PipelineProgress, args: CLIArgs, inputPath: string, index: number) {
  if (args.jsonl) {
    writeJsonLine({
      type: "progress",
      timestamp: new Date().toISOString(),
      inputPath,
      batchIndex: index + 1,
      batchTotal: args.inputPaths.length,
      progress,
    });
    return;
  }
  const prefix = progress.total ? `[${progress.current || 0}/${progress.total}]` : "";
  const batch = args.inputPaths.length > 1 ? `(${index + 1}/${args.inputPaths.length}) ` : "";
  console.log(`${new Date().toLocaleTimeString()} ${batch}${prefix} ${progress.message}`);
}

function writeJsonLine(data: unknown) {
  console.log(JSON.stringify(data));
}

function makeSummary(batchResults: BatchResult[], results: PipelineResult[], total: number) {
  const completedResults = batchResults.length
    ? batchResults.flatMap((item) => (item.result ? [item.result] : []))
    : results;
  return {
    total,
    done: completedResults.filter((result) => result.status === "done").length,
    cached: completedResults.filter((result) => result.status === "cached").length,
    blocked: completedResults.filter((result) => result.status === "blocked").length,
    failed: batchResults.filter((result) => result.error).length,
  };
}

function makeDryRunPlan(args: CLIArgs) {
  return {
    mode: "dry-run",
    inputPaths: args.inputPaths,
    outputDir: args.outputDir,
    cacheDir: args.cacheDir,
    mineruToken: args.mineruToken ? "configured" : "missing",
    translator: {
      kind: args.translator.kind,
      apiKey: args.translator.kind === "passthrough" ? "not-required" : args.translator.apiKey ? "configured" : "missing",
      endpoint: args.translator.endpoint,
      model: args.translator.model,
    },
    proxy: args.proxy,
    force: args.force,
    keepIntermediate: args.keepIntermediate,
    strictQA: args.strictQA,
    continueOnError: args.continueOnError,
    jsonl: args.jsonl,
    summary: args.summary,
    outputMode: args.outputMode,
    templatePreset: args.templatePreset,
    glossaryPath: args.glossaryPath,
    resume: args.resume,
    actions: [
      "Resolve input, output, and cache paths",
      "Check MinerU and translation credentials",
      "Submit each input to MinerU unless a usable cache is found",
      "Translate Markdown to Simplified Chinese",
      "Run QA and write DOCX when not blocked",
    ],
  };
}

function parseTranslateArgs(argv: string[]): CLIArgs {
  const { inputPaths, options } = parseOptions(argv);
  if (!inputPaths.length) {
    usage();
  }
  return buildCLIArgs(inputPaths, options);
}

function runDoctor(argv: string[]): DoctorResult {
  const { options } = parseOptions(argv);
  const args = buildCLIArgs([], options);
  const mineruTokenSource = credentialSource(options, "mineru-token", "MINERU_TOKEN");
  const openaiApiKeySource =
    args.translator.kind === "passthrough" ? "passthrough" : credentialSource(options, "api-key", "OPENAI_API_KEY");
  return {
    status: mineruTokenSource === "missing" || openaiApiKeySource === "missing" ? "error" : "ok",
    checks: {
      mineruToken: {
        ok: mineruTokenSource !== "missing",
        source: mineruTokenSource,
      },
      openaiApiKey: {
        ok: openaiApiKeySource !== "missing",
        source: openaiApiKeySource,
      },
      outputDir: {
        ok: true,
        path: args.outputDir,
      },
      cacheDir: {
        ok: true,
        path: args.cacheDir,
      },
    },
    config: {
      translator: {
        kind: args.translator.kind,
        endpoint: args.translator.endpoint,
        model: args.translator.model,
      },
      proxy: args.proxy,
    },
  };
}

function parseOptions(argv: string[]): ParsedOptions {
  const inputPaths: string[] = [];
  const options = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      inputPaths.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (
      [
        "force",
        "keep-intermediate",
        "no-strict-qa",
        "passthrough",
        "continue-on-error",
        "jsonl",
        "summary",
        "dry-run",
        "no-resume",
      ].includes(key)
    ) {
      options.set(key, true);
    } else {
      const value = argv[i + 1];
      if (!value) {
        throw new Error(`Missing value for --${key}`);
      }
      options.set(key, value);
      i += 1;
    }
  }
  return { inputPaths, options };
}

function buildCLIArgs(inputPaths: string[], options: Map<string, string | boolean>): CLIArgs {
  const proxyUrl = stringOption(options, "proxy");
  const proxy: ProxyOptions | undefined = proxyUrl
    ? { mode: "manual", url: proxyUrl }
    : { mode: "system" };
  const translator: TranslatorConfig = options.get("passthrough")
    ? { kind: "passthrough" }
    : {
        kind: "openai-compatible",
        apiKey: stringOption(options, "api-key") || process.env.OPENAI_API_KEY || "",
        endpoint: stringOption(options, "endpoint") || "https://api.openai.com/v1/chat/completions",
        model: stringOption(options, "model") || "gpt-4o-mini",
      };
  return {
    inputPaths: inputPaths.map((inputPath) => resolve(inputPath)),
    outputDir: resolve(stringOption(options, "out") || makeDefaultOutputDir(homedir())),
    cacheDir: resolve(stringOption(options, "cache-dir") || makeDefaultCacheDir(homedir())),
    mineruToken: stringOption(options, "mineru-token") || process.env.MINERU_TOKEN || "",
    translator,
    proxy,
    force: Boolean(options.get("force")),
    keepIntermediate: Boolean(options.get("keep-intermediate")),
    strictQA: !options.get("no-strict-qa"),
    continueOnError: Boolean(options.get("continue-on-error")),
    jsonl: Boolean(options.get("jsonl")),
    summary: Boolean(options.get("summary")),
    dryRun: Boolean(options.get("dry-run")),
    outputMode: parseOutputMode(stringOption(options, "output-mode")),
    templatePreset: parseTemplatePreset(stringOption(options, "template")),
    glossaryPath: stringOption(options, "glossary") || undefined,
    resume: !options.get("no-resume"),
  };
}

function parseOutputMode(value: string): WordOutputMode {
  if (value === "bilingual-table" || value === "source-then-zh") {
    return value;
  }
  return "zh-only";
}

function parseTemplatePreset(value: string): WordTemplatePreset {
  if (
    value === "intensive-reading" ||
    value === "coursework" ||
    value === "review-material" ||
    value === "translation-only"
  ) {
    return value;
  }
  return "translation-only";
}

function credentialSource(
  options: Map<string, string | boolean>,
  optionName: string,
  envName: "MINERU_TOKEN" | "OPENAI_API_KEY",
): CredentialCheck["source"] {
  if (stringOption(options, optionName)) {
    return "cli";
  }
  if (process.env[envName]) {
    return "env";
  }
  return "missing";
}

function stringOption(options: Map<string, string | boolean>, key: string): string {
  const value = options.get(key);
  return typeof value === "string" ? value : "";
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.stack || error.message : String(error);
}

function usage(): never {
  console.log(`Usage:
  cnpaper translate input.pdf [more.pdf ...] --out ./output --mineru-token TOKEN --api-key KEY [--model gpt-4o-mini]
  cnpaper ask --index ./cache/tasks/.../paper.rag.json --question "这篇用了什么模型？"
  cnpaper doctor [--out ./output] [--cache-dir DIR] [--mineru-token TOKEN] [--api-key KEY | --passthrough]

Options:
  --endpoint URL           OpenAI-compatible chat completions endpoint
  --proxy URL              Manual proxy, for example http://127.0.0.1:7890
  --cache-dir DIR          Cache directory
  --force                  Ignore cached DOCX
  --keep-intermediate      Keep full.md, translated Markdown, and MinerU zip
  --passthrough            Do not call translation API; useful for pipeline tests
  --no-strict-qa           Write DOCX even when P0 QA findings exist
  --continue-on-error      Continue multi-file batches after a file fails
  --jsonl                  Emit progress and final result as JSON Lines
  --summary                Emit final batch summary with total/done/cached/blocked/failed
  --dry-run                Print the resolved plan without uploading, translating, or writing output
  --output-mode MODE       zh-only, bilingual-table, or source-then-zh
  --glossary FILE          Terminology file, one "source=target" pair per line
  --template PRESET        intensive-reading, coursework, review-material, or translation-only
  --no-resume              Do not reuse MinerU/Markdown/translation checkpoints
  --index FILE             RAG index path for ask
  --question TEXT          Question for local RAG ask
`);
  process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
