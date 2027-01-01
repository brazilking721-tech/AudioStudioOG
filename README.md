# SoundLink — Multi-Device Wireless Audio Streaming

SoundLink turns smartphones and compatible audio devices into wireless WebRTC audio receivers for your laptop or desktop computer.

## Architecture Overview

- **Signaling & Pairing Server (`server.ts`)**: Express + WebSocket (`ws`) server on port `3000`. Issues expiring 6-digit pairing codes and cryptographic QR tokens, rate-limits pairing lookups, relays WebRTC SDP/ICE messages only after explicit host approval, and provides server clock-sync pings (`sync:ping` / `sync:pong`). Streamed audio is never sent through or stored on the server.
- **Audio Processing Studio (`src/audio/audioStudio.ts`)**: Real Web Audio API capture & DSP pipeline (high-pass noise reduction, 5-band EQ, bass/treble shelves, volume boost with `DynamicsCompressorNode` clipping protection, master gain, and real `AnalyserNode` FFT visualization) outputting a stereo `MediaStream`.
- **Multi-Peer WebRTC Engine (`src/audio/webrtcEngine.ts`)**: Establishes one `RTCPeerConnection` per connected receiver with Opus SDP tuning (`low-latency`, `balanced`, `high-quality`), adaptive bitrate via `RTCRtpSender.setParameters()`, real `getStats()` telemetry, and a `soundlink-control` DataChannel for per-device volume, mute, and manual sync delay trim. Abstracted via `AudioTransportAdapter` for future SFU scaling (LiveKit / mediasoup).
- **Mobile Receiver (`src/components/MobileReceiver.tsx`)**: Dedicated touch-first receiver interface with QR/code pairing, autoplay audio unlock, real Web Audio `DelayNode` sync trim (0–500 ms), per-device volume, real live stats, and fullscreen mode.

## Environment Variables

Configure these in `.env` (or your hosting environment):

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | HTTP + WebSocket server port | `3000` |
| `APP_URL` | Public HTTPS origin used when generating QR pairing links | Derived from request host |
| `PAIRING_CODE_TTL_MS` | Expiration time for unused 6-digit pairing codes (ms) | `300000` (5 min) |
| `STUN_URLS` | Comma-separated STUN server URLs | `stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302` |
| `TURN_URL` | Optional TURN server URL for restrictive NATs/cellular networks | Unset |
| `TURN_USERNAME` | Optional TURN username | Unset |
| `TURN_CREDENTIAL` | Optional TURN credential | Unset |

## Run Locally

```bash
npm install
npm run dev
```

For production:

```bash
npm run build
npm start
```

## Testing with 1 Laptop and 2 Smartphones

1. Open the SoundLink app on your laptop (Chrome or Edge on desktop recommended for tab/system audio).
2. Connect Phone A and Phone B to the **same Wi-Fi network** (or use the hosted HTTPS URL).
3. On the laptop, open the **Pair** tab and scan the QR code with both phones (or enter the 6-digit code manually).
4. On each phone, confirm its device name and tap **Request Audio Connection**.
5. On the laptop, click **Approve** for both phones in the pairing banner.
6. Choose an audio source:
   - **Sync Pulse** — best first test to verify both phones receive sound and align timing.
   - **Browser Tab** — share any movie, lecture, or music tab with “Share tab audio” checked.
   - **System Audio** — supported directly in Windows Chrome/Edge (“Also share system audio”). On macOS, route audio through a virtual driver such as BlackHole and select **Audio Input**.
   - **Local File** — stream any downloaded MP3, WAV, M4A, or WebM directly from disk.
7. Press **Start Streaming**, then tap **Tap to Enable Audio** on both phones if prompted by mobile browser autoplay rules.
8. Fine-tune either phone’s **Sync delay offset** (0–500 ms) slider on the laptop or phone to match playback timing.

## Browser & Hardware Limitations

- **iOS/Android browsers** cannot capture OS system audio; they operate as receivers.
- **Web Bluetooth** cannot transmit A2DP/LE Audio streams directly from a browser. Pair Bluetooth speakers at the OS level on your laptop or connected phone.
- **Wired USB Audio** requires a native companion driver (e.g., WASAPI Loopback on Windows, ScreenCaptureKit/BlackHole on macOS, PipeWire monitor on Linux). For Android wired testing, use `adb reverse tcp:3000 tcp:3000` or USB tethering.
- **HTTPS** is required for WebRTC audio/mic APIs on non-localhost devices.
