# SoundLink — Multi-Device Wireless Audio Streaming

SoundLink turns smartphones and compatible devices into wireless WebRTC audio receivers for your laptop or desktop computer.

## Architecture (Static-Host Ready for Netlify)

- **Firebase Realtime Database Signaling (`src/signaling/`)**: Replaces the old Node/Express signaling routes so the app works natively on static hosting like **Netlify** (`dist/`). Uses silent **Anonymous Authentication** (`firebase/auth`) + atomic `runTransaction` room claims to generate unique 6-digit pairing codes instantly, plus `.info/connected` live auto-reconnect monitoring. Streamed audio never passes through or gets stored in Firebase.
- **Client-Side QR Codes (`src/components/QrCodePanel.tsx`)**: Generated directly in the browser with `qrcode` (`QRCode.toDataURL`) — no backend `/api/qr.png` endpoint required.
- **Audio Processing Studio (`src/audio/audioStudio.ts`)**: Real Web Audio API capture & DSP pipeline (noise reduction, 5-band EQ, bass/treble shelves, volume boost with limiter, master gain, and FFT visualization) outputting a stereo `MediaStream`.
- **Multi-Peer WebRTC Engine (`src/audio/webrtcEngine.ts`)**: Establishes one `RTCPeerConnection` per approved receiver with Opus SDP tuning, adaptive bitrate, real `getStats()` telemetry, and a `soundlink-control` DataChannel for per-device volume, mute, and manual sync delay offset.
- **STUN & Optional TURN (`src/signaling/iceConfig.ts`)**: Includes free Google and Cloudflare STUN servers by default, plus optional `VITE_TURN_*` variables for streaming across different networks (e.g. Wi-Fi ↔ 4G/5G).
- **Mobile Receiver (`src/components/MobileReceiver.tsx`)**: Touch-first receiver UI with 6-digit code & QR camera pairing, autoplay audio unlock, sync delay slider (0–500 ms), clear on-screen error cards, **Retry** buttons, and live auto-reconnect status.

## Firebase Realtime Database Setup (Required for Netlify)

1. Go to the [Firebase Console](https://console.firebase.google.com/) and create a project (or open your existing one).
2. **Enable Anonymous Sign-In**:
   - Open **Build → Authentication → Sign-in method**.
   - Click **Anonymous**, toggle **Enable**, and click **Save**.
3. **Create Realtime Database**:
   - Open **Build → Realtime Database → Create Database**.
   - Choose a region near your users and start in **Locked mode**.
   - Copy the Database URL (e.g. `https://YOUR-PROJECT-default-rtdb.firebaseio.com`).
4. **Publish Security Rules**:
   - In **Realtime Database → Rules**, paste the contents of `database.rules.json` from this repo and click **Publish**.
   - Review and test the rules in the Firebase Rules Playground before wide public use.
5. **Register a Web App**:
   - Open **Project Settings (gear icon) → General → Your apps → Web (`</>`)**.
   - Copy the `firebaseConfig` values into your `.env` (for local dev) or **Netlify Environment Variables**.

## Netlify Environment Variables

In Netlify: **Site configuration → Environment variables → Add a variable** (set scope to *All* or *Builds*), then trigger **Deploys → Trigger deploy → Clear cache and deploy site** so Vite bakes the values into `dist/`.

| Variable | Required | Description |
| --- | --- | --- |
| `VITE_FIREBASE_API_KEY` | Yes | Firebase Web API key |
| `VITE_FIREBASE_AUTH_DOMAIN` | Yes | e.g. `your-project.firebaseapp.com` |
| `VITE_FIREBASE_DATABASE_URL` | Yes | Realtime Database URL (`https://...firebaseio.com` or `...firebasedatabase.app`) |
| `VITE_FIREBASE_PROJECT_ID` | Yes | Firebase project ID |
| `VITE_FIREBASE_STORAGE_BUCKET` | Optional | e.g. `your-project.appspot.com` |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Optional | Firebase messaging sender ID |
| `VITE_FIREBASE_APP_ID` | Yes | Firebase Web app ID |
| `VITE_STUN_URLS` | Optional | Comma-separated STUN URLs (defaults to Google + Cloudflare STUN) |
| `VITE_TURN_URL` | Optional | TURN server URL (e.g. `turn:your-turn.example.com:3478`) for cross-network streaming |
| `VITE_TURN_USERNAME` | Optional | TURN username |
| `VITE_TURN_CREDENTIAL` | Optional | TURN credential |

> Never commit real `.env` secrets to Git. See `.env.example` for the template.

## Netlify Build Settings

Configured automatically via `netlify.toml`:

- **Build command**: `npm run build`
- **Publish directory**: `dist`
- **SPA redirect**: `/* → /index.html` (`200`)

## Run Locally

```bash
npm install
cp .env.example .env   # fill in your VITE_FIREBASE_* values
npm run dev
```

Production build check:

```bash
npm run lint
npm run build
```

## Browser & Hardware Notes

- **iOS/Android browsers** cannot capture OS system audio; they operate as receivers.
- **Web Bluetooth** cannot stream A2DP/LE Audio directly from a browser. Pair Bluetooth speakers in your device's normal OS Bluetooth settings first, then open SoundLink.
- **Phone-to-phone USB cables** only charge or transfer files. Connect both devices to the same Wi-Fi/Hotspot (or configure a TURN server for different networks) and use the 6-digit code.
- **HTTPS** is required for WebRTC audio and camera QR scanning on non-localhost devices (Netlify provides HTTPS automatically).
