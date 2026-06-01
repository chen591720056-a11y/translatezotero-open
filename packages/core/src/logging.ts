import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "./types.js";

export class MemoryLogger implements Logger {
  private readonly lines: string[] = [];

  info(message: string, data?: unknown): void {
    this.push("INFO", message, data);
  }

  warn(message: string, data?: unknown): void {
    this.push("WARN", message, data);
  }

  error(message: string, data?: unknown): void {
    this.push("ERROR", message, data);
  }

  async write(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${this.lines.join("\n")}\n`, "utf8");
  }

  private push(level: string, message: string, data?: unknown): void {
    const suffix =
      typeof data === "undefined"
        ? ""
        : ` ${typeof data === "string" ? data : JSON.stringify(data)}`;
    this.lines.push(`${new Date().toISOString()} [${level}] ${message}${suffix}`);
  }
}

export function createNoopLogger(): Logger {
  return {
    info() {},
    warn() {},
    error() {},
  };
}
