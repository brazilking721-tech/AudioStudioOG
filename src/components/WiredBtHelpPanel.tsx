import { useState } from 'react';
import {
  AlertTriangle,
  Bluetooth,
  Cable,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { detectDeviceCapabilities } from '../audio/capabilities';
import { getFirebaseEnvStatus } from '../signaling/firebaseClient';
import { testFirebaseConnectivity } from '../signaling/firebaseSignaling';
import { getClientIceConfig } from '../signaling/iceConfig';

interface DiagnosticCheck {
  label: string;
  value: string;
  ok: boolean;
}

export function WiredBtHelpPanel() {
  const [caps] = useState(() => detectDeviceCapabilities());
  const [fbStatus] = useState(() => getFirebaseEnvStatus());
  const [iceInfo] = useState(() => getClientIceConfig());
  const [serverCheck, setServerCheck] = useState<{
    status: 'idle' | 'checking' | 'ok' | 'error';
    latencyMs: number | null;
    detail: string;
  }>({
    status: 'idle',
    latencyMs: null,
    detail: 'Tap Test Connection to verify Firebase Realtime Database connectivity.',
  });

  const [usbCheckMsg, setUsbCheckMsg] = useState<{
    tone: 'warn' | 'info' | 'ok';
    title: string;
    body: string;
  } | null>(null);

  const navWithConn = navigator as Navigator & {
    connection?: { type?: string; effectiveType?: string };
    usb?: { requestDevice: (opts: { filters: object[] }) => Promise<{ productName?: string; manufacturerName?: string }> };
  };

  const netType = navWithConn.connection?.type;
  const effType = navWithConn.connection?.effectiveType;
  const networkLabel = netType
    ? `${netType.toUpperCase()}${effType ? ` (${effType})` : ''}`
    : effType
      ? `Active (${effType})`
      : navigator.onLine
        ? 'Online'
        : 'Offline';

  const runServerTest = async () => {
    setServerCheck({ status: 'checking', latencyMs: null, detail: 'Checking Firebase connection…' });
    const result = await testFirebaseConnectivity();
    setServerCheck({
      status: result.ok ? 'ok' : 'error',
      latencyMs: result.latencyMs,
      detail: result.detail,
    });
  };

  const checkUsbCable = async () => {
    if (!caps.isSecureContext) {
      setUsbCheckMsg({
        tone: 'warn',
        title: 'HTTPS required for USB checks',
        body: 'This browser blocks USB checks on insecure HTTP links. Open the HTTPS SoundLink link instead.',
      });
      return;
    }

    if (!navWithConn.usb?.requestDevice) {
      setUsbCheckMsg({
        tone: 'warn',
        title: caps.osName === 'iOS'
          ? 'iPhone/iPad browsers block direct USB checks'
          : 'This browser does not allow direct USB cable checks',
        body: caps.osName === 'iOS'
          ? 'Safari cannot read a USB cable directly. Turn on Settings → Personal Hotspot, plug the USB cable into your laptop, tap Trust, then enter the 6-digit code.'
          : 'Switch your phone USB mode from "Charging only" / "File Transfer" to "USB Tethering" in phone Settings, then connect with the 6-digit code. (Or enable Developer Options → USB Debugging if using a desktop helper app.)',
      });
      return;
    }

    try {
      const device = await navWithConn.usb.requestDevice({ filters: [] });
      const label = [device.manufacturerName, device.productName].filter(Boolean).join(' ') || 'USB device';
      setUsbCheckMsg({
        tone: 'ok',
        title: `Cable detected: ${label}`,
        body: 'Your USB cable carries data! Note: browsers still cannot push live speaker audio straight over raw USB. To stream sound over this cable, enable USB Tethering on the phone and enter the 6-digit code (or turn on USB Debugging for desktop tools like sndcpy/scrcpy).',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/no device|cancel/i.test(msg)) {
        setUsbCheckMsg({
          tone: 'warn',
          title: 'No USB device selected — check these 2 settings',
          body: 'If your phone did not show up: (1) Make sure your cable supports data (some cheap cables only charge), (2) Pull down the phone notification bar and change USB mode from "Charging only" to "USB Tethering" or "File Transfer", and (3) Turn on Developer Options → USB Debugging if connecting to a PC helper.',
        });
      } else {
        setUsbCheckMsg({
          tone: 'warn',
          title: 'Browser blocked USB port access here',
          body: 'Inside preview frames or restricted browsers, direct USB checks are disabled (no API key is needed!). Just set your phone to USB Tethering (Android) or Personal Hotspot (iPhone), open SoundLink on both devices, and enter the 6-digit code.',
        });
      }
    }
  };

  const checks: DiagnosticCheck[] = [
    {
      label: 'Firebase RTDB',
      value: fbStatus.configured ? 'Configured' : `Missing ${fbStatus.missingVars.length} env`,
      ok: fbStatus.configured,
    },
    {
      label: 'HTTPS Security',
      value: caps.isSecureContext ? 'Secure (OK)' : 'Not HTTPS (Blocked)',
      ok: caps.isSecureContext,
    },
    {
      label: 'STUN Servers',
      value: `${iceInfo.stunCount} active`,
      ok: iceInfo.stunCount > 0,
    },
    {
      label: 'TURN Relay',
      value: iceInfo.hasTurn ? 'Configured' : 'Same Wi-Fi only',
      ok: iceInfo.hasTurn,
    },
  ];

  return (
    <div className="max-w-3xl mx-auto space-y-7">
      <div className="space-y-1">
        <h1 className="font-display text-4xl font-extrabold text-[#111111] tracking-[-0.03em]">
          Bluetooth &amp; USB Help
        </h1>
        <p className="text-sm font-medium text-[#111111]/65">
          Real warnings and setup fixes — no confusing API key errors.
        </p>
      </div>

      {/* Live device & server checks */}
      <div>
        <span className="nb-folder-tab bg-[#26D052]" aria-hidden="true" />
        <section className="nb-card p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="nb-icon-tile w-10 h-10 bg-[#26D052]">
                <Wifi className="w-5 h-5" strokeWidth={2.25} />
              </span>
              <div>
                <h2 className="font-display text-lg font-extrabold text-[#111111]">
                  Connection Check
                </h2>
                <p className="text-xs font-medium text-[#111111]/60">
                  Network: {networkLabel} · Firebase RTDB signaling + WebRTC P2P audio (works on Netlify static hosting).
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void runServerTest()}
              className="nb-btn min-h-[38px] px-3.5 py-1.5 bg-[#FFD426] text-[#111111] text-xs font-bold inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${serverCheck.status === 'checking' ? 'animate-spin' : ''}`} />
              Test Connection
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {checks.map((item) => (
              <div
                key={item.label}
                className="rounded-xl border-2 border-[#111111] bg-[#FAF9F5] p-3 space-y-1"
              >
                <p className="text-[11px] font-bold text-[#111111]/55">{item.label}</p>
                <p className={`text-xs font-bold leading-snug ${item.ok ? 'text-[#111111]' : 'text-[#C2185B]'}`}>
                  {item.value}
                </p>
              </div>
            ))}
          </div>

          <div
            className={`rounded-xl border-2 border-[#111111] px-3.5 py-2.5 text-xs font-bold flex items-center gap-2 ${
              serverCheck.status === 'ok'
                ? 'bg-[#26D052]/20 text-[#111111]'
                : serverCheck.status === 'error'
                  ? 'bg-[#FF4F87]/25 text-[#111111]'
                  : 'bg-[#FAF9F5] text-[#111111]/75'
            }`}
          >
            {serverCheck.status === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-[#178A35] shrink-0" />
            ) : serverCheck.status === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-[#C2185B] shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-[#111111]/50 shrink-0" />
            )}
            <span>{serverCheck.detail}</span>
          </div>

          {!iceInfo.hasTurn && (
            <div className="rounded-xl bg-[#FFE48C] border-2 border-[#111111] px-3.5 py-2.5 text-xs font-medium text-[#111111]">
              <strong>Different Wi-Fi or 4G/5G?</strong> Free STUN works best on the same Wi-Fi or Hotspot. To stream across separate networks, add{' '}
              <span className="font-mono font-bold">VITE_TURN_URL</span>,{' '}
              <span className="font-mono font-bold">VITE_TURN_USERNAME</span>, and{' '}
              <span className="font-mono font-bold">VITE_TURN_CREDENTIAL</span> in Netlify Environment variables and redeploy.
            </div>
          )}
        </section>
      </div>

      {/* Bluetooth honest alert */}
      <div>
        <span className="nb-folder-tab bg-[#FF4F87]" aria-hidden="true" />
        <section className="nb-card p-5 sm:p-6 space-y-4">
          <div className="flex items-start gap-3">
            <span className="nb-icon-tile w-11 h-11 bg-[#FF4F87]">
              <Bluetooth className="w-5 h-5" strokeWidth={2.25} />
            </span>
            <div className="space-y-1">
              <h2 className="font-display text-lg font-extrabold text-[#111111]">
                Why Bluetooth asks for permissions or API errors
              </h2>
              <p className="text-sm font-medium text-[#111111]/75 leading-relaxed">
                No web browser (Chrome, Safari, Edge) allows websites to stream music or laptop sound over Bluetooth speakers using the Web Bluetooth API. That API is only for tiny sensors — SoundLink does <strong>not</strong> ask for any Bluetooth API key or permission.
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-[#FFE48C] border-2 border-[#111111] p-4 space-y-1.5">
            <p className="text-xs font-extrabold text-[#111111]">
              How to actually play on a Bluetooth speaker or earbuds:
            </p>
            <ol className="list-decimal list-inside text-xs font-medium text-[#111111] space-y-1">
              <li>Pair the Bluetooth speaker or earbuds in your phone’s normal <strong>Settings → Bluetooth</strong>.</li>
              <li>Open SoundLink on that phone and type the <strong>6-digit code</strong> from your laptop.</li>
              <li>Sound plays on your phone and automatically goes out to the Bluetooth speaker!</li>
            </ol>
          </div>
        </section>
      </div>

      {/* USB Cable & Debugging Diagnostic */}
      <div>
        <span className="nb-folder-tab bg-[#FFD426]" aria-hidden="true" />
        <section className="nb-card p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 flex-1 min-w-[220px]">
              <span className="nb-icon-tile w-11 h-11 bg-[#FFD426]">
                <Cable className="w-5 h-5" strokeWidth={2.25} />
              </span>
              <div className="space-y-1">
                <h2 className="font-display text-lg font-extrabold text-[#111111]">
                  USB Cable Warning &amp; Checklist
                </h2>
                <p className="text-xs font-medium text-[#111111]/70">
                  Check what might be turned OFF when a USB cable does nothing.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void checkUsbCable()}
              className="nb-btn min-h-[40px] px-4 py-2 bg-white text-[#111111] text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
            >
              <Cable className="w-3.5 h-3.5" />
              Check USB Cable
            </button>
          </div>

          {usbCheckMsg && (
            <div
              className={`rounded-xl border-2 border-[#111111] p-3.5 space-y-1 ${
                usbCheckMsg.tone === 'ok'
                  ? 'bg-[#26D052]/20'
                  : 'bg-[#FFE48C]'
              }`}
            >
              <p className="text-xs font-extrabold text-[#111111] flex items-center gap-1.5">
                {usbCheckMsg.tone === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 text-[#178A35] shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#111111] shrink-0" />
                )}
                {usbCheckMsg.title}
              </p>
              <p className="text-xs font-medium text-[#111111]/85 leading-relaxed">
                {usbCheckMsg.body}
              </p>
            </div>
          )}

          {/* Two phones connected by cable warning */}
          <div className="rounded-xl bg-[#FF4F87]/15 border-2 border-[#111111] p-4 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#111111] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-extrabold text-[#111111]">
                Plugged two phones together with a cable?
              </p>
              <p className="text-xs font-medium text-[#111111]/85 leading-relaxed">
                A phone-to-phone USB cable only charges or copies photos (MTP) — browsers cannot send live sound through that cable. Keep both phones on the same Wi-Fi (or turn on one phone’s Hotspot) and use the <strong>6-digit code</strong>.
              </p>
            </div>
          </div>

          {/* Android vs iPhone steps */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border-2 border-[#111111] bg-[#FAF9F5] p-4 space-y-2">
              <div className="flex items-center gap-2">
                <span className="nb-icon-tile w-8 h-8 bg-[#B6E623]">
                  <Smartphone className="w-4 h-4" />
                </span>
                <p className="font-display text-sm font-extrabold text-[#111111]">
                  Android USB Settings
                </p>
              </div>
              <ul className="space-y-1.5 text-xs font-medium text-[#111111]/85 leading-snug">
                <li><strong>1. Cable type:</strong> Use a data cable, not a charge-only cable.</li>
                <li><strong>2. USB Mode OFF?</strong> Open phone Settings → Hotspot &amp; Tethering → turn <strong>USB Tethering ON</strong> (don’t leave it on “Charging only”).</li>
                <li><strong>3. USB Debugging:</strong> Only needed for PC audio apps (like scrcpy/sndcpy) — Settings → Developer Options → turn <strong>USB Debugging ON</strong>.</li>
              </ul>
            </div>

            <div className="rounded-xl border-2 border-[#111111] bg-[#FAF9F5] p-4 space-y-2">
              <div className="flex items-center gap-2">
                <span className="nb-icon-tile w-8 h-8 bg-[#8C6BFF]">
                  <Smartphone className="w-4 h-4" />
                </span>
                <p className="font-display text-sm font-extrabold text-[#111111]">
                  iPhone / iPad USB Settings
                </p>
              </div>
              <ul className="space-y-1.5 text-xs font-medium text-[#111111]/85 leading-snug">
                <li><strong>1.</strong> Plug the Lightning/USB-C cable into your laptop and tap <strong>Trust</strong> on the iPhone.</li>
                <li><strong>2.</strong> Open Settings → Personal Hotspot → turn <strong>Allow Others to Join ON</strong>.</li>
                <li><strong>3.</strong> Open SoundLink on both devices and type the <strong>6-digit code</strong>.</li>
              </ul>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
