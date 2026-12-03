/**
 * pi-custom-accounts: extra accounts of built-in pi providers, configured in
 * ~/.pi/agent/custom-accounts.json (kept outside the package so updates never touch it).
 *
 * Each entry clones a built-in provider (`base`: "anthropic", "openai-codex", "openai", ...) under
 * a new id, so a second subscription account gets its own /login credential while auth flows,
 * models and request behavior stay those of the built-in provider and follow pi upgrades.
 *
 * Registered as a native pi-ai `Provider` (pi.registerProvider(provider)):
 *  - Auth reuses the built-in `auth.oauth` object as is: pi owns login, the locked refresh
 *    (with its AbortSignal) and `toAuth()`. OAuth only by default, so a second account never
 *    falls back to the base provider's env API keys (e.g. ANTHROPIC_API_KEY).
 *  - Requests are delegated to the built-in provider *with the built-in provider id* and the id
 *    is mapped back on the response. pi-ai keys behavior on `model.provider` (Anthropic message
 *    threads, ChatGPT sign-in handling for "openai", thinking-signature replay, ...), which a
 *    clone with a foreign id silently lost.
 *  - Models: the built-in catalog plus pi's pi.dev catalog overlay for the base provider
 *    (models-store.json), applied like pi's own withRemoteCatalog (only when newer than the
 *    built-in model data), re-read on every model refresh.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type {
  AnyModel,
  AssistantMessage,
  AssistantMessageEventStream,
  Model,
  Provider,
  ProviderAuth,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { builtinProviders, getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/all";

interface ProviderEntry {
  /** New provider id; also the auth.json key of its credential. */
  id: string;
  /** Built-in provider to clone, e.g. "anthropic", "openai-codex", "openai". */
  base: string;
  /** Display name. Default: id. */
  name?: string;
  /** /login label. Default: name + the built-in label's "(...)" suffix, e.g. "(Claude Pro/Max)". */
  loginName?: string;
  /** Auth methods to offer. Default "oauth". "apiKey" only accepts a key stored via /login. */
  auth?: "oauth" | "apiKey" | "both";
  /** Override baseUrl of the base provider. */
  baseUrl?: string;
  /** Per-model field overrides; key is a model id, or a prefix ending in "*". */
  modelOverrides?: Record<string, Record<string, unknown>>;
  /** Set false to skip this entry. */
  enabled?: boolean;
}

/** Config lookup order: env override, agent dir, legacy providers.json next to this file. */
function findConfigPath(): string | undefined {
  const candidates = [
    process.env.PI_CUSTOM_ACCOUNTS_CONFIG,
    join(getAgentDir(), "custom-accounts.json"),
    join(dirname(fileURLToPath(import.meta.url)), "providers.json"),
  ];
  return candidates.find((path): path is string => !!path && existsSync(path));
}
const MODEL_TYPES = new Set(["chat", "image", "classifier"]);

export default function (pi: ExtensionAPI) {
  const configPath = findConfigPath();
  if (!configPath) return; // nothing configured yet
  const config = JSON.parse(readFileSync(configPath, "utf8")) as { providers?: ProviderEntry[] };
  const builtins = new Map(builtinProviders().map((provider) => [provider.id, provider]));
  const seen = new Set<string>();

  for (const entry of config.providers ?? []) {
    if (entry.enabled === false) continue;
    if (!entry.id || !entry.base) throw new Error(`custom-accounts: entry needs "id" and "base": ${JSON.stringify(entry)}`);
    if (seen.has(entry.id) || builtins.has(entry.id)) throw new Error(`custom-accounts: duplicate or built-in id "${entry.id}"`);
    seen.add(entry.id);
    const base = builtins.get(entry.base);
    if (!base) throw new Error(`custom-accounts: unknown base provider "${entry.base}" for "${entry.id}"`);
    pi.registerProvider(cloneProvider(base, entry));
  }
}

function cloneProvider(base: Provider, entry: ProviderEntry): Provider {
  const id = entry.id;
  const name = entry.name ?? id;
  const baseUrl = entry.baseUrl ?? base.baseUrl;

  // --- provider id mapping between the clone and the built-in provider ---
  // Requests: our models and our own earlier replies become the base provider's. Replies that
  // really came from the base provider (same session, other account) must stay foreign, as before.
  const FOREIGN = `${base.id}:other-account`;
  const toBaseModel = <T extends AnyModel>(model: T): T => ({ ...model, provider: base.id });
  const toBaseContext = (context: TranscriptContext): TranscriptContext => ({
    ...context,
    messages: context.messages.map((message) => {
      if (message.role !== "assistant") return message;
      if (message.provider === id) return { ...message, provider: base.id };
      if (message.provider === base.id) return { ...message, provider: FOREIGN };
      return message;
    }),
  }) as TranscriptContext;
  const toCloneModel = <T extends AnyModel>(model: T): T => ({ ...model, provider: id });
  const fromBaseStream = (source: AssistantMessageEventStream): AssistantMessageEventStream => {
    const out = createAssistantMessageEventStream();
    const own = (message: AssistantMessage | undefined) => {
      if (message && message.provider === base.id) message.provider = id;
    };
    void (async () => {
      try {
        for await (const event of source) {
          own((event as { partial?: AssistantMessage }).partial);
          if (event.type === "done") own(event.message);
          if (event.type === "error") own(event.error);
          out.push(event);
        }
        const result = await source.result();
        own(result);
        out.end(result);
      } catch (error) {
        // Built-in streams report failures as `error` events; this is only a safety net.
        console.error(`[custom-accounts] ${id}: stream forwarding failed`, error);
        out.end();
      }
    })();
    return out;
  };

  // --- models ---
  const overrides = Object.entries(entry.modelOverrides ?? {});
  const applyOverrides = <T extends AnyModel>(model: T): T => {
    let result = model;
    for (const [key, patch] of overrides) {
      const hit = key.endsWith("*") ? model.id.startsWith(key.slice(0, -1)) : model.id === key;
      if (hit) result = { ...result, ...patch };
    }
    return result;
  };
  const baseModels = (): readonly AnyModel[] => (base.getAllModels?.() ?? base.getModels()) as readonly AnyModel[];
  const buildModels = (): AnyModel[] => {
    const merged = new Map<string, AnyModel>();
    for (const model of [...baseModels(), ...remoteCatalogOverlay(base.id)]) {
      merged.set(`${model.type ?? "chat"}\0${model.id}`, model);
    }
    return [...merged.values()].map((model) => applyOverrides(toCloneModel(
      baseUrl && model.baseUrl === base.baseUrl ? { ...model, baseUrl } : model,
    )));
  };
  let models = buildModels();
  const chatModels = () => models.filter((model) => (model.type ?? "chat") === "chat") as Model[];

  // --- auth ---
  const authMode = entry.auth ?? "oauth";
  const auth: ProviderAuth = {};
  if (authMode !== "apiKey") {
    const oauth = base.auth.oauth;
    if (!oauth) throw new Error(`custom-accounts: "${base.id}" has no OAuth login (set "auth": "apiKey")`);
    const suffix = /\([^()]*\)\s*$/.exec(oauth.name)?.[0];
    auth.oauth = { ...oauth, name: entry.loginName ?? (suffix ? `${name} ${suffix}` : name) };
  }
  if (authMode !== "oauth") {
    const apiKey = base.auth.apiKey;
    if (!apiKey) throw new Error(`custom-accounts: "${base.id}" has no API-key login`);
    auth.apiKey = {
      ...apiKey,
      name: `${name} API key`,
      // Only the key stored for this provider; never the base provider's environment variables.
      resolve: async (args) => (args.credential ? apiKey.resolve(args) : undefined),
    };
  }

  const remapFilter = <T extends AnyModel>(filter: ((m: readonly T[], c: never) => readonly T[]) | undefined) =>
    filter
      ? (candidates: readonly T[], credential: unknown) =>
        filter.call(base, candidates.map(toBaseModel), credential as never).map(toCloneModel)
      : undefined;

  return {
    id,
    name,
    baseUrl,
    headers: base.headers,
    auth,
    getModels: chatModels,
    getAllModels: () => models,
    // Mirror the pi.dev overlay that pi refreshed for the base provider. Nothing to fetch or persist.
    refreshModelsAuth: "configured",
    refreshModels: async (context) => {
      const next = buildModels();
      await context.publish({ update: () => { models = next; } });
    },
    filterModels: remapFilter(base.filterModels as never) as Provider["filterModels"],
    filterAllModels: remapFilter(base.filterAllModels as never) as Provider["filterAllModels"],
    stream: (model, context, options) =>
      fromBaseStream(base.stream(toBaseModel(model) as never, toBaseContext(context), options as never)),
    streamSimple: (model, context, options) =>
      fromBaseStream(base.streamSimple(toBaseModel(model), toBaseContext(context), options)),
    ...(base.fetchDeferred && {
      fetchDeferred: (model, handle, options) => fromBaseStream(base.fetchDeferred!(toBaseModel(model), handle, options)),
    }),
    ...(base.cancelDeferred && {
      cancelDeferred: (model, handle, options) => base.cancelDeferred!(toBaseModel(model), handle, options),
    }),
    ...(base.generateImages && {
      generateImages: (model, context, options) => base.generateImages!(toBaseModel(model), context, options),
    }),
    ...(base.classify && {
      classify: (model, context, options) => base.classify!(toBaseModel(model), context, options),
    }),
  } satisfies Provider;
}

/**
 * Models of pi's last pi.dev catalog refresh for a built-in provider (models-store.json), if that
 * catalog is newer than the model data shipped with pi; same rule as pi's withRemoteCatalog.
 */
function remoteCatalogOverlay(providerId: string): AnyModel[] {
  try {
    const store = JSON.parse(readFileSync(join(getAgentDir(), "models-store.json"), "utf8"));
    const entry = store?.[providerId];
    const generatedAt = getBuiltinModelDataGeneratedAt();
    const newer = generatedAt === undefined || (entry?.lastModified !== undefined && entry.lastModified > generatedAt);
    if (!newer || !Array.isArray(entry?.models)) return [];
    return (entry.models as AnyModel[]).filter((model) =>
      model && typeof model.id === "string" && model.provider === providerId && MODEL_TYPES.has(model.type ?? "chat"));
  } catch {
    return [];
  }
}
