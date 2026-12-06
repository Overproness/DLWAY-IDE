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

**Done 4 December.** One Hugging Face token for the whole Studio, in the system keychain
(`dlway.studio.huggingface`): `overrides/lib/huggingface/token.ts` keeps the web file's exports but hands out a
stand-in; the frame's `fetch` sends any request carrying the stand-in through Rust (`platform/net/huggingface.ts`),
only to `huggingface.co`/`hf.co` hosts, and Rust adds the real token on the first host only. A token an older build
kept in IndexedDB moves to the keychain. Routes `credential` (GET, POST, DELETE), `models/search`, `models/detail`
(`desktop/api/huggingface.ts`). Real window: saved a token (201), the page and its storage never held it,
`whoami-v2` through the page's own `fetch` reached Hugging Face with it (401 for the fake token), the stand-in to
another host was refused, delete cleared the keychain; model search answers. Not checked: a gated dataset with a real
token (needs the owner's). "Sign in with Hugging Face" (OAuth popup) is not wired on the desktop; pasting a token is.

**Found on the way: every streamed answer through Rust could arrive empty.** `platform/egress.ts` closed the body when
the `egress_stream` command returned, but channel messages can arrive after that (large chunks are fetched
separately), so `response.json()` read nothing. The body now ends with Rust's `{done: true}` message. This affected
the Studio's AI answers, Kaggle and database routes and the Hugging Face routes; the 13/14.1 checks only looked at
status codes.

## Step 3: a DLWAY Studio group in the IDE's settings (M)

Python environment, compute device, large-file threshold, EDA mode, data saver, Kaggle, Hugging Face, AI per-feature
switches (plan 21 §2). Overrides make the Studio read them. Include the hardware-acceleration setting of plan 12 here,
so there is one place. Check: plan 21's acceptance table.

**Done in part, 4 December.** Settings → DLWAY Studio now has three pages: Hardware Acceleration (plan 12), **Data
Sources** (Kaggle key or token, Hugging Face token: saved to the keychain under the names the Studio's routes read, so
the Data Hub uses them without asking again) and **Data** (the Studio's data saver, kept under its own storage key,
which the frame shares with the IDE window; ONNX Runtime's state with "Download now"). Real window: keys saved in
Settings showed as saved credentials in the Data Hub's Kaggle and Hugging Face routes. Inference follows the hardware
setting ("CPU only" keeps it off the GPU).

**Later on 4 December:** the Data page also sets the Data Hub's overview (EDA) mode, under the web's own
`studio:editorSettings` key, and a fourth page, **Studio AI**, has the web's seven AI switches (all, model, Studio
Agent, Copilot, Research, inline completions, local assistants), written both where the Studio's pages check
(`dlway:ai-switches`) and where its AI routes do (`dlway.desktop.ai-policy`)
(`src/infrastructure/studio/studioPreferences.ts`, tests in `src/infrastructure/__tests__/studioPreferences.test.ts`).
The frame follows both without a reload (`desktop/host/sharedSettings.ts`, `storage` events): a feature turned off
stops its requests under way. Real window: `edaMode` on the Data Hub followed Off, Complete and Quick; turning All
Studio AI off reached the frame (its policy event fired, `/api/studio/ai/settings` answered `off: ["all"]`), and the
features that need it said so. Left out on purpose: the large-file threshold (the Data Hub has none until linked
imports, plan 03 step 2) and a remote Jupyter server (the Studio's own "Connect compute" dialog does it, per window
session, as on the web).

## Step 4: Studio tools for the agent (M)

The ten tools in plan 20 §2, wrapping the web's capabilities, registered in `src/tool_registry.ts` through
`src/application/studio/` with a dynamic import. Tools that change the project ask for approval. Add the short
"DLWAY project" section to `src/system_prompt.ts`. Check: plan 20's acceptance table.

**Built 4 December.** Fourteen tools in the IDE agent's registry (`application/studio/studioAgentTools.ts`, added to
`ALL_TOOLS`): `dlway_inventory`, `dlway_inspect_asset`, `dlway_profile_dataset`, `dlway_describe_design`,
`dlway_explain_design`, `dlway_edit_design`, `dlway_save_prepflow`, `dlway_list_pipelines`, `dlway_inspect_pipeline`,
`dlway_run_pipeline`, `dlway_read_dashboard`, `dlway_configure_dashboard` run the web Studio Agent's capabilities in
the Studio frame on the open project (`desktop/host/agentCapabilities.ts`; frame API `agentCapabilities()`,
`runAgentCapability()`), with the capability's own input schema (zod → JSON Schema, asked for when the tools load;
the IDE's shorter schema until then) and its own checks, under the Studio AI switches (Settings → DLWAY Studio →
Studio AI → Studio Agent). `dlway_open` shows a module; `dlway_train_gpu` starts a PyTorch run of an exported design
(`portable_run_start`). Tools that change the project (edit a design, save a flow, run a pipeline, configure a
dashboard, train) ask first in the IDE's tool-permission dialog, which now also answers requests the window makes
(`lastToolPermissionAnswer`); modes that accept everything (YOLO, the autonomous modes) skip it as for the IDE's other
tools. `studio.discover` is not offered: it lists the web's other capabilities, which the IDE's agent cannot call. The
system prompt gains a "DLWAY project" section (layout, which tools to use first, the project's Python and GPU).
Real window, the tools called as the agent's loop calls them (`executeToolCall`): the inventory (108 assets), Iris
profiled (150 rows, 5 columns), the design described and explained ("131 weights, most in Dense 1"), pipelines and the
dashboard read; a Dropout added after Dense 1 and removed again; in Ask mode the permission dialog showed
`dlway_edit_design` with its arguments and Deny stopped it; a training run started on CUDA; a wrong input came back
with the schema's message.

**With a real model, 5 December.** The agent's loop had become a single completion, so no model saw these tools; with
a local Ollama model the loop now runs in Rust and the tools in the window (`src-tauri/src/domain/ai/engine/
tool_loop.rs`, `src/application/agent/windowTools.ts`, decision D-22). qwen2.5:7b answered "which datasets, and how
many rows and columns has mnist10k" with `dlway_inventory` and `dlway_profile_dataset` in 51 s, and the dashboard
question with `dlway_read_dashboard` in 50 s; qwen3.5:9b answered the first in 236 s. In Ask mode a write asked first
(Deny: nothing written; Allow: written); Planning refused it. The inventory now reads as lines grouped by kind, and
`dlway_profile_dataset` takes a dataset's name or a version's id (docs/mvs/spikes.md, "The agent and the Studio's AI
on a local Ollama"). Left: the plan's acceptance prompts.

**Cloud providers, 6 December** (plan 19 C, decision D-31). The loop is now one loop over three wires (`engine/wire.rs`):
Ollama's own, OpenAI's chat completions (OpenAI, Gemini's compatible endpoint, any URL ending in `/v1`, Ollama's `/v1`
included) and Anthropic's Messages. Cloud models get every tool the IDE sends; a provider with no saved key says so
before a request. Run for real through Ollama's `/v1` (qwen2.5:7b called the tool and answered in 5 s); the three cloud
endpoints were only tested on recorded streams, as no keys were given.

## Step 5: say what is off (S)

`src/studio/desktop/features.ts` (plan 02 H-10): cloud drives, buckets, database writes and the other unsupported
sources show "not on Desktop yet" in place of failing. The same for JavaScript code steps if step 1 of plan 13 or a
test shows they should not run.
