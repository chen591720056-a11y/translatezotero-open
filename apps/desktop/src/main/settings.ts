import { app } from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface DesktopSettings {
  mineruToken: string;
  translatorApiKey: string;
  translatorEndpoint: string;
  translatorModel: string;
  outputDir: string;
  cacheDir: string;
  proxyMode: "system" | "direct" | "manual";
  proxyUrl: string;
  concurrency: number;
  strictQA: boolean;
  keepIntermediate: boolean;
  wordMode: "zh-only" | "bilingual-table" | "source-then-zh";
  glossary: GlossaryTerm[];
  templateId: string;
  compareServices: CompareServiceSettings[];
  activeProjectId: string;
}

export interface GlossaryTerm {
  source: string;
  target: string;
  note: string;
}

export interface CompareServiceSettings {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  apiKey: string;
}

export function defaultSettings(): DesktopSettings {
  return {
    mineruToken: "",
    translatorApiKey: "",
    translatorEndpoint: "https://api.openai.com/v1/chat/completions",
    translatorModel: "gpt-4o-mini",
    outputDir: join(app.getPath("documents"), "中文文献"),
    cacheDir: join(app.getPath("userData"), "cache"),
    proxyMode: "system",
    proxyUrl: "",
    concurrency: 1,
    strictQA: true,
    keepIntermediate: false,
    wordMode: "zh-only",
    glossary: [],
    templateId: "translation-only",
    compareServices: [],
    activeProjectId: "",
  };
}

export async function readSettings(): Promise<DesktopSettings> {
  const path = settingsPath();
  try {
    return {
      ...defaultSettings(),
      ...(JSON.parse(await readFile(path, "utf8")) as Partial<DesktopSettings>),
    };
  } catch {
    return defaultSettings();
  }
}

export async function writeSettings(settings: DesktopSettings): Promise<DesktopSettings> {
  const next = normalizeSettings(settings);
  await mkdir(dirname(settingsPath()), { recursive: true });
  await writeFile(settingsPath(), JSON.stringify(next, null, 2), "utf8");
  return next;
}

function normalizeSettings(settings: DesktopSettings): DesktopSettings {
  return {
    ...defaultSettings(),
    ...settings,
    concurrency: Math.max(1, Math.min(4, Number(settings.concurrency) || 1)),
    strictQA: Boolean(settings.strictQA),
    keepIntermediate: Boolean(settings.keepIntermediate),
    wordMode:
      settings.wordMode === "bilingual-table" || settings.wordMode === "source-then-zh"
        ? settings.wordMode
        : "zh-only",
    glossary: Array.isArray(settings.glossary)
      ? settings.glossary
          .filter((term) => term && typeof term.source === "string")
          .map((term) => ({
            source: term.source,
            target: typeof term.target === "string" ? term.target : "",
            note: typeof term.note === "string" ? term.note : "",
          }))
      : [],
    templateId: typeof settings.templateId === "string" && settings.templateId
      ? settings.templateId
      : "translation-only",
    compareServices: Array.isArray(settings.compareServices)
      ? settings.compareServices
          .filter((service) => service && typeof service.name === "string")
          .map((service, index) => ({
            id: typeof service.id === "string" && service.id ? service.id : `compare-${index + 1}`,
            name: service.name,
            endpoint: typeof service.endpoint === "string" ? service.endpoint : "",
            model: typeof service.model === "string" ? service.model : "",
            apiKey: typeof service.apiKey === "string" ? service.apiKey : "",
          }))
      : [],
    activeProjectId: typeof settings.activeProjectId === "string" ? settings.activeProjectId : "",
  };
}

function settingsPath(): string {
  return join(app.getPath("userData"), "settings.json");
}
