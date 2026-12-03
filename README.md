# pi-custom-accounts

> Several accounts of the same built-in [pi](https://github.com/earendil-works) provider, side by side.

Got two Claude Pro/Max subscriptions? A personal and a team ChatGPT/Codex plan? pi ships one
`anthropic` and one `openai-codex` provider — so one login each. **pi-custom-accounts** clones any
built-in provider under a new id, so every account gets its own `/login` credential and its own
entry in the model picker, while models, auth flows and request behavior stay exactly those of
the built-in provider (and keep following pi upgrades).

```
/model  anthropic-work/claude-opus-5
/model  anthropic-personal/claude-opus-5
/model  openai-team/gpt-6-astra
```

## Features

- 🔑 **Separate credentials per account** — each clone has its own `auth.json` key and `/login` entry.
- 🧬 **Behaves like the original** — requests are delegated to the built-in provider *under its own id*
  and mapped back, so id-keyed behavior (Anthropic message threads, ChatGPT sign-in handling,
  thinking-signature replay, …) works identically.
- 📚 **Always-current models** — the built-in catalog plus pi's pi.dev catalog overlay
  (`models-store.json`), refreshed together with pi's own model refresh.
- 🛡️ **No accidental fallback** — OAuth-only by default; a clone never silently uses the base
  provider's env API keys (e.g. `ANTHROPIC_API_KEY`).
- 🎛️ **Per-model overrides** — tweak `contextWindow` or any other model field by exact id or `prefix*`.
- 🖼️ Image generation, classifiers and deferred (batch) requests are passed through when the base supports them.

## Install

```bash
pi install https://github.com/gee666/pi-custom-accounts.git
```

## Configure

Create `~/.pi/agent/custom-accounts.json` (start from
[`custom-accounts.example.json`](./custom-accounts.example.json)):

```jsonc
{
  "providers": [
    { "id": "anthropic-work", "base": "anthropic", "name": "Anthropic Work" },
    {
      "id": "openai-team",
      "base": "openai-codex",
      "name": "OpenAI Team (Codex Subscription)",
      "modelOverrides": { "gpt-6-astra*": { "contextWindow": 1050000 } }
    }
  ]
}
```

Then in pi:

1. `/reload` (after every edit of the JSON)
2. `/login anthropic-work` — once per account
3. `/model` and pick a model from the new provider

The config lives in your agent directory, **not** inside the package, so `pi update` / reinstalls
never touch it.

### Entry fields

| Field            | Required | Description |
|------------------|:--------:|-------------|
| `id`             | ✅ | New provider id; also the `auth.json` key. Must not clash with a built-in id. |
| `base`           | ✅ | Built-in provider to clone: `anthropic`, `openai-codex`, `openai`, … |
| `name`           |    | Display name. Default: `id`. |
| `loginName`      |    | `/login` label. Default: `name` + the built-in's suffix, e.g. `(Claude Pro/Max)`. |
| `auth`           |    | `oauth` (default) \| `apiKey` \| `both`. `apiKey` only uses a key stored via `/login`, never env vars. |
| `baseUrl`        |    | Endpoint override. |
| `modelOverrides` |    | `{ "<model-id or prefix*>": { ...fields } }` merged into matching models. |
| `enabled`        |    | `false` to skip the entry. |

### Config location

Looked up in this order:

1. `$PI_CUSTOM_ACCOUNTS_CONFIG`
2. `~/.pi/agent/custom-accounts.json`
3. `providers.json` next to `index.ts` (legacy, for local checkouts)

No config → the extension does nothing.

## How it works

Each entry is registered as a native pi-ai `Provider`:

- **Auth** reuses the built-in `auth.oauth` object as-is: pi owns the login, locked token refresh and
  `toAuth()`; only the label changes.
- **Requests**: the model and our own earlier assistant messages are rewritten to the base provider id
  before delegating; assistant messages that genuinely came from the base provider (another account,
  same session) are marked foreign so their signatures are not replayed. Streamed responses are mapped
  back to the clone id.
- **Models**: built-in catalog + the pi.dev overlay for the base provider, applied with the same
  "only if newer than the bundled data" rule as pi's `withRemoteCatalog`.

## License

MIT
