import { useState } from 'react';
import {
  Bluetooth,
  Check,
  Copy,
  Headphones,
  Info,
  Laptop,
  Smartphone,
  Usb,
} from 'lucide-react';
import type { DeviceCapabilities } from '../audio/capabilities';

interface HardwarePanelProps {
  caps: DeviceCapabilities;
}

export function HardwarePanel({ caps }: HardwarePanelProps) {
  const [mode, setMode] = useState<'bluetooth' | 'usb' | 'matrix'>('bluetooth');
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const adbCommand = 'adb reverse tcp:3000 tcp:3000';

  const probeWebBluetooth = async () => {
    setProbeMessage(null);
    const nav = navigator as unknown as {
      bluetooth?: {
        requestDevice: (opts: { acceptAllDevices: boolean }) => Promise<{ name?: string; id: string }>;
      };
    };
    if (!nav.bluetooth) {
      setProbeMessage(
        'Direct browser Bluetooth access is not supported in this browser (try Chrome on Windows, macOS, or Android outside an embedded preview frame).',
      );
      return;
    }
    try {
      const device = await nav.bluetooth.requestDevice({ acceptAllDevices: true });
      setProbeMessage(
        `Found Bluetooth device: ${device.name || 'Unnamed device'}. Reminder: browsers can read basic Bluetooth info, not stream speaker audio directly—pair speakers in phone or laptop Bluetooth Settings instead.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Scan cancelled.';
      if (/permissions policy/i.test(msg)) {
        setProbeMessage(
          'This embedded preview frame blocks direct Bluetooth access. Open SoundLink in its own browser tab—and remember you do not need this scan to use Bluetooth speakers.',
        );
      } else {
        setProbeMessage(`Bluetooth check cancelled: ${msg}`);
      }
    }
  };

  const probeWebUsb = async () => {
    setProbeMessage(null);
    const nav = navigator as unknown as {
      usb?: {
        requestDevice: (opts: { filters: unknown[] }) => Promise<{ productName?: string; manufacturerName?: string }>;
      };
    };
    if (!nav.usb) {
      setProbeMessage(
        'Direct browser USB access is not supported in this browser. Wired Android audio works via USB Tethering or the ADB command above—no browser USB permission needed.',
      );
      return;
    }
    try {
      const device = await nav.usb.requestDevice({ filters: [] });
      setProbeMessage(
        `Found USB device: ${[device.manufacturerName, device.productName].filter(Boolean).join(' ') || 'USB Device'}. Direct USB audio routing requires a native desktop companion driver.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Picker cancelled.';
      if (/permissions policy/i.test(msg)) {
        setProbeMessage(
          'This embedded preview frame blocks direct USB device access. Open SoundLink in its own browser tab if you want to inspect hardware.',
        );
      } else {
        setProbeMessage(`USB check cancelled: ${msg}`);
      }
    }
  };

  const copyAdb = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(adbCommand);
      } else {
        const area = document.createElement('textarea');
        area.value = adbCommand;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
      }
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-semibold text-zinc-50 tracking-tight">
            Bluetooth, USB &amp; Compatibility
          </h2>
          <p className="text-sm text-zinc-400">
            No API keys or subscriptions required. Use Bluetooth speakers and USB cables with your normal device settings.
          </p>
        </div>

        <div className="flex items-center gap-1 bg-white/[0.04] p-1 rounded-lg self-start">
          <button
            type="button"
            onClick={() => {
              setMode('bluetooth');
              setProbeMessage(null);
            }}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              mode === 'bluetooth'
                ? 'bg-zinc-800 text-zinc-50'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Bluetooth className="w-3.5 h-3.5" />
            Bluetooth
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('usb');
              setProbeMessage(null);
            }}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              mode === 'usb' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Usb className="w-3.5 h-3.5" />
            USB Cable
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('matrix');
              setProbeMessage(null);
            }}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              mode === 'matrix'
                ? 'bg-zinc-800 text-zinc-50'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Support Matrix
          </button>
        </div>
      </div>

      {mode === 'bluetooth' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-zinc-50">
                    Use any Bluetooth speaker or earbuds (no setup key needed)
                  </h3>
                  <p className="text-sm text-zinc-400 leading-relaxed">
                    Web browsers do not let any website beam audio straight to a Bluetooth speaker. The easiest free way works on every phone and speaker right now:
                  </p>
                </div>
                <Headphones className="w-5 h-5 text-lime-400 shrink-0 mt-0.5" />
              </div>

              <div className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
                <div className="py-3.5 flex items-start gap-3">
                  <span className="font-mono text-xs text-lime-400 pt-0.5 shrink-0">01</span>
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-zinc-100">
                      Pair the Bluetooth speaker to your phone
                    </p>
                    <p className="text-xs text-zinc-400">
                      Connect your earbuds or speaker normally from your phone’s Bluetooth Settings.
                    </p>
                  </div>
                </div>
                <div className="py-3.5 flex items-start gap-3">
                  <span className="font-mono text-xs text-lime-400 pt-0.5 shrink-0">02</span>
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-zinc-100">
                      Connect that phone to SoundLink
                    </p>
                    <p className="text-xs text-zinc-400">
                      Open the Pair tab and use the QR code or 6-digit pairing code over Wi-Fi.
                    </p>
                  </div>
                </div>
                <div className="py-3.5 flex items-start gap-3">
                  <span className="font-mono text-xs text-lime-400 pt-0.5 shrink-0">03</span>
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-zinc-100">
                      Stream straight through your speaker
                    </p>
                    <p className="text-xs text-zinc-400">
                      Your laptop streams audio wirelessly to your phone, and your phone plays it over Bluetooth automatically. Repeat with a second phone for multi-speaker sound.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-4">
              <h3 className="text-sm font-medium text-zinc-100">Matching audio timing across speakers</h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Different Bluetooth speakers add different internal delays (typically 40–250 ms depending on codec).
              </p>
              <p className="text-xs text-zinc-400 leading-relaxed">
                If one speaker plays slightly ahead of another, play the built-in <strong className="text-zinc-200">Sync Pulse</strong> source and adjust the faster phone’s <strong className="text-zinc-200">Sync delay offset</strong> slider (0–500 ms) until both beat together.
              </p>
              <div className="pt-2 border-t border-white/[0.08] text-xs text-zinc-500 flex items-start gap-2">
                <Info className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  This works completely free with no Bluetooth developer keys, drivers, or paid upgrades.
                </span>
              </div>
            </div>
          </div>

          <details className="glass-panel rounded-xl px-5 py-3.5">
            <summary className="text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer select-none">
              Optional: Check direct browser Bluetooth support (for developers)
            </summary>
            <div className="pt-4 space-y-3 border-t border-white/[0.06] mt-3">
              <p className="text-xs text-zinc-400 leading-relaxed">
                Browsers only allow basic low-energy control discovery (not audio playback) and often disable it inside embedded preview frames. Current browser status:{' '}
                <span className="text-zinc-200 font-mono">
                  {caps.hasWebBluetooth ? 'Supported (control only)' : 'Not supported in this browser'}
                </span>
              </p>
              <button
                type="button"
                onClick={probeWebBluetooth}
                disabled={!caps.hasWebBluetooth}
                className={`min-h-[38px] px-4 py-2 rounded-lg text-xs font-medium transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                  caps.hasWebBluetooth
                    ? 'border border-white/15 text-zinc-100 hover:bg-white/[0.06]'
                    : 'border border-white/[0.06] text-zinc-600 cursor-not-allowed'
                }`}
              >
                <Bluetooth className="w-3.5 h-3.5" />
                Scan nearby BLE device
              </button>
              {probeMessage && (
                <div className="p-3 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 leading-relaxed">
                  {probeMessage}
                </div>
              )}
            </div>
          </details>
        </div>
      )}

      {mode === 'usb' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-zinc-50">
                    Lowest-latency wired connection over USB cable
                  </h3>
                  <p className="text-xs text-zinc-400">
                    No API key required · Uses your phone’s normal USB cable
                  </p>
                </div>
                <Usb className="w-5 h-5 text-lime-400 shrink-0" />
              </div>

              <p className="text-sm text-zinc-300 leading-relaxed">
                For zero Wi-Fi interference on Android, plug your phone into your laptop via USB and turn on <strong className="text-zinc-100">USB Tethering</strong> in phone Settings, then open the SoundLink pairing link. When running locally during development, you can also forward port 3000 over ADB:
              </p>

              <div className="flex items-center gap-2">
                <code className="flex-1 min-w-0 bg-black/50 border border-white/[0.08] rounded-lg px-3 py-2.5 text-xs font-mono text-lime-300 truncate">
                  {adbCommand}
                </code>
                <button
                  type="button"
                  onClick={copyAdb}
                  className="min-h-[38px] px-3 py-2 rounded-lg border border-white/12 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {copiedCmd ? <Check className="w-3.5 h-3.5 text-lime-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedCmd ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="text-xs text-zinc-500">
                Direct plug-and-play USB soundcard mode (without network/tethering) requires a native desktop companion driver.
              </p>
            </div>

            <div className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-4">
              <h3 className="text-sm font-medium text-zinc-100">Native companion roadmap</h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                For full OS-level loopback audio and direct USB cables, a lightweight desktop helper (e.g. Tauri/Rust) plugs into the same SoundLink protocol:
              </p>
              <div className="space-y-2.5 text-xs text-zinc-300 border-t border-white/[0.08] pt-3">
                <div className="flex items-start gap-2.5">
                  <Laptop className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-medium text-zinc-100">Windows:</span> WASAPI Loopback capture
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <Laptop className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-medium text-zinc-100">macOS:</span> ScreenCaptureKit or BlackHole loopback
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <Laptop className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-medium text-zinc-100">Linux:</span> PipeWire / PulseAudio monitor node
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <Smartphone className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-medium text-zinc-100">Multi-room scaling:</span> Optional SFU server (LiveKit / mediasoup)
                  </div>
                </div>
              </div>
            </div>
          </div>

          <details className="glass-panel rounded-xl px-5 py-3.5">
            <summary className="text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer select-none">
              Optional: Check direct browser USB support (for developers)
            </summary>
            <div className="pt-4 space-y-3 border-t border-white/[0.06] mt-3">
              <p className="text-xs text-zinc-400">
                WebUSB:{' '}
                <span className="text-zinc-200 font-mono">
                  {caps.hasWebUsb ? 'Available' : 'Unavailable'}
                </span>
                {' · '}
                Web Serial:{' '}
                <span className="text-zinc-200 font-mono">
                  {caps.hasWebSerial ? 'Available' : 'Unavailable'}
                </span>
              </p>
              <button
                type="button"
                onClick={probeWebUsb}
                disabled={!caps.hasWebUsb}
                className={`min-h-[38px] px-4 py-2 rounded-lg text-xs font-medium transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                  caps.hasWebUsb
                    ? 'border border-white/15 text-zinc-100 hover:bg-white/[0.06]'
                    : 'border border-white/[0.06] text-zinc-600 cursor-not-allowed'
                }`}
              >
                <Usb className="w-3.5 h-3.5" />
                Inspect USB device
              </button>
              {probeMessage && (
                <div className="p-3 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 leading-relaxed">
                  {probeMessage}
                </div>
              )}
            </div>
          </details>
        </div>
      )}

      {mode === 'matrix' && (
        <div className="glass-panel rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-white/[0.08] text-xs text-zinc-400">
                  <th className="px-5 py-3.5 font-medium">Platform</th>
                  <th className="px-5 py-3.5 font-medium">System audio (browser)</th>
                  <th className="px-5 py-3.5 font-medium">Tab audio</th>
                  <th className="px-5 py-3.5 font-medium">Receiver playback</th>
                  <th className="px-5 py-3.5 font-medium">Recommended setup</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-xs text-zinc-300">
                <tr>
                  <td className="px-5 py-3.5 font-medium text-zinc-100">Windows · Chrome / Edge</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-zinc-400">Check “Share system audio”</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 font-medium text-zinc-100">macOS · Chrome / Edge</td>
                  <td className="px-5 py-3.5 text-amber-300">Requires driver</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-zinc-400">Use BlackHole + Audio Input</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 font-medium text-zinc-100">Linux · Chrome / Edge</td>
                  <td className="px-5 py-3.5 text-amber-300">Varies</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-zinc-400">Select PipeWire monitor input</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 font-medium text-zinc-100">Firefox / Safari (Desktop)</td>
                  <td className="px-5 py-3.5 text-zinc-500">Not supported</td>
                  <td className="px-5 py-3.5 text-amber-300">Limited</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-zinc-400">Use Local File or Audio Input</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 font-medium text-zinc-100">Android · Chrome</td>
                  <td className="px-5 py-3.5 text-zinc-500">Not supported</td>
                  <td className="px-5 py-3.5 text-zinc-500">Not supported</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-zinc-400">Use as wireless receiver</td>
                </tr>
                <tr>
                  <td className="px-5 py-3.5 font-medium text-zinc-100">iOS / iPadOS · Safari</td>
                  <td className="px-5 py-3.5 text-zinc-500">Not supported</td>
                  <td className="px-5 py-3.5 text-zinc-500">Not supported</td>
                  <td className="px-5 py-3.5 text-lime-300">Supported</td>
                  <td className="px-5 py-3.5 text-zinc-400">Tap “Enable audio” to unlock</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="px-5 py-3.5 border-t border-white/[0.06] flex items-start gap-2 text-xs text-zinc-400">
            <Info className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
            <span>
              This browser reports: {caps.osName} · {caps.browserName} · Secure context {caps.isSecureContext ? 'enabled' : 'disabled (remote devices need HTTPS)'}.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
