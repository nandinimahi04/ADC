# AI Desktop Controller (ADC)

A local-first system that lets one Android phone securely control and automate one or more Windows laptops over the local network.

> Status: final-year project, in active development. See [PROJECT_PLAN.md](PROJECT_PLAN.md) for the roadmap, what is implemented, and what is planned. Optional local AI planning (Ollama) is implemented (Phase 2); it is **off by default** and the rule-based parser always works without it.

**New here? Follow [HOW_TO_RUN.md](HOW_TO_RUN.md)** for step-by-step setup, pairing and troubleshooting.

## Repository layout

| Path | What it is | Stack |
|---|---|---|
| `Desktop_Agent/desktop-agent` | Windows agent: REST API that runs commands on the laptop | Node.js 22, Express 5, `node:sqlite`, nut-js |
| `Desktop_Agent/desktop-ui` | Local admin UI for the agent (pairing QR, devices, logs, settings) | Angular 19 |
| `Mobile_Application/ai-desktop-controller` | Android controller app | Ionic 8, Angular 20, Capacitor 8 |
| `docker/` | Optional Ollama runtime for local AI (localhost-only) | Docker Compose |

## Requirements

- Windows 10/11 x64 for the agent, Node.js 22.13 or newer 22.x (`node:sqlite`)
- Android Studio / Android SDK + JDK 21 to build the app
- Phone and laptop on the same private network

## Desktop Agent

```powershell
cd Desktop_Agent/desktop-agent
npm install
npm test          # backend test suite
npm start         # listens on port 5000 by default
```

### TLS certificate (required for pairing)

The Android app only talks HTTPS and pins the agent's certificate fingerprint, which is embedded in the pairing QR code. The agent does **not** generate a certificate yet (planned for the installer). Create a self-signed one for development, for example with the OpenSSL that ships with Git for Windows (from PowerShell):

```powershell
cd Desktop_Agent/desktop-agent
New-Item -ItemType Directory -Force data/tls
& "C:\Program Files\Git\usr\bin\openssl.exe" req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=ADC Desktop Agent" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout data/tls/server.key -out data/tls/server.crt
```

The `subjectAltName` is needed so that browsers accept the certificate for `https://localhost` (Desktop UI). The phone does not rely on it: it pins the fingerprint. If you regenerate the certificate (this changes the fingerprint, so phones must re-pair) and you had trusted the old one on this PC, remove the old one from the certificate store first: two trusted certificates with the same name make Node-based tools reject the new one.

`data/` holds per-machine runtime files (database, device identity, DPAPI-sealed key, TLS key). They are git-ignored; never commit them.

### Configuration (environment variables, optional `.env`)

| Variable | Purpose |
|---|---|
| `PORT` | Listen port (default 5000) |
| `ADC_DATA_DIR` | Runtime data directory (default `desktop-agent/data`) |
| `ADC_TLS_CERT_PATH`, `ADC_TLS_KEY_PATH` | Certificate/key location (default `data/tls/server.crt|key`) |
| `ADC_REQUIRE_TLS` | `true` = refuse to start without TLS |
| `ADC_ALLOW_INSECURE_HTTP` | Development only |
| `ADC_ALLOW_EXTERNAL` | `true` disables the LAN-only guard (not recommended) |
| `ADC_ALLOWED_DIRS` | File-operation roots |
| `ADC_PAIRING_REQUIRE_PIN`, `ADC_PAIRING_MAX_FAILURES`, `ADC_PAIRING_LOCKOUT_MS` | Pairing controls |
| `ADC_ACCESS_TOKEN_TTL_MS`, `ADC_IDLE_TIMEOUT_MS`, `ADC_CONFIRM_TTL_MS` | Token and confirmation lifetimes |
| `ADC_VSCODE_PATH` | Custom VS Code location |
| `ADC_AI_PROVIDER` | `none` (default) or `ollama` — see Local AI |
| `ADC_AI_MODEL` | No default. Must be a model in `src/ai/models.catalog.js` |
| `ADC_AI_OLLAMA_URL` | Default `http://127.0.0.1:11434`. Loopback only; other hosts are refused |
| `ADC_AI_TIMEOUT_MS` | Plan timeout (default 30000, 2000–120000) |

## Desktop UI

The agent serves the Desktop UI itself at `https://localhost:<PORT>/ui/`, only to the same laptop (loopback) and only over HTTPS. With TLS disabled the UI is not served. All API calls are same-origin; there is no hardcoded agent URL.

```powershell
cd Desktop_Agent/desktop-ui
npm install
npm run build     # outputs dist/desktop-ui/browser, served by the agent at /ui/
npm test -- --watch=false --browsers=ChromeHeadless
```

Open it (agent running, on the same laptop):

```powershell
cd Desktop_Agent/desktop-agent
npm run open-ui
```

`open-ui` reads a **single-use, 15-minute sign-in link** that the running agent writes to `data/desktop-ui-launch.json` (owner-only ACL) and opens it in the default browser. The browser exchanges the code for a local admin session (8 h maximum, 30 min idle; kept in that tab's `sessionStorage`). The session only works from this laptop over HTTPS and only on the Desktop UI routes (`/admin/*`, `POST /system/cleanup-temp`); it cannot run phone commands. When it expires, run `npm run open-ui` again.

Your browser must trust the agent's self-signed certificate. Either accept the browser warning for `localhost` once, or import `data/tls/server.crt` into your *Current User → Trusted Root Certification Authorities* store (your decision; only do this for a certificate you generated yourself).

Development with live reload (`npm start` in `desktop-ui`, http://localhost:4200) proxies API calls to `https://localhost:5000` with certificate verification **on**. Tell Node to trust the dev certificate before starting it:

```powershell
$env:NODE_EXTRA_CA_CERTS = "$PWD\..\desktop-agent\data\tls\server.crt"
npm start
```

Protected pages still need a session in that mode: append the `#adc-launch=…` fragment from `npm run open-ui -- --print` to `http://localhost:4200/`.

## Mobile app

```powershell
cd Mobile_Application/ai-desktop-controller
npm install
npm test -- --watch=false --browsers=ChromeHeadless
npm run build
npx cap sync android
cd android
./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
```

## Pairing

1. Start the agent (with a TLS certificate), run `npm run open-ui` and go to Pairing.
2. In the app: create a PIN, then scan the QR code (and enter the pairing PIN if shown).
3. Each paired laptop gets its own token, stored in the Android Keystore.

## Local AI (optional)

Chat messages that the phone's rule-based parser does not understand can be sent to **this laptop's** local AI, which proposes a short plan made only of allowlisted actions (open/close an allowed app, power, typing, keys, mouse, system info, files in allowed folders). Nothing leaves your network.

- **The AI never executes anything.** `POST /ai/plan` returns a plan; the agent validates it against a strict schema (unknown tools, arguments, `..` paths, control characters, oversized output → discarded). The phone validates it again, shows the steps, and runs them only after you reply "yes", through the same authenticated routes as typed commands. Power, close-app and delete steps additionally ask again and use the existing server-bound confirmation challenge.
- There is no tool for shell/PowerShell commands, scripts, code, URLs, downloads, registry, services or settings.
- AI off, Ollama not running, model missing or a bad plan → the phone falls back to the rule-based parser.
- Your words are sent to your own laptop for planning but are **not stored**; the history only records which tools were proposed.

Enable it (on the laptop):

1. Run Ollama locally, either the native Windows install, or Docker (below). It must listen on `127.0.0.1`.
2. Pick a model from the verified list in `Desktop_Agent/desktop-agent/src/ai/models.catalog.js` and make sure it is installed in Ollama. **ADC never downloads models.** The only verified model today is `llama3.2:3b` (Llama 3.2 Community License: commercial use allowed with conditions — "Built with Llama" attribution, Meta's Acceptable Use Policy, 700M MAU limit). It is a custom licence, so it is never selected automatically.
3. Start the agent with:

```powershell
$env:ADC_AI_PROVIDER = "ollama"
$env:ADC_AI_MODEL = "llama3.2:3b"
npm start
```

The Desktop UI dashboard shows the AI state and this laptop's hardware tier (`GET /ai/status`). Tiers: **basic** (< 8 GB RAM, no 4 GB GPU → rules only), **mid** (≥ 8 GB RAM or ≥ 4 GB VRAM → ~3B model), **high** (≥ 16 GB RAM and ≥ 8 GB VRAM → 7–8B).

### Docker (optional Ollama runtime)

The Desktop Agent always runs natively on Windows (it needs your desktop session, DPAPI and your files). Docker is only an alternative way to run Ollama:

```powershell
docker compose -f docker/compose.yaml up -d
docker compose -f docker/compose.yaml -f docker/compose.gpu.yaml up -d   # with an NVIDIA GPU
```

- Requires Docker Desktop with the WSL 2 backend. The image (`ollama/ollama:0.34.0`, pinned) is about **3.7 GB** to download; models are stored in the named volume `adc-ollama-models` and survive upgrades. Docker Desktop keeps its data on C: by default — move it (Settings → Resources → Disk image location) if C: is short of space.
- Port 11434 is published on **127.0.0.1 only**; the container drops all capabilities and uses `no-new-privileges`.
- Do not run it at the same time as a native Ollama on the same port.
- Pull a model only after checking its licence and your tier, e.g. `docker compose -f docker/compose.yaml exec ollama ollama pull llama3.2:3b`.

## Security summary

QR pairing with short-lived codes and lockout, PIN (PBKDF2) on the phone, per-laptop hashed bearer tokens with expiry/rotation/revocation, TLS with certificate pinning, DPAPI-protected agent master key, LAN-only guard, rate limiting, confirmation tokens for high-risk commands, file-root allowlist with symlink/junction protection. With HTTPS configured, local Desktop UI actions (pairing QR, `/local/*`) require the Desktop UI sign-in; being on the same PC is not enough. AI plans are validated twice, allowlist-only, and never run without your confirmation. Details and remaining gaps: [PROJECT_PLAN.md §9](PROJECT_PLAN.md).

## Privacy

No telemetry, no analytics, no cloud backend. Chat history stays on the phone. Local AI runs on your own laptop; request text is not stored.
