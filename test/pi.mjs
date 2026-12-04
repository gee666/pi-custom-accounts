import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const extension = fileURLToPath(new URL("../index.ts", import.meta.url));

export function fixture(t, env = process.env) {
  const dir = mkdtempSync(join(tmpdir(), "custom-accounts-evergreen-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, value) => writeFileSync(join(dir, file), JSON.stringify(value), { mode: 0o600 });
  const pi = (args) => run([
    "--session-dir", join(dir, "sessions"), "--no-approve",
    "--no-extensions", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-mcp",
    "-e", extension, ...args,
  ]);
  function run(args) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.env.EVERGREEN_PI_BIN || "pi", args, {
        cwd: dir,
        env: { ...env, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1",
          PI_CUSTOM_ACCOUNTS_CONFIG: join(dir, "custom-accounts.json") },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 90_000,
        killSignal: "SIGKILL",
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
    });
  }
  return { write, pi, run };
}

export async function prompt(pi, model, text) {
  const { code, signal, stdout, stderr } = await pi([
    "--mode", "json", "--no-tools", "--model", model, text,
  ]);
  if (code !== 0) throw new Error(`Pi prompt failed (${signal ?? code}): ${stderr}\n${stdout}`);
  const events = stdout.trim().split("\n").map((line) => JSON.parse(line));
  const error = events.find((event) => event.type === "extension_error");
  if (error) throw new Error(`Pi extension error: ${JSON.stringify(error)}`);
  return events.filter((event) => event.type === "message_end" && event.message.role === "assistant")
    .at(-1)?.message;
}
