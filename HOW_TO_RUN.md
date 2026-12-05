# How to run ADC

A step-by-step guide to running AI Desktop Controller (ADC): the **Desktop Agent** on a Windows laptop, the **Desktop UI** in that laptop's browser, and the **Android app** on a phone.
For background, every configuration option and the security design, see [README.md](README.md).

All commands are for **PowerShell**, run from the repository root unless a step says otherwise.

---

## 1. What you need

| On the laptop | On the phone |
|---|---|
| Windows 10/11 (64-bit) | Android phone |
| Node.js **22.13 or newer 22.x** (`node --version`) | On the **same Wi-Fi** as the laptop |
| Git for Windows (it includes OpenSSL) | Camera (for scanning the QR code) |
| Android Studio + Android SDK + JDK 21 (only to build the app) | |

---

## 2. First-time setup (do this once)

### 2.1 Install dependencies

```powershell
cd Desktop_Agent/desktop-agent
npm install
cd ../desktop-ui
npm install
cd ../../Mobile_Application/ai-desktop-controller
npm install
cd ../..
```

### 2.2 Create the HTTPS certificate for the agent

The phone only connects over HTTPS. Create a self-signed certificate once:

```powershell
cd Desktop_Agent/desktop-agent
New-Item -ItemType Directory -Force data/tls
& "C:\Program Files\Git\usr\bin\openssl.exe" req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=ADC Desktop Agent" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout data/tls/server.key -out data/tls/server.crt
cd ../..
```

> If you create a new certificate later, every phone must pair again (the QR code contains the certificate fingerprint).

### 2.3 Build the Desktop UI

The agent serves this UI at `https://localhost:5000/ui/`.

```powershell
cd Desktop_Agent/desktop-ui
npm run build
cd ../..
```

### 2.4 Build and install the Android app

```powershell
cd Mobile_Application/ai-desktop-controller
npm run build
npx cap sync android
cd android
./gradlew assembleDebug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Install it on the phone with one of these:
- `adb install -r app/build/outputs/apk/debug/app-debug.apk` (USB debugging on), or
- copy the APK to the phone and open it, or
- open the `android` folder in Android Studio and press **Run**.

---

## 3. Every time: start the application

You need **two PowerShell windows** on the laptop.

**Window 1: start the Desktop Agent (leave it running)**

```powershell
cd Desktop_Agent/desktop-agent
npm start
```

Wait until the log says the agent is listening over **HTTPS** on port **5000**. If it says HTTP, the certificate from step 2.2 is missing.

**Window 2: open the Desktop UI**

```powershell
cd Desktop_Agent/desktop-agent
npm run open-ui
```

This opens a single-use sign-in link (valid for 15 minutes) in your browser.
- Run it from `desktop-agent`, **not** from `desktop-ui`.
- The first time, the browser warns about the self-signed certificate for `localhost`. Accept the warning once.
- When the session expires, run `npm run open-ui` again.

---

## 4. Pair the phone (first time, or after a new certificate)

1. In the Desktop UI, open **Pairing**. A QR code appears.
2. On the phone, open the app and create your app PIN (first launch only).
3. Go to the app's pairing screen and scan the QR code. Pairing completes straight away; there is no 6-digit code.
4. The phone now shows the laptop as connected.

Each paired laptop gets its own login token, stored in the Android Keystore.

---

## 5. Use it

Open **AI Chat** in the app and type (or dictate with the mic button, then tap Send). Say **"help"** for the full list. Examples:

| Area | Try saying |
|---|---|
| Apps | `open chrome`, `close notepad`, `what apps are open`, `switch to vs code` |
| Browser | `new tab`, `go to tab 3`, `refresh`, `go back` |
| Websites | `open youtube.com`, `go to github.com in edge`, `search the web for cheap flights` |
| Files | `list downloads`, `open 2`, `find report.pdf`, `copy it to documents`, `move number 2 to desktop` |
| Follow-ups | `close it`, `rename it to notes.txt`, `delete the third one` |
| Clipboard | `show the clipboard`, `clear the clipboard` |
| System | `system info`, `battery`, `cpu`, `clean temp files` |
| Power | `lock pc`, `sleep`, `restart`, `shutdown` |
| Keyboard & mouse | `type Hello`, `press ctrl+c`, `scroll down 5`, `move mouse to 500, 300` |

Delete, move, close, power, temp cleanup and clipboard commands always ask **"yes / no"** first.

---

## 6. Optional settings

Set these in PowerShell before `npm start`, or put them in `Desktop_Agent/desktop-agent/.env`:

| Variable | What it does |
|---|---|
| `ADC_ALLOWED_DIRS` | Folders the phone may use (default: Documents, Desktop, Downloads). Separate several with `;` |
| `ADC_ADVERTISE_IP` | Force the IP address shown in the QR code (if the phone can't reach the laptop) |
| `ADC_PAIRING_REQUIRE_PIN=true` | Ask for a 6-digit pairing code after scanning |
| `ADC_MINIMIZE_BEFORE_OPEN=false` | Don't minimize other windows before opening an app |
| `ADC_AI_PROVIDER=ollama`, `ADC_AI_MODEL=llama3.2:3b` | Optional local AI for messages the rules don't understand (requires Ollama; see README) |

Example:

```powershell
$env:ADC_ALLOWED_DIRS = "C:\Users\me\Documents;C:\Users\me\Downloads"
npm start
```

---

## 7. Run the tests

```powershell
cd Desktop_Agent/desktop-agent
npm test

cd ../../Mobile_Application/ai-desktop-controller
npx ng test --watch=false --browsers=ChromeHeadless
```

> Known issue: 2 agent tests (#18 HTTP transport metadata and #34 TLS production enforcement) fail on a machine that already has a certificate in `data/tls`, because they read that real folder. They are unrelated to normal use.

---

## 8. Troubleshooting

| Problem | Fix |
|---|---|
| Desktop UI says **"Unable to connect to Desktop Agent"** | The agent isn't running, or it started over HTTP. Create the certificate (2.2) and restart `npm start`. |
| `npm run open-ui` → **Missing script** | You are in `desktop-ui`. Run it from `Desktop_Agent/desktop-agent`. |
| Phone says **"Failed to connect"** after scanning | Phone and laptop must be on the same Wi-Fi. Allow Node.js through Windows Firewall (private networks). If the QR code shows a wrong IP (for example `172.x` from WSL or Docker), set `ADC_ADVERTISE_IP` to the laptop's Wi-Fi IP (`ipconfig`). |
| **"Authentication expired or was revoked"** on the phone | Pair again (section 4). |
| A file command says the folder is not allowed | Add the folder to `ADC_ALLOWED_DIRS` and restart the agent. |
| VS Code won't open | Set `ADC_VSCODE_PATH` to the full path of `Code.exe`. |
