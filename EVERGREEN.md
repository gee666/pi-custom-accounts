## Summary

- Run multiple accounts of one built-in Pi provider, each with its own login and model-picker identity.
- Use Pi's native `registerProvider(provider)` API; Pi owns credential storage, login, and refresh.
- Keep built-in request behavior by translating provider identities across the stream boundary.
- No private module imports; the on-disk `models-store.json` schema is an internal dependency.
- Main risks: credential fallback, wrong-account transcript replay, and catalog drift.

## Intent

A work account and a personal account should coexist without replacing the base provider or each
other's credentials. A clone should behave like the built-in account it delegates to, except for
its identity and configured overrides. User config lives outside the installed package.

## Pi integration (public APIs)

- `getAgentDir()` locates config; `pi.registerProvider(provider)` adds native `/login` and `/model` entries.
- Uses the exported `@earendil-works/pi-ai/providers/all` entry point for the built-ins and
  `createAssistantMessageEventStream()` to forward chat events under the clone's ID.
- Delegates OAuth callbacks, credential-based model filters and supported provider operations;
  uses native `refreshModels` and `context.publish({ update })` to update the cloned catalog.

## Internal Pi APIs

No private Pi methods, deep imports, or patches. The extension does read the internal
`models-store.json` `{ [providerId]: { lastModified, models } }` format and reproduces Pi's
`withRemoteCatalog` freshness rule using the exported `getBuiltinModelDataGeneratedAt()` helper.

## Weak points

- Built-ins can branch on provider ID. Same-clone history must map back to the base ID;
  genuine base-account history must remain foreign, so account-specific state isn't replayed.
- Catalog changes can quietly fall back to bundled models. Clone refresh reads Pi's cached
  overlay; it does not invoke the base provider's own discovery flow.
- Browser login and token rotation are not exercised by the suite, nor are image,
  classifier and deferred requests. Those still depend on Pi's native provider contracts.

## Tests

- Unit: verifies native OAuth callbacks are reused, only same-account turns remap to the base,
  streamed replies retain the clone ID, and refresh adopts newer models without losing overrides.
- Integration: installed Pi lists/selects two clones of one model, sends their distinct stored
  keys to a local Anthropic fixture, and does not list an uncredentialed clone via the base env key.
- E2E: installed Pi calls the configured live model through a clone alone and checks that the
  reply is attributed to that clone. Copies only the chosen credential into a temporary agent dir;
  OAuth needs a fresh login so the test does not rotate a copy of the real refresh token.
- Run `npm run test:evergreen` with Node 22.15+ and `EVERGREEN_E2E_MODEL=provider/model[:thinking]`
  for an authenticated built-in provider. `EVERGREEN_PI_BIN` selects Pi (default: `pi` on `PATH`).

## Relevant changelog topics

Native provider registration, `/login` and provider-scoped auth, OAuth refresh/locking and
account filters, transcript normalization and signature replay, model catalog storage/freshness,
and CLI model selection or structured output changes.
