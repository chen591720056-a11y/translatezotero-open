import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, basename as pathBaseName } from "node:path";

export async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function readBytes(path: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(path));
}

export async function readText(path: string): Promise<string> {
  return readFile(path, "utf8");
}

export async function writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
  await ensureDirectory(dirname(path));
  const temp = `${path}.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    await writeFile(temp, bytes);
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

export async function writeTextAtomic(path: string, text: string): Promise<void> {
  await ensureDirectory(dirname(path));
  const temp = `${path}.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    await writeFile(temp, text, "utf8");
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

export async function readJSON<T>(path: string, fallback: T): Promise<T> {
  if (!(await exists(path))) {
    return fallback;
  }
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    await rename(path, `${path}.bak-${Date.now()}`).catch(() => undefined);
    return fallback;
  }
}

export async function removePath(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

export async function fileSha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function sha256Hex(input: string | Uint8Array | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function safeFilename(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 160)
    .replace(/^\.+$/, "_");
}

export function extensionOf(path: string): string {
  return extname(path).replace(/^\./, "").toLowerCase();
}

export function baseName(path: string): string {
  return pathBaseName(path);
}

export { join };
