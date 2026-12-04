import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { fixture, prompt } from "./pi.mjs";

const model = "claude-haiku-4-5";

test("Pi selects two clones of the same model and sends each account's stored key", async (t) => {
  const { write, pi } = fixture(t, { PATH: process.env.PATH, ANTHROPIC_API_KEY: "base-env-key" });
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push([new URL(req.url, "http://localhost").pathname, req.headers["x-api-key"], JSON.parse(body).model]);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of [
      { type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", model,
        content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "fixture reply" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const ids = ["anthropic-work", "anthropic-personal"];
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  write("custom-accounts.json", {
    providers: [...ids, "anthropic-unconfigured"].map((id) => ({ id, base: "anthropic", auth: "apiKey", baseUrl })),
  });
  write("auth.json", Object.fromEntries(ids.map((id) => [id, { type: "api_key", key: `${id}-key` }])));

  for (const id of ids) {
    const reply = await prompt(pi, `${id}/${model}:off`, "Say hello.");
    assert.equal(reply?.stopReason, "stop", reply?.errorMessage);
    assert.equal(reply.provider, id);
    assert.equal(reply.model, model);
    assert.deepEqual(reply.content, [{ type: "text", text: "fixture reply" }]);
  }
  assert.deepEqual(requests, ids.map((id) => ["/v1/messages", `${id}-key`, model]));

  const listed = await pi(["--list-models", model]);
  assert.equal(listed.code, 0, listed.stderr || listed.stdout);
  const visible = listed.stdout.split("\n").map((line) => line.trim().split(/\s+/))
    .filter(([, id]) => id === model).map(([provider]) => provider).sort();
  assert.deepEqual(visible, ["anthropic", ...ids].sort(),
    "The base env key may enable the base, but must not enable an unconfigured clone");
});
