import { spawnSync } from "node:child_process";

const stamp = new Date()
  .toISOString()
  .replace(/[-:T]/g, "")
  .replace(/\..+$/, "");
const output = `release-out-${stamp}`;

run("npm", ["run", "build"]);
run("electron-builder", [
  "--win",
  "nsis",
  "portable",
  `--config.directories.output=${output}`,
]);

console.log(`Desktop artifacts written to ${output}`);

function run(command, args) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}
