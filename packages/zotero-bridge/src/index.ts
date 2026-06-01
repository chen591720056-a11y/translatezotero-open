export interface BridgeLaunchRequest {
  files: string[];
  outputDir?: string;
}

export const CNPAPER_PROTOCOL = "cnpaper";

export function createProtocolUrl(request: BridgeLaunchRequest): string {
  const params = new URLSearchParams();
  for (const file of request.files) {
    params.append("file", file);
  }
  if (request.outputDir) {
    params.set("out", request.outputDir);
  }
  return `${CNPAPER_PROTOCOL}://translate?${params.toString()}`;
}

export function createCliArgs(request: BridgeLaunchRequest): string[] {
  const args: string[] = ["translate"];
  for (const file of request.files) {
    args.push(file);
  }
  if (request.outputDir) {
    args.push("--out", request.outputDir);
  }
  return args;
}
