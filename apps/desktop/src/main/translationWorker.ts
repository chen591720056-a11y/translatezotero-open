import { parentPort, workerData } from "node:worker_threads";
import {
  translatePdf,
  type PipelineOptions,
  type ProxyOptions,
  type WordOutputMode,
  type WordTemplatePreset,
} from "@cnpaper/core";
import type { DesktopSettings } from "./settings.js";

interface WorkerData {
  taskId: string;
  inputPath: string;
  settings: DesktopSettings;
  appOptions?: {
    wordMode?: DesktopSettings["wordMode"];
    templateId?: string;
    glossary?: DesktopSettings["glossary"];
  };
}

const data = workerData as WorkerData;

function proxyFromSettings(settings: DesktopSettings): ProxyOptions {
  return settings.proxyMode === "manual"
    ? { mode: "manual", url: settings.proxyUrl }
    : { mode: settings.proxyMode };
}

async function run() {
  const proxy = proxyFromSettings(data.settings);
  const options: PipelineOptions = {
    inputPath: data.inputPath,
    outputDir: data.settings.outputDir,
    cacheDir: data.settings.cacheDir,
    mineru: {
      token: data.settings.mineruToken,
      proxy,
    },
    translator: {
      kind: "openai-compatible",
      apiKey: data.settings.translatorApiKey,
      endpoint: data.settings.translatorEndpoint,
      model: data.settings.translatorModel,
      proxy,
    },
    keepIntermediate: data.settings.keepIntermediate,
    strictQA: data.settings.strictQA,
    outputMode: outputModeFromSettings(data.settings, data.appOptions),
    templatePreset: templatePresetFromSettings(data.settings, data.appOptions),
    glossary: (data.appOptions?.glossary || data.settings.glossary || [])
      .filter((term) => term.source && term.target)
      .map((term) => ({ source: term.source, target: term.target })),
    resume: true,
    onProgress: (progress) => {
      parentPort?.postMessage({ type: "progress", taskId: data.taskId, progress });
    },
  };
  const result = await translatePdf(options);
  parentPort?.postMessage({ type: "result", taskId: data.taskId, result });
}

function outputModeFromSettings(
  settings: DesktopSettings,
  appOptions?: WorkerData["appOptions"],
): WordOutputMode {
  const mode = appOptions?.wordMode || settings.wordMode;
  return mode === "bilingual-table" || mode === "source-then-zh" ? mode : "zh-only";
}

function templatePresetFromSettings(
  settings: DesktopSettings,
  appOptions?: WorkerData["appOptions"],
): WordTemplatePreset {
  const templateId = appOptions?.templateId || settings.templateId;
  if (templateId === "intensive-reading") {
    return "intensive-reading";
  }
  if (templateId === "coursework") {
    return "coursework";
  }
  if (templateId === "review-material") {
    return "review-material";
  }
  return "translation-only";
}

run().catch((error) => {
  parentPort?.postMessage({
    type: "error",
    taskId: data.taskId,
    error: error instanceof Error ? error.message : String(error),
  });
});
