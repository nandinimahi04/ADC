# ADC – Product & Completion Plan

_Revision 2 — 2026-12-05. Replaces the academic-only plan (revision 1, same day)._
_Based on inspection of `main` at `5b0c73e` plus the uncommitted working tree. Planning only: nothing in this document has been implemented unless marked ✅._

**Status legend**

| Mark | Meaning |
|---|---|
| ✅ Implemented | Exists in the code and was inspected (tests noted where run). |
| 🟡 Partial | Some code exists, but it is incomplete, unvalidated or not usable by end users yet. |
| ⬜ Planned | In scope for the academic project or the 1.0 public release. Not started. |
| 🔮 Future | After 1.0. Not committed. |

---

## 1. Revised vision

**AI Desktop Controller (ADC)** is a free, privacy-focused, local-first system that lets a person control and automate one or more of their own Windows laptops from one Android phone. They can type or speak, and the AI runs locally on each laptop.

Product principles:

1. **Free core.** Installing the Android app and the Windows agent, pairing, automation and local AI cost the user nothing. No subscription, no paid AI API, no mandatory account.
2. **Local-first.** Phone ↔ laptop traffic stays on the LAN. AI inference runs on the laptop. Nothing leaves the user's devices unless the user does something that needs the internet (e.g., a web search in the browser).
3. **Works offline.** Basic automation works with no internet. AI works offline once a model has been downloaded.
4. **Safe by construction.** The AI proposes structured steps. Only allowlisted, validated, and (where risky) user-confirmed steps run. It never gets a shell.
5. **Runs on ordinary laptops.** No GPU or large RAM assumed. Without a model, the rule-based assistant still works.
6. **Easy to install.** A non-technical user can install, pair with a QR code, and optionally set up AI through a wizard.
7. **Replaceable AI layer.** Runtime and model are swappable through configuration, not redesign.

One-line definition: _ADC is a free, local-first mobile app and Windows agent that let one person securely control and automate their own laptops with natural language and voice, using AI that runs on their own hardware._

---

## 2. Product requirements

### 2.1 Functional

| ID | Requirement | Status |
|---|---|---|
| F1 | PIN-protected Android app | ✅ |
| F2 | QR pairing of a laptop with a unique credential per laptop | ✅ (agent + app); 🟡 not validated on a physical device |
| F3 | Manage several paired laptops (list, rename, disconnect, history) | ✅ storage and settings pages; 🟡 only one "active" laptop at a time |
| F4 | Select one, several or all laptops as targets | ⬜ |
| F5 | App control: open/close Chrome, Edge, Firefox, VS Code, Notepad, Calculator | ✅ (closes only processes ADC launched) |
| F6 | Power: shutdown, restart, lock, sleep (with confirmation) | ✅ |
| F7 | System info: CPU, temperature, RAM, battery, uptime | ✅ |
| F8 | Files in allowed roots: drives, list, open, close, create folder, rename, delete | ✅ |
| F9 | Keyboard and mouse control | ✅ (nut-js) |
| F10 | Media keys (play/pause, next, volume) | ⬜ |
| F11 | File search (by name/extension) | ⬜ |
| F12 | Browser automation: open URL, search, navigate, tabs, read page | ⬜ (today only "open browser") |
| F13 | Chat assistant with rule-based parsing | ✅ (`chat-rules.ts`, on the phone) |
| F14 | Local-LLM planning of free-form commands | ⬜ |
| F15 | Summarise page / document | ⬜ |
| F16 | Tasks: create, monitor, cancel, retrieve results | ⬜ (today: one request = one action; command history only) |
| F17 | Parallel tasks on several laptops with combined results | ⬜ |
| F18 | Voice input/output in English, Hindi and Marathi | ⬜ |
| F19 | Command history on the phone with retention setting | ✅ |
| F20 | Desktop UI on the laptop: dashboard, devices, pairing QR, logs, settings | ✅ served by the agent at `https://localhost:<port>/ui/` with a local admin session (Phase 0); specs 25/25 |
| F21 | Windows installer with AI setup wizard | ⬜ |

### 2.2 Non-functional

| ID | Requirement |
|---|---|
| N1 | Every core feature works without an internet connection (except model download and web browsing). |
| N2 | No feature in the core requires a paid service, paid API or account. |
| N3 | The agent must stay responsive with no AI model, or when a model fails to load. |
| N4 | AI features must check free RAM/disk before loading anything and degrade to the rule-based assistant. |
| N5 | No telemetry by default. Optional diagnostics only with explicit opt-in. |
| N6 | All phone ↔ laptop traffic encrypted (TLS) and certificate-pinned. |
| N7 | Works on Windows 10 22H2 and Windows 11, x64. ARM64 is 🔮. |
| N8 | Android 8.0+ (to be confirmed against Capacitor 8 `minSdkVersion`). |
| N9 | Logs never contain tokens, PINs, typed text, file contents or full chat messages. |
| N10 | Every API is versioned. Phone and agent check compatibility on connect. |

---

## 3. Existing implementation (verified 2026-12-05)

### 3.1 Desktop Agent — `Desktop_Agent/desktop-agent` (Node 22, Express 5, `node:sqlite`)

| Area | What exists | Status |
|---|---|---|
| Server | `server.js`: security headers, LAN-only guard, CORS validator, rate limiter, body sanitiser, `/health`, graceful shutdown | ✅ |
| Pairing | `POST /pair` (localhost only) creates the QR. `POST /pair/verify`, `/pair/refresh`, `/pair/status`, `/pair/unpair`. Lockout per IP (`pairing_attempts`) | ✅ |
| Auth | Random tokens stored hashed (`auth_sessions`), TTL + idle expiry, rotation, per-device revocation (`auth.service.js`) | ✅ |
| Confirmation | Single-use challenge tokens bound to operation + argument hash (`confirmation.service.js`) | ✅ |
| TLS | HTTPS if `data/tls/server.crt/.key` or env paths exist. Fingerprint exposed for pinning. **Without a certificate it falls back to plain HTTP**, and the phone (cleartext disabled, fingerprint required in QR) can then not pair | 🟡 no automatic certificate creation |
| DPAPI | `dpapi.util.js`: master key protected with DPAPI **CurrentUser** scope via PowerShell, ACL restricted to owner | ✅ (CurrentUser scope matters for installation — §10.3) |
| Apps | `application.service.js`: fixed candidate paths, PID-tracked close | ✅ |
| System | power, info, temp cleanup | ✅ |
| Files | `file.service.js`: allowed roots, path validation, symlink/junction protection | ✅ |
| Input | `input.service.js` via `@nut-tree-fork/nut-js` | ✅ |
| Storage | `data/adc.sqlite`: `paired_devices`, `auth_sessions`, `command_history`, `app_settings`, `pairing_attempts`, `confirmation_challenges` | ✅ |
| Tests | `tests/backend.test.js` — **20/20 pass** (run 2026-12-05) | ✅ |
| AI / tasks / browser / media / search | — | ⬜ |
| API versioning | Routes are unversioned (`/system`, `/files`, …) | ⬜ |

### 3.2 Desktop UI — `Desktop_Agent/desktop-ui` (Angular 19)

Dashboard, devices, pairing (QR + pairing PIN), logs, settings, theme. ✅.
Spec tests: the whole suite failed to compile because `dashboard.component.spec.ts` had been overwritten with a copy of the settings page HTML (commit `1327436`), and the app spec still asserted CLI scaffold placeholders. Fixed in Phase 0 (§14).

### 3.3 Mobile app — `Mobile_Application/ai-desktop-controller` (Ionic 8, **Angular 20.3**, Capacitor 8)

| Area | What exists | Status |
|---|---|---|
| Auth | PIN create/confirm/login/change, PIN hashing (`pin.util.ts`) | ✅ |
| Pairing | Barcode scanner, QR must carry the TLS fingerprint | ✅ |
| Transport | `PinnedHttpPlugin.java` / `PinnedHttpClient.java` + `pinned-transport.service.ts`. `cleartextTrafficPermitted="false"` | ✅; 🟡 not validated on a physical device |
| Secure storage | `SecureStoragePlugin.java` (Android Keystore) + `secure-storage.service.ts` | ✅; 🟡 persistence across restarts not validated on device |
| Devices | `paired-devices.service.ts`: several paired laptops, **one active** | 🟡 |
| Chat | `chat-rules.ts` (regex intents) + `chat-engine.service.ts` (runs intents, confirmation flow) | ✅ rule-based only |
| Control | Control page, keyboard panel | ✅ |
| History | SQLite on the phone, retention setting | ✅ |
| Telemetry / analytics | None found in `src` or `package.json` | ✅ (good — keep it that way) |
| App identity | `appId` / `applicationId` = **`io.ionic.starter`**, `versionCode 1`, Java package `io.ionic.starter` | 🟡 must change before any public release (cannot change after Play publication). **Recommended permanent id: `io.github.nandinimahi04.adc`** — tied to a namespace the developer already controls (GitHub Pages domain `nandinimahi04.github.io`), free, no domain purchase. If a custom domain is bought later, it still stays valid. Change only after approval (touches `capacitor.config.ts`, `android/app/build.gradle` `namespace`/`applicationId`, the Java package folder, and resets Keystore-stored tokens on test devices because it is a new app) |

### 3.4 Repository and environment

- ✅ Phase 1/1.1 work committed in Phase 0 (8 logical commits on `main`, not pushed). Pre-commit snapshot kept on local branch `backup/pre-phase0-2026-12-05`.
- ✅ Agent runtime files in `data/` (SQLite + WAL/SHM, device identity, DPAPI key, TLS key) are git-ignored by exact name; the per-machine `src/config/device-identity.json` is no longer tracked.
- ✅ `README.md` written (setup, TLS for development, configuration, tests).
- Dev machine (inspected 2026-12-05, Phase 2): Intel i5-12450HX (8 cores / 12 threads), **11.7 GB RAM** (≈2 GB free in normal use), **NVIDIA RTX 2050 4 GB** (CUDA 8.6, driver 581.86) + Intel UHD 770, WSL 2.7.14 with Ubuntu (WSL 2, stopped), hypervisor present. **Docker Desktop is not installed.** **C: has only ~2 GB free** (D: ~111 GB). Ollama 0.34.0 is installed natively with `llama3.2` (3B, 2.0 GB) and `llama3` (8B, 4.7 GB) already on disk under `%USERPROFILE%\.ollama\models` (downloaded before this project phase; nothing was downloaded in Phase 2). Hardware tier: **mid**.

---

## 4. Free and local-first architecture

```
 Android phone (ADC app)                         Windows laptop N (one per laptop)
 ┌──────────────────────────────┐   LAN, TLS    ┌───────────────────────────────────────┐
 │ PIN, Keystore tokens per     │◄────────────►│ ADC Agent (user session, Node)        │
 │ laptop, chat + history       │  pinned cert  │  ├ REST API /v1  (auth, rate limit)   │
 │ (SQLite, phone only)         │               │  ├ Tool registry (allowlist + schema) │
 │ Rule parser (offline)        │               │  ├ Task engine (steps, cancel)        │
 │ Device selector, fan-out,    │               │  ├ AI module ──► LLM provider ─┐      │
 │ combined results             │               │  ├ Hardware profiler          │      │
 │ Voice (on-device STT/TTS)    │               │  └ Desktop UI (localhost)      │      │
 └──────────────────────────────┘               │                 Ollama 127.0.0.1:11434│
                                                │                 models on local disk  │
                                                └───────────────────────────────────────┘
          No cloud backend. No account. No relay server.
```

Rules:

1. **No ADC server exists.** The phone talks directly to each agent on the LAN. Pairing, auth and tasks are peer-to-peer.
2. **Each laptop is self-contained.** It has its own identity, credentials, settings, AI runtime, model choice and hardware tier. Laptops never talk to each other.
3. **The internet is used only when** the user downloads a model or an update, or asks for a web action (search, open URL).
4. **Remote access (outside the LAN) is 🔮.** It will be done by letting the user add their own VPN range (e.g., a WireGuard or Tailscale subnet) to the LAN guard's allowed networks. No ADC relay, no port forwarding guidance.
5. **Chat lives on the phone.** The laptop receives only the single command it must plan, and keeps only task step records (tool, status, short result), not conversations.

---

## 5. Ollama integration architecture (🟡 Phase 2: core implemented)

Implemented in Phase 2 (2026-12-05): `src/ai/` — `models.catalog.js` (verified models only), `tools.js` (allowlist + risk), `plan.schema.js` (strict validator + Ollama `format` schema), `hardware.js` (tiers), `providers/ollama.provider.js` (loopback-only, never pulls, structured output, temperature 0), `providers/none.provider.js`, `ai.service.js`; routes `GET /ai/status` and `POST /ai/plan` (no `/v1` prefix yet — that is the Phase 3 API versioning item). The phone (`ai-plan.ts`, `chat-engine.service.ts`) maps plans onto the rule-based `Intent` types and executes them through the existing typed routes after the user says "yes". Docker Compose for an optional Ollama container: `docker/compose.yaml`. Not yet: summariser, `GET /ai/models`, model install/verify from the Desktop UI, Ajv (the validator is hand-written, no new dependency), one repair retry (a bad plan is discarded instead), `/v1/tasks` task engine. The table below is the original design.

### 5.1 Layers on the agent

| Module (planned path) | Responsibility |
|---|---|
| `src/ai/providers/llm-provider.js` | Interface: `health()`, `listModels()`, `ensureLoaded(model)`, `unload(model)`, `chat({messages, schema, options, signal})`. |
| `src/ai/providers/ollama.provider.js` | Calls Ollama's local HTTP API on `127.0.0.1:11434` only. Uses `format: <JSON schema>` for structured output, `keep_alive` for loading/unloading, timeouts via `AbortController`. |
| `src/ai/providers/none.provider.js` | Used when AI is off or unavailable. Always reports "unavailable"; callers fall back to rules. |
| `src/ai/models.catalog.json` | Approved models only: id, Ollama tag, license (SPDX), source URL, size on disk, minimum RAM, tier, languages tested, eval score. **Only models in this catalog can be selected.** |
| `src/ai/hardware.profiler.js` | RAM total/free, CPU cores, AVX2, free disk on model drive, GPU/VRAM as reported by Ollama. Produces the tier (§7). |
| `src/ai/tool-registry.js` | One entry per tool: name, description, JSON schema for args, risk (`safe` / `confirm` / `blocked`), handler that calls an existing service. |
| `src/ai/planner.service.js` | Prompt + tool list → provider → plan JSON → Ajv validation → one repair retry → plan. Never executes. |
| `src/ai/summarizer.service.js` | Summarise text. **Has no tools** — it can only return text (prompt-injection isolation, §9.3). |
| `src/routes/ai.routes.js` | `GET /v1/ai/status`, `GET /v1/ai/models`, `POST /v1/ai/plan`, admin-only (localhost) model install/remove/verify. |

### 5.2 Request flow

`phone text → rule parser (phone) → [no match] → POST /v1/ai/plan → planner → validated plan → phone shows plan → user runs → POST /v1/tasks → task engine re-validates each step → risky step needs confirmation token → existing service → result`

### 5.3 Model management

- Models are stored where the user chooses in the wizard. Default `%LOCALAPPDATA%\ADC\models`; `OLLAMA_MODELS` is set to it. (`D:\ADC_Models` is just this development machine's choice — most users have no `D:`.)
- Download only on explicit user action, after showing size and license. Progress comes from Ollama's pull stream.
- Verification: compare the digest Ollama reports with the catalog. Then run a 3-prompt smoke test (valid JSON, correct tool, latency recorded).
- Unload after idle (`keep_alive`, default 5 min, configurable). Refuse to load if free RAM < model RAM + safety margin.
- **Ollama is not bundled.** The wizard detects it. If missing, it links to or launches the official installer with the user's consent. Ollama updates on its own channel.
- Alternative provider for 🔮: `llama.cpp` server (MIT), through the same interface.

---

## 6. AI model licensing strategy

### 6.1 Policy

1. Only models whose weights are under **Apache-2.0 or MIT** can be the default. A custom license (Llama, older Gemma, Qwen Research/Qwen License) requires a written review and is never the default.
2. ADC does **not redistribute weights**. Users pull them from the Ollama registry. Each catalog entry still records license, source and required notices, and the app shows them before download.
3. License is checked against the **model's own LICENSE file on the official repository**, not blog posts or the Ollama tag name. Different sizes of one family can have different licenses.
4. ADC's own code gets an OSI license (recommended: **Apache-2.0**, for its patent grant). Every dependency license is listed in `THIRD_PARTY_NOTICES`.

### 6.2 Findings (from web research on 2026-12-05 — still to be confirmed against each official LICENSE file)

| Model | License found | Verdict |
|---|---|---|
| `qwen2.5:3b-instruct` (revision-1 choice) | **Qwen Research License — non-commercial** (research/evaluation only) | ❌ **Dropped as default.** Fine for private experiments only. |
| Qwen2.5 other sizes (0.5/1.5/7/14/32B) | Apache-2.0 (72B: Qwen License) | Usable, but superseded |
| Qwen3 (0.6B–32B dense, 30B-A3B) | Apache-2.0 | ✅ candidate |
| **Qwen3.5 small (0.8B, 2B, 4B, 9B)** — Mar 2026 | Apache-2.0 (confirmed on the 0.8B card; 2B/9B pages not fully read) | ✅ **lead candidate** |
| **Gemma 4 (E2B, E4B, 26B MoE, 31B)** — Apr 2026 | Apache-2.0 (Google announcement; earlier Gemma used the custom Gemma terms) | ✅ **lead candidate** |
| IBM Granite 4.0 (350M, 1B, 3B micro, 7B-A1B tiny-h, 32B-A9B small-h) / 4.1 | Apache-2.0 | ✅ candidate (strong tool-calling focus; Indic quality unknown) |
| Phi-4-mini-instruct | MIT on the official Hugging Face card | ✅ licence OK; Hindi not documented |
| Llama 3.x | Llama Community License (custom: attribution, use policy, MAU limit) | ⚠️ not default |
| Mistral/Ministral | Varies by model (Apache-2.0 for some, research license for others) | Check per model |

### 6.3 Shortlist for the evaluation (Phase 2) — no downloads until approved

| Tier | Candidates (Q4 quantisation) | Approx. disk (to measure) |
|---|---|---|
| Mid, small | Qwen3.5-2B, Gemma 4 E2B, Granite 4.0 1B/3B | ~1–2 GB |
| Mid, default | **Qwen3.5-4B**, **Gemma 4 E4B**, Phi-4-mini | ~2.5–3.5 GB |
| High | Qwen3.5-9B, Granite 4.x 8B | ~6 GB |

Selection criteria, scored on a fixed evaluation set (`tests/ai-eval/*.json`, ~150 commands: 60 English, 45 Hindi, 45 Marathi, including multi-step and adversarial cases):

1. Valid plan JSON rate (with Ollama `format` schema).
2. Correct tool + arguments rate.
3. Refusal / no-tool rate on unsafe or unclear input.
4. Hindi and Marathi intent accuracy.
5. Time to first plan on CPU only (target < 8 s on a mid-tier laptop) and peak RAM.
6. Licence (gate, not a score).

### 6.4 Open licensing questions

1. Confirm the official LICENSE for every exact tag chosen (Qwen3.5-2B/4B/9B, Gemma 4 E2B/E4B, Granite tags).
2. Check whether the Ollama library build for each tag carries the same license blob as upstream.
3. Check whether any notice or attribution must be shown in the app (Apache-2.0 requires keeping NOTICE files if the upstream repo has one).
4. Confirm licenses of ADC's runtime dependencies, especially `@nut-tree-fork/nut-js` and its native libraries.
5. Speech recognition: confirm whether Android on-device recognition for `hi-IN` / `mr-IN` works offline on typical phones, or silently uses Google's online service (privacy and offline impact).

### 6.5 Written review: Llama 3.2 3B (Phase 2, 2026-12-05)

Reviewed from the licence and policy texts bundled with the installed Ollama model (`llama3.2:latest`, layers `sha256:fcc5a6be…` = LLAMA 3.2 COMMUNITY LICENSE AGREEMENT, release 2024-09-25; `sha256:a70ff7e5…` = Llama 3.2 Acceptable Use Policy).

- Commercial use and free redistribution of a product **are permitted**. Conditions: if Llama materials are distributed, include the licence and prominently display "Built with Llama"; follow the Acceptable Use Policy; products above 700 million monthly active users need a separate licence.
- The EU clause in the policy applies only to the **multimodal** Llama 3.2 models; the 3B model is text-only.
- ADC does not redistribute weights (users pull them into their own Ollama), but the app shows "Built with Llama" next to every AI plan and in the Desktop UI to be safe.
- Verdict: **allowed, opt-in only**, consistent with §6.1 — it is a custom (non-OSI) licence, so `defaultEligible: false`; `ADC_AI_MODEL` has no default and the tier recommendation never suggests it.
- `llama3` (8B, also on disk) is **not** in the catalogue: 4.7 GB does not fit the 4 GB GPU and RAM is tight on this machine.
- Default-eligible (Apache-2.0 / MIT) candidates from §6.3 still need a download approval before they can be evaluated and added.

---

## 7. Hardware compatibility strategy (🟡 tiers implemented in Phase 2)

Implemented: `src/ai/hardware.js` — RAM (`os.totalmem`), CPU threads, NVIDIA GPU/VRAM via `nvidia-smi` (no shell, 5 s timeout). basic: < 8 GB RAM and no ≥ 4 GB GPU; mid: ≥ 8 GB RAM or ≥ 4 GB VRAM; high: ≥ 16 GB RAM and ≥ 8 GB VRAM. Not yet: AVX2 and free-disk checks, calibration run, free-RAM guard before loading. Measured on the dev machine (mid tier, RTX 2050): llama3.2 3B ran on CUDA; first plan 1.6–8.5 s (model load), then a median of ~0.8 s per plan.

The agent never assumes hardware. At first run and when the AI settings page opens, the profiler measures the machine. The wizard then runs a **30-second calibration** (one plan prompt) with the chosen model, and keeps that model only if it meets the latency target.

| Tier | Detected (initial thresholds, to be tuned from tests) | Behaviour |
|---|---|---|
| **Basic** | < 8 GB RAM, or no AVX2, or < 5 GB free disk, or user chose "no AI" | Rule-based assistant only. All automation works. AI menus show "not available on this laptop" with the reason. No Ollama required. |
| **Mid** | 8–16 GB RAM, CPU only | One small quantised model (2–4B). Loaded on demand, unloaded after idle. One request at a time. Refuses to load if free RAM is too low; the request falls back to rules. |
| **High** | ≥ 16 GB RAM, or a GPU with ≥ 6 GB VRAM detected by Ollama | Larger model (8–9B) for complex multi-step planning and summaries. User can still pick a smaller one. |

Failure handling: any AI error (Ollama not running, model missing, out of memory, timeout) returns a structured "AI unavailable" result. The phone shows it and continues with the rule parser. The agent process never depends on Ollama to start.

Each laptop reports its tier and current model through `GET /v1/ai/status`. The phone shows a per-laptop "AI: Basic / Mid / High" badge. Multi-laptop plans can be planned on the laptop that has the best tier (§8).

---

## 8. Multi-laptop architecture

Clarification: **one phone controls many laptops.** Verified in Phase 0: through the pairing API each laptop has **exactly one controller at a time** — pairing a new phone revokes the previous phone's token (sessions are keyed by the laptop's deviceId). The database and auth layer can hold several controller sessions (unit-tested via direct session creation), but this is not exposed and is not a goal.

| Capability | Design | Status |
|---|---|---|
| Independent agents and credentials | One token per laptop, stored per laptop in the Keystore | ✅ |
| Per-laptop authorisation | Permissions column on the agent (`permissions_json`, role `controller`) | ✅ (one role only) |
| Online/offline | Phone polls `/health` per laptop every 15 s while open; exponential backoff | ⬜ |
| Target selection | Device chips in chat and dashboard: one / several / all. Default = last used | ⬜ |
| Planning | Phone sends text to the **planner laptop**: the selected laptop, or for several targets the one with the best AI tier. Plan steps carry a `target` deviceId from the list the phone supplies. If no laptop has AI, rules only | ⬜ |
| Dispatch | Phone groups steps by target, `POST /v1/tasks` to each agent in parallel (`Promise.allSettled`). Each agent re-validates its own steps | ⬜ |
| Status / cancel | Poll `GET /v1/tasks/:id` per laptop every 1 s while running; `POST /v1/tasks/:id/cancel` per laptop or "cancel all" | ⬜ |
| Combined results | One result card per laptop, with step results, failures and skipped (offline) laptops | ⬜ |
| Broadcast risky actions | One confirmation screen listing every affected laptop. A separate confirmation token is still obtained from each agent | ⬜ |

---

## 9. Security and privacy requirements

### 9.1 Keep (already built — no changes proposed in this revision)

QR pairing with short-lived codes, PIN, unique per-laptop credentials, hashed tokens with TTL/idle expiry/rotation/revocation, Android Keystore, Windows DPAPI, TLS + certificate pinning, rate limiting and pairing lockout, LAN-only guard, confirmation tokens bound to operation + arguments, file-root allowlist with symlink/junction protection, PID-scoped app closing, redacting logger.

### 9.2 Gaps to close

| Gap | Plan | Phase |
|---|---|---|
| No automatic TLS certificate; agent silently falls back to HTTP | Generate a self-signed cert on first run (installer or agent), key protected by ACL/DPAPI, fingerprint in QR. Refuse to start pairing without TLS in release builds | 0 / 6 |
| Unversioned API | `/v1` prefix (keep old paths as aliases for one release), `GET /v1/version` with capabilities | 3 |
| Laptop-side `command_history` stores commands and messages indefinitely | Retention setting (default 30 days), never store typed text or file contents, "clear on laptop" control | 3 |
| Debug build artefacts (`android/app/src/debug/`) | ✅ Phase 2: debug cleartext limited to `localhost`, `127.0.0.1` and `10.0.2.2` (live-reload dev server only); the agent is always pinned HTTPS. Verified in the merged debug manifest/resources. Still verify the release APK manifest when release signing exists | 2 ✅ / 9 |
| **Desktop UI ↔ hardened agent (found and fixed in Phase 0)** | ✅ Fixed: the agent serves the built UI at `/ui/` (loopback + HTTPS only, CSP, no-store); all UI calls are same-origin (no hardcoded URL). `npm run open-ui` opens a single-use, 15-min launch code (owner-ACL file `data/desktop-ui-launch.json`, code in the URL fragment) that is exchanged for an in-memory admin session (8 h max, 30 min idle, max 5). The session is accepted only from loopback over TLS and only on `/admin/*` and `POST /system/cleanup-temp`; every phone route still requires a paired-device token. No SQLite change. ✅ Phase 2: the dead UI calls to `/local/system/info` and `/server/*` (404; "stop server" had no button) were removed | 0 ✅ / 2 ✅ |
| Localhost trust | ✅ Phase 2, HTTPS mode: `POST /pair`, `GET /pair/status` and `/local/*` no longer trust any local process — they need the Desktop UI admin session (or a paired-phone token for `/local/*` and status). 🟡 Plain-HTTP development mode (no certificate; phones cannot pair) keeps the old loopback trust; the installer must always create a certificate (§10) | 2 ✅ / 6 |
| `node:sqlite` is experimental in Node 22 (prints ExperimentalWarning) | 🟡 Phase 2: `engines.node >=22.13.0` in package.json (first unflagged 22.x). No database change. Pin the exact Node build in the installer; re-check on Node 24 LTS | 2 🟡 / 6 |
| Device identity copied from the legacy `src/config/device-identity.json` | If an agent folder (with that git-ignored file) is copied to another PC, both laptops get the same deviceId. Generate a fresh identity when the computer name differs | 3 |
| Model-quality limits of the 3B model | Live test: 0 unsafe tools, but some plans are wrong-but-safe (e.g. "show me what is in <folder>" → open Notepad; some "ctrl+s" phrasings → type text). Mitigated by rules-first parsing and confirmation that shows the exact steps. Evaluate Apache-2.0 models after download approval | 2 → 3 |

### 9.3 AI-specific controls (🟡 Phase 2: 1, 2, 4, 5, 7 implemented; 3, 6 not applicable yet; 8 partly)

Phase 2 status: (1) strict validator on the agent **and** the phone; (2) the planner sees only the user's text and the tool list; (4) risk comes from `tools.js`, never from the model, and any non-read-only plan needs the user's "yes", with server-bound challenges for HIGH/CRITICAL steps; (5) no shell/script/code/URL/download tools exist; (7) max 5 steps, 500-char input, 8 KB output cap, one plan at a time, timeouts, rate limit 20/min; (8) adversarial unit tests plus a live run against llama3.2 3B (injection, shell, download, cmd.exe → refused or discarded). Keyboard/mouse input is MEDIUM risk in AI plans (LOW for typed commands).

1. The LLM output is **data**. It is parsed against a JSON schema. Unknown tools, extra properties, wrong types, paths outside allowed roots and non-http(s) URLs are rejected.
2. The planner sees **only the user's command, the tool list and the device names**. It never sees web page text, file contents or previous tool output.
3. Untrusted content (web pages, documents) goes only to the **summariser, which has no tools**. Its output is shown as text and never parsed into steps.
4. Risk levels are set in the tool registry, **not** by the model. `confirm` steps need a fresh server-issued confirmation token. `blocked` tools are not offered to the model at all.
5. No tool runs a shell command, PowerShell script, generated code, registry edit, installer or arbitrary executable. The existing PowerShell use (DPAPI, process queries) stays internal with fixed scripts and no model input.
6. Browser tools never type passwords or payment details and never submit forms without confirmation.
7. Limits: max steps per plan (10), max plan text, max tasks running per laptop (1 AI plan at a time), timeouts per step.
8. Adversarial cases (injection in a page, "ignore rules and delete…", path traversal in natural language) are part of the evaluation set.

### 9.4 Privacy

- Chat history: **phone only** (SQLite), user-set retention, clear-all.
- Laptop keeps task records (tool, status, short result, timestamp) under a retention limit. No full conversations, no typed text, no file contents.
- No telemetry, crash reporting or analytics in 1.0. Any later diagnostics: off by default, explicit opt-in, documented payload, can be turned off.
- No ADC account, no cloud storage, no third-party SDKs that phone home.
- `PRIVACY.md` and an in-app privacy screen explain: what is stored, where, for how long, what goes to the internet (model/update download, user-requested web actions, possibly Android speech service — §6.4 Q5).
- Play Store Data Safety form: "no data collected / shared" — must stay true.

---

## 10. Installation and deployment strategy

### 10.1 Android

| Item | Plan |
|---|---|
| App identity | Change `io.ionic.starter` to a permanent reverse-DNS id you control (e.g., `com.<yourname>.adc`) **before** any public build |
| Onboarding | Welcome → create PIN → "Install the Windows agent" (link/QR to the download page) → scan pairing QR → optional AI set-up hint |
| Distribution | (1) **GitHub Releases** signed APK — free, available now. (2) **Google Play** — $25 one-time developer fee; new personal accounts must run a closed test with a minimum number of testers for a minimum period before production (verify current rule). (3) 🔮 F-Droid (requires fully FOSS build, no proprietary dependencies) |
| Signing | One release keystore, backed up offline; Play App Signing if on Play |
| Watch item | Google's developer-verification requirement for apps installed outside Play (announced 2025, rolling out by country from 2026) may affect APK sideloading — verify before release |

### 10.2 Windows installer

| Item | Plan |
|---|---|
| Packaging | **Inno Setup** (free, permissive license). Installs a private Node runtime + agent + built Desktop UI under `%LOCALAPPDATA%\Programs\ADC` (per-user, no admin needed). Alternative: WiX (open source) for MSI |
| Run model | **Not a Windows service.** Services run in session 0 and cannot open apps or move the mouse on the user's desktop, and DPAPI is set to CurrentUser scope. The agent runs **in the signed-in user's session**: a small tray app started at logon (Task Scheduler "at logon" or the Startup registry key), which starts and supervises the agent |
| Locked / signed-out states | Agent stops when the user signs out. Power commands still work while locked; input/app control while locked returns "laptop is locked" |
| First run | Firewall rule for the agent port (private networks only), TLS certificate created, Desktop UI opens with pairing QR |
| AI wizard | Hardware check → tier → "Enable AI?" → Ollama present? (if not, link or launch the official installer with consent) → pick model from catalog (size, RAM, license shown) → download with progress → verify → calibrate → done. Can be skipped and repeated later |
| Uninstall | Removes agent, startup entry, firewall rule, certificate. Asks separately whether to delete ADC data and whether to remove downloaded models. Never uninstalls Ollama automatically (the user may use it elsewhere) |
| Updates | Agent checks GitHub Releases only if the user enables it (off = fully offline). Downloads, verifies signature/hash, installs side by side, migrates DB with backup, keeps the previous version for **rollback** |
| Code signing | Unsigned installers trigger SmartScreen warnings, which scare non-technical users. Options: SignPath Foundation (free for qualifying OSS), Azure Artifact (Trusted) Signing (low monthly fee), or an OV certificate (yearly fee) |

### 10.3 Website / docs

A GitHub Pages site (free) with download links, install guide with screenshots, privacy policy, troubleshooting, supported hardware.

---

## 11. Testing and quality requirements

| Area | Requirement |
|---|---|
| Unit | Agent (`node --test`), mobile (Karma/Jasmine), Desktop UI — all green in CI |
| CI | GitHub Actions (free for public repos): lint, tests, build APK and installer on each PR |
| AI evaluation | `tests/ai-eval` run per model candidate; results table kept in `docs/ai-eval.md`; regression gate on model or prompt change |
| Security | Existing tests + new: injection cases, schema bypass, plan-size limits, confirmation replay, TLS-required pairing |
| Hardware | Test matrix: at least one 8 GB CPU-only laptop, one 16 GB laptop, one with a GPU (as available). Record latency and RAM per model |
| Windows compatibility | Windows 10 22H2 and Windows 11, standard and non-admin user, non-English display language, Defender/SmartScreen on |
| Installation | Clean install, upgrade from previous version, rollback, uninstall with/without data, no `D:` drive, low disk |
| Android | Physical devices on at least two Android versions; release APK; app restart and reboot keep tokens; network change |
| Resilience | Agent restart mid-task, Wi-Fi drop, laptop sleep/wake, Ollama killed mid-request, model missing |
| Backup / recovery | DB backup before every migration; corrupt DB detected and rebuilt (re-pairing required); document recovery steps |
| Logging | Structured JSON logs with levels and rotation; redaction tests (no tokens, PINs, typed text) |

---

## 12. Future scalability (🔮 unless noted)

- Remote access through a user-owned VPN (WireGuard/Tailscale range allowlisted).
- Additional LLM provider (`llama.cpp` server) and NPU acceleration when Ollama supports it on Windows laptops.
- Per-device permission profiles (e.g., "files read-only", "no power commands").
- Scheduled and recurring tasks; saved routines.
- Plugin-style tool packs (each with its own schema and risk levels).
- Offline speech on the laptop with whisper.cpp (MIT) as an alternative to Android's recogniser.
- iOS app (Capacitor makes this possible; Apple developer fee applies).
- macOS/Linux agents.
- AI coding assistant.

---

## 13. Risks and limitations

| Risk | Impact | Mitigation |
|---|---|---|
| Small models plan poorly, especially in Hindi/Marathi | Wrong or no plan | Rules first; plan preview before running; evaluation-based model choice; ask the user to clarify |
| CPU inference is slow | Poor experience on mid laptops | Small default, warm-up on demand, show progress, fall back to rules |
| Model licences change between versions | Legal exposure | Catalog pins exact tags + license; re-review on every catalog update |
| Session-0 / logon constraints | Agent cannot act while signed out | Documented; clear "laptop locked / signed out" states |
| SmartScreen / Play Protect warnings | Users abandon install | Code signing; clear install guide |
| Android sideload restrictions (developer verification) | APK distribution harder | Verify developer identity; Play Store channel |
| Prompt injection from web pages / documents | Unsafe actions | Planner/summariser separation, allowlist, confirmation (§9.3) |
| Ollama API changes | AI breaks after Ollama update | Provider adapter, version check, CI test against a pinned Ollama version |
| Single developer, academic deadline | Scope creep | Academic track first; public release features after submission |
| Free product has real developer costs | Sustainability | §14 cost table; donations/sponsorship optional, never gating features |
| LAN-only | No control away from home | By design for 1.0; VPN option later |

---

## 14. Development phases and milestones

Two tracks. **Track A** delivers the final-year project (about 16 weeks). **Track B** turns it into a public 1.0 after submission. Each phase ends with tests green, a demo, and a tag.

### Track A — academic

| Phase | Weeks | Deliverables | Exit criteria |
|---|---|---|---|
| **0 — Stabilise** | 1 | ✅ `.gitignore` for exact runtime files in `data/`; ✅ pending work committed in logical commits; ✅ Desktop UI specs fixed (18/18, now 25/25 with session tests); ✅ backend 20/20 (now 28/28 with Desktop UI auth tests), mobile 20/20; ✅ Desktop UI ↔ hardened agent fixed (HTTPS `/ui/` + local admin session; live check 67/67 incl. one phone ↔ two laptops); ✅ emulator install + launch smoke test; ✅ HTTPS pairing/token/confirmation/file-root runtime check (15/15); ✅ debug APK build; ✅ README. ⬜ Open: physical-device validation of Phase 1.1 (no device connected); ADC licence choice; permanent app id approval | Clean tree, all suites green, APK validated on a phone |
| **2 — AI runtime & model evaluation** | 2–4 | ✅ provider interface + Ollama/none providers; ✅ hardware profiler + tiers; ✅ verified-model catalogue (Llama 3.2 3B reviewed, opt-in); ✅ strict plan schema + tool allowlist + risk; ✅ `GET /ai/status`, `POST /ai/plan`; ✅ phone integration (rules first, AI fallback, confirm before run); ✅ Desktop UI AI card; ✅ Docker Compose (localhost-only, persistent volume, GPU override) — **not run: Docker Desktop not installed**; ✅ Phase 0 leftovers (localhost trust in HTTPS mode, debug cleartext, dead UI calls, Node engine pin). ⬜ evaluation set (EN/HI/MR, ~150 commands); ⬜ Apache-2.0/MIT models (need download approval); ⬜ emulator re-test of the new APK (blocked: C: < 2 GB free) | Default-eligible model chosen with licence + scores; agent runs fine with no Ollama (✅) |
| **3 — Planner, tasks, AI ↔ agent** | 5–7 | Tool registry (existing capabilities); planner with Ajv; `/v1` routes + version endpoint; task engine (`tasks`, `task_steps`, cancel); laptop retention; phone: rules → plan preview → run → progress → result; fallback when AI unavailable | Free-form command → confirmed plan → executed, with per-step results, on Mid tier |
| **4 — Browser, documents, media, search** | 8–10 | `playwright-core` on installed Chrome/Edge; browser tools; summariser (no tools) for pages and TXT/MD/PDF/DOCX; media keys; file search | "Search X and summarise the first result" and "find PDFs in Downloads" work; injection tests pass |
| **5 — Multi-laptop** | 11–12 | Device selector; health polling; planner-laptop selection; parallel dispatch; per-laptop cancel; combined results | Commands to 2 laptops run concurrently, one offline laptop handled cleanly |
| **6 — Voice & installer (academic level)** | 13–14 | Voice in/out (EN/HI/MR) with offline check; Inno Setup installer, tray launcher, TLS auto-cert, AI wizard (basic) | Fresh laptop: install → pair → command, without a terminal |
| **7 — Submission** | 15–16 | Test report (unit, AI eval, security, hardware), thesis, demo script, backup video | Submitted |

### Track B — public 1.0 (after submission)

| Phase | Deliverables |
|---|---|
| **8 — Hardening** | Installer upgrade/rollback/uninstall; DB backup + recovery; structured log rotation; Windows test matrix; resilience tests; Android test matrix |
| **9 — Release readiness** | Final app id, signing, code-signed installer; `PRIVACY.md`, in-app privacy screen; `THIRD_PARTY_NOTICES`; docs site; Play closed test; GitHub Releases |
| **10 — Public beta → 1.0** | Feedback via GitHub issues; fix; Play production; update channel live |
| **Later** | §12 items |

### Developer costs vs. user costs (approximate; verify current prices)

| Item | Developer cost | User cost |
|---|---|---|
| Android app / Windows agent / AI models | — | **Free** |
| Ollama, Node, Playwright, Inno Setup, Angular, Ionic, Capacitor | Free (open source) | Free |
| Google Play developer account | ~US$25 one-time | Free |
| Windows code signing | Free (SignPath for OSS, if eligible) to ~US$10/month (Azure) or a yearly OV certificate | Free |
| GitHub repo, Releases, Pages, Actions (public repo) | Free | Free |
| Custom domain (optional) | ~US$10–15/year | Free |
| Test hardware (extra laptops/phones) | Varies | — |
| Bandwidth to download models | Ollama registry | User's own internet, one time (≈1–6 GB per model) |

No server, database, AI API or hosting bill is needed to run ADC, so nothing has to be charged to users.

---

## 15. Immediate next steps (awaiting approval)

1. Approve this revision.
2. Phase 0: `.gitignore` + commit the 77 pending files (needs your go-ahead to commit).
3. Fix Desktop UI tests; validate the APK on a physical phone.
4. Approve the Phase 2 model shortlist and the disk space for evaluation downloads (≈10–15 GB total for the shortlist).
