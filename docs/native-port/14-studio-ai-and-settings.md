# 14 — The Studio's AI, its settings and the agent's Studio tools

Written 4 December 2026, from the audit in [../mvs/STATUS.md](../mvs/STATUS.md). Details of what was planned:
[../mvs/modules/20-ai.md](../mvs/modules/20-ai.md) and [21-settings.md](../mvs/modules/21-settings.md). Step 1 repairs
something broken and is small; the rest adds what was never built. Size: **M to L**.

## Step 1: let the Studio's AI actions work (S to M) — broken today

The relay is built (`src/studio/desktop/api/ai.ts`, the web's own routes, model calls through Rust), but nothing sets
the provider. The Studio reads its own settings (`vendor/lib/ai/settings.ts`, localStorage `studio:ai:v2`); only the
web's Settings and Copilot screens write them, and neither is included. The default is Anthropic with no key and no
model. "Set up a provider" opens the IDE's settings, which have nothing for it.

1. Find where the IDE agent gets its provider, model and key (`src/store/inferenceSlice.ts`,
   `components/settings/panels.tsx`). Note that `domain/services/ai_auth.rs` `get_api_keys` returns nothing and
   `save_api_keys` stores nothing, so check how a cloud key really reaches the agent before relying on it.
2. Write that choice into the Studio's provider profile at start and on every change
   (`writeProviderSettings`), with the key held in the keychain (plan 13 step 3), not in the profile.
3. Check that Rust `egress` (`domain/studio/egress.rs`) allows the chosen address, including Ollama on this computer.
4. With no provider, the message's button must land on the IDE's AI settings.

**Check, in the real app, with Ollama and with one cloud provider:** a Model Builder canvas suggestion, a dashboard
question, and a Research analysis of one PDF each give an answer. The user has to provide the model server or key; a
real answer has never been seen on the desktop.

**Built (4 December).** Keys: plan 13 step 3. Bridge `aiChoice()`/`aiChanged()` (`src/studio/desktop/bridge.ts`,
`src/application/studio/aiChoice.ts`); the frame writes its connections with the web's own `writeProviderSettings`
(`host/aiProfiles.ts`, `host/aiSettings.ts`): Ollama on this computer (`<ollama>/v1`, OpenAI-compatible) and one per
provider with a key, the agent's model active, keys referenced as `ide.<name>` (the same keychain entry). Egress already
allows loopback for AI. "Set up a provider" opens Settings → Models & API Keys. Checked in the real window up to the
provider (D-17); **still to do: a real answer**, with the user's Ollama or key.

## Step 2: Hugging Face token (S)

Add `studio/huggingface/credential`, `models/search` and `models/detail` routes (plan 03 N-5), the token in the
keychain, handed to the Hub client in memory. Check: search with a token, and read a gated dataset.

## Step 3: a DLWAY Studio group in the IDE's settings (M)

Python environment, compute device, large-file threshold, EDA mode, data saver, Kaggle, Hugging Face, AI per-feature
switches (plan 21 §2). Overrides make the Studio read them. Include the hardware-acceleration setting of plan 12 here,
so there is one place. Check: plan 21's acceptance table.

## Step 4: Studio tools for the agent (M)

The ten tools in plan 20 §2, wrapping the web's capabilities, registered in `src/tool_registry.ts` through
`src/application/studio/` with a dynamic import. Tools that change the project ask for approval. Add the short
"DLWAY project" section to `src/system_prompt.ts`. Check: plan 20's acceptance table.

## Step 5: say what is off (S)

`src/studio/desktop/features.ts` (plan 02 H-10): cloud drives, buckets, database writes and the other unsupported
sources show "not on Desktop yet" in place of failing. The same for JavaScript code steps if step 1 of plan 13 or a
test shows they should not run.
