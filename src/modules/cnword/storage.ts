import { config } from "../../../package.json";
import { getPref } from "../../utils/prefs";

const STORAGE_ROOT = "zotero-pdf-translate-cnword";

export interface SafeJsonResult<T> {
  value: T;
  repaired: boolean;
  backupPath?: string;
}

export async function getStorageRoot(): Promise<string> {
  const dataDir =
    normalizePathValue((Zotero as any).DataDirectory?.dir) ||
    normalizePathValue((Zotero as any).Profile?.dir) ||
    normalizePathValue(await getLegacyStorageDirectory());
  if (!dataDir) {
    throw new Error("Cannot locate Zotero data directory.");
  }
  const root = joinPath(dataDir, STORAGE_ROOT);
  await ensureDirectory(root);
  return root;
}

async function getLegacyStorageDirectory(): Promise<unknown> {
  const getStorageDirectory = (Zotero as any).getStorageDirectory;
  return typeof getStorageDirectory === "function"
    ? getStorageDirectory.call(Zotero)
    : undefined;
}

export async function getCacheRoot(): Promise<string> {
  const root = joinPath(await getStorageRoot(), "cache");
  await ensureDirectory(root);
  return root;
}

export async function getExportsRoot(): Promise<string> {
  const customRoot = normalizeConfiguredDirectory(
    String(getPref("cnWordExportDirectory") || ""),
  );
  if (customRoot) {
    if (!isAbsolutePath(customRoot)) {
      throw new Error("CN Word export directory must be an absolute path.");
    }
    await ensureDirectory(customRoot);
    return customRoot;
  }
  const root = joinPath(await getStorageRoot(), "exports");
  await ensureDirectory(root);
  return root;
}

export async function ensureDirectory(path: string): Promise<void> {
  const io = getIOUtils();
  await io.makeDirectory(path, { createAncestors: true, ignoreExisting: true });
}

export async function exists(path: string): Promise<boolean> {
  return Boolean(await getIOUtils().exists(path));
}

export async function readBytes(path: string): Promise<Uint8Array> {
  return (await getIOUtils().read(path)) as Uint8Array;
}

export async function writeBytesAtomic(
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const io = getIOUtils();
  await ensureDirectory(parentPath(path));
  const tempPath = `${path}.tmp-${Date.now()}-${Zotero.Utilities.randomString()}`;
  await io.write(tempPath, bytes);
  await io.move(tempPath, path, { noOverwrite: false });
}

export async function readText(path: string): Promise<string> {
  const io = getIOUtils();
  if (typeof io.readUTF8 === "function") {
    return String(await io.readUTF8(path));
  }
  return new TextDecoder().decode(await io.read(path));
}

export async function writeTextAtomic(
  path: string,
  content: string,
): Promise<void> {
  const io = getIOUtils();
  await ensureDirectory(parentPath(path));
  const tempPath = `${path}.tmp-${Date.now()}-${Zotero.Utilities.randomString()}`;
  if (typeof io.writeUTF8 === "function") {
    await io.writeUTF8(tempPath, content);
  } else {
    await io.write(tempPath, new TextEncoder().encode(content));
  }
  await io.move(tempPath, path, { noOverwrite: false });
}

export async function readJSONOrRepair<T>(
  path: string,
  fallback: T,
): Promise<SafeJsonResult<T>> {
  if (!(await exists(path))) {
    await writeTextAtomic(path, JSON.stringify(fallback, null, 2));
    return { value: fallback, repaired: false };
  }
  try {
    return { value: JSON.parse(await readText(path)) as T, repaired: false };
  } catch (error) {
    const backupPath = `${path}.bak-${Date.now()}`;
    try {
      await getIOUtils().move(path, backupPath, { noOverwrite: false });
    } catch (moveError) {
      ztoolkit.log(`${config.addonName}: failed to back up corrupt JSON`, {
        path,
        moveError,
      });
    }
    await writeTextAtomic(path, JSON.stringify(fallback, null, 2));
    return { value: fallback, repaired: true, backupPath };
  }
}

export async function removePath(path: string): Promise<void> {
  if (!(await exists(path))) {
    return;
  }
  await getIOUtils().remove(path, { recursive: true });
}

export async function fileStat(path: string): Promise<{
  size?: number;
  lastModified?: number;
}> {
  const stat = await getIOUtils().stat(path);
  return {
    size: Number(stat.size ?? 0),
    lastModified: Number(stat.lastModified ?? stat.lastModifiedTime ?? 0),
  };
}

export function joinPath(...parts: string[]): string {
  const cleanParts = parts.filter((part) => part);
  if (!cleanParts.length) {
    return "";
  }
  const separator = cleanParts.some(isWindowsPath) ? "\\" : "/";
  return cleanParts
    .map((part, index) =>
      index === 0
        ? part.replace(/[\\/]+$/g, "")
        : part.replace(/^[\\/]+|[\\/]+$/g, ""),
    )
    .join(separator);
}

export function baseName(path: string): string {
  const normalized = path.replace(/[\\/]+$/g, "");
  const index = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function extensionOf(path: string): string {
  const name = baseName(path);
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}

export function safeFilename(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 160)
    .replace(/^\.+$/, "_");
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function getIOUtils(): any {
  const value = (globalThis as any).IOUtils || ztoolkit.getGlobal("IOUtils");
  if (!value) {
    throw new Error("IOUtils is not available.");
  }
  return value;
}

function normalizePathValue(value: unknown): string {
  if (!value) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  const path = (value as { path?: unknown }).path;
  return typeof path === "string" ? path : "";
}

function isAbsolutePath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\\\");
}

function normalizeConfiguredDirectory(path: string): string {
  return path.trim().replace(/^["']|["']$/g, "");
}

function parentPath(path: string): string {
  const normalized = path.replace(/[\\/]+$/g, "");
  const index = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  if (index < 0) {
    return ".";
  }
  if (index === 2 && /^[a-zA-Z]:/.test(normalized)) {
    return normalized.slice(0, 3);
  }
  return normalized.slice(0, index) || normalized.slice(0, index + 1);
}

function isWindowsPath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.includes("\\");
}
