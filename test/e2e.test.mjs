import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixture, prompt } from "./pi.mjs";

test("global Pi completes a live model call using a clone's credential and identity", async (t) => {
  const selected = process.env.EVERGREEN_E2E_MODEL ?? "";
  const match = /^([^/]+)\/(.+)$/.exec(selected);
  assert.ok(match, "Set EVERGREEN_E2E_MODEL to a built-in provider/model[:thinking]");
  const [, base, model] = match;
  const id = "evergreen-account";
  const { write, pi, run } = fixture(t);
  const originalDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const read = (file) => {
    const path = join(originalDir, file);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  };
  const catalog = read("models-store.json")[base];
  if (catalog) write("models-store.json", { [base]: catalog });

  let credential = read("auth.json")[base];
  if (!credential) {
    // Resolve environment API keys through Pi; never log credential output.
    const key = await run(["auth", "print-api-key", "--provider", base]);
    if (key.code === 0 && key.stdout.trim()) credential = { type: "api_key", key: key.stdout.trim() };
  }
  assert.ok(credential, `Log in to ${base} or configure its environment API key before running E2E`);
  if (credential.type === "oauth") {
    // A copy must not rotate the real account's refresh token.
    assert.ok(credential.expires > Date.now() + 5 * 60_000, `Refresh the ${base} login before running E2E`);
  }
  write("auth.json", { [id]: credential });
  write("custom-accounts.json", {
    providers: [{ id, base, ...(credential.type === "api_key" ? { auth: "apiKey" } : {}) }],
  });

  const marker = `evergreen-${randomUUID()}`;
  const reply = await prompt(pi, `${id}/${model}`, `Reply with exactly this text: ${marker}`);
  assert.equal(reply?.stopReason, "stop", reply?.errorMessage);
  assert.equal(reply.provider, id, "The live reply must belong to the clone, not the built-in account");
  assert.equal(reply.model, model.replace(/:[^:]+$/, ""));
  assert.ok(reply.content.some((part) => part.type === "text" && part.text.includes(marker)),
    "The cloned account should stream the requested text");
});
