import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Inject a built-in at the Pi module boundary; this suite needs neither Pi nor npm peers.
const key = Symbol.for("custom-accounts-test");
const packages = new Map([
  ["@earendil-works/pi-coding-agent", ["getAgentDir"]],
  ["@earendil-works/pi-ai", ["createAssistantMessageEventStream"]],
  ["@earendil-works/pi-ai/providers/all", ["builtinProviders", "getBuiltinModelDataGeneratedAt"]],
]);
const hook = registerHooks({
  resolve(specifier, context, next) {
    const names = packages.get(specifier);
    if (!names) return next(specifier, context);
    const exports = names.map((name) => `export const ${name} = (...args) => globalThis[Symbol.for("custom-accounts-test")].${name}(...args);`);
    return { url: `data:text/javascript,${encodeURIComponent(exports.join("\n"))}`, shortCircuit: true };
  },
});
const { default: load } = await import("../index.ts");
hook.deregister();
delete process.env.PI_CUSTOM_ACCOUNTS_CONFIG;

function setup(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "custom-accounts-unit-"));
  t.after(() => { delete globalThis[key]; rmSync(dir, { recursive: true, force: true }); });
  const write = (file, data) => writeFileSync(join(dir, file), JSON.stringify(data));
  const model = { id: "model-1", provider: "base", name: "Bundled", baseUrl: "https://base.invalid" };
  const oauth = { name: "Base (Subscription)", login() {}, refresh() {}, toAuth() {} };
  globalThis[key] = {
    getAgentDir: () => dir,
    builtinProviders: () => [{ id: "base", baseUrl: model.baseUrl, auth: { oauth }, getModels: () => [model], ...overrides }],
    getBuiltinModelDataGeneratedAt: () => "2026-01-01T00:00:00Z",
    createAssistantMessageEventStream() {
      const events = [];
      let end;
      const result = new Promise((resolve) => { end = resolve; });
      return { push: (event) => events.push(event), end, result: () => result, events };
    },
  };
  write("custom-accounts.json", { providers: [{ id: "work", base: "base", name: "Work",
    baseUrl: "https://work.invalid", modelOverrides: { "model-*": { contextWindow: 123 } } }] });
  return { write, model, oauth };
}

test("clone reuses native OAuth and delegates with the built-in identity only for its own turns", async (t) => {
  const reply = { role: "assistant", provider: "base" };
  let delegated;
  const { oauth } = setup(t, {
    streamSimple(model, context, options) {
      delegated = { model, context, options };
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: "start", partial: { ...reply } };
          yield { type: "done", message: { ...reply } };
        },
        result: async () => reply,
      };
    },
  });
  let clone;
  load({ registerProvider: (provider) => { clone = provider; } });
  assert.equal(clone.auth.apiKey, undefined);
  assert.deepEqual(clone.auth.oauth, { ...oauth, name: "Work (Subscription)" });
  const messages = ["work", "base", "personal"].map((provider) => ({ role: "assistant", provider }));
  const options = { signal: new AbortController().signal };
  const stream = clone.streamSimple(clone.getModels()[0], { messages }, options);
  assert.equal((await stream.result()).provider, "work");
  assert.equal(delegated.model.provider, "base");
  assert.strictEqual(delegated.options, options);
  const ids = (turns) => turns.map((turn) => turn.provider);
  assert.deepEqual(ids(delegated.context.messages), ["base", "base:other-account", "personal"]);
  assert.deepEqual(ids(messages), ["work", "base", "personal"]);
  assert.deepEqual(ids([stream.events[0].partial, stream.events[1].message]), ["work", "work"]);
});

test("clone follows newer catalog data on refresh and keeps account overrides", async (t) => {
  const { write, model } = setup(t);
  const store = (lastModified, models) => write("models-store.json", { base: { lastModified, models } });
  const remote = { ...model, name: "Refreshed" };
  store("2025-01-01T00:00:00Z", [remote]);
  let clone;
  load({ registerProvider: (provider) => { clone = provider; } });
  assert.equal(clone.getModels()[0].name, "Bundled");

  store("2027-01-01T00:00:00Z", [remote, { ...remote, id: "model-2" }, { ...remote, provider: "foreign" }]);
  await clone.refreshModels({ publish: ({ update }) => update() });
  assert.deepEqual(clone.getModels(), [remote, { ...remote, id: "model-2" }].map((entry) => ({
    ...entry, provider: "work", baseUrl: "https://work.invalid", contextWindow: 123,
  })));
});
