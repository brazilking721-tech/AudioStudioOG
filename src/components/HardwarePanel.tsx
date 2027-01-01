import { useState } from 'react';
import { Bluetooth, Check, Copy, Info, Laptop, Smartphone, Usb } from 'lucide-react';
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
      setProbeMessage('Web Bluetooth API is not available in this browser.');
      return;
    }
    try {
      const device = await nav.bluetooth.requestDevice({ acceptAllDevices: true });
      setProbeMessage(
        `Detected BLE peripheral: ${device.name || 'Unnamed device'} (ID: ${device.id}). Note: Web Bluetooth only exposes GATT control data and cannot transmit A2DP/LE Audio streams.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Scan cancelled.';
      setProbeMessage(`Bluetooth probe stopped: ${msg}`);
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
      setProbeMessage('WebUSB API is not available in this browser.');
      return;
    }
    try {
      const device = await nav.usb.requestDevice({ filters: [] });
      setProbeMessage(
        `Detected USB device: ${[device.manufacturerName, device.productName].filter(Boolean).join(' ') || 'USB Device'}. Browsers cannot route OS audio directly into USB Audio Class endpoints without a native companion driver.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Picker cancelled.';
      setProbeMessage(`USB probe stopped: ${msg}`);
    }
  };

  const copyAdb = async () => {
    try {
      await navigator.clipboard.writeText(adbCommand);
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
            Real browser capability checks and native companion architecture—no simulated hardware connections.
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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h3 className="text-base font-medium text-zinc-100">
                  Bluetooth Audio Streaming Status
                </h3>
                <p className="text-xs font-mono text-zinc-400">
                  Web Bluetooth API: {caps.hasWebBluetooth ? 'Available (GATT only)' : 'Unavailable in this browser'}
                </p>
              </div>
              <Bluetooth className="w-5 h-5 text-zinc-400 shrink-0" />
            </div>

            <p className="text-sm text-zinc-300 leading-relaxed">
              Standard web browsers cannot stream A2DP or LE Audio directly over Bluetooth. For Bluetooth speakers, pair the speaker at the operating-system level on your laptop or connected smartphone, then let SoundLink stream Wi-Fi WebRTC audio to the phone.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={probeWebBluetooth}
                disabled={!caps.hasWebBluetooth}
                className={`min-h-[42px] px-4 py-2 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                  caps.hasWebBluetooth
                    ? 'border border-white/15 text-zinc-100 hover:bg-white/[0.06]'
                    : 'border border-white/[0.06] text-zinc-600 cursor-not-allowed'
                }`}
              >
                <Bluetooth className="w-4 h-4" />
                Probe BLE control device
              </button>
              <span className="text-xs text-zinc-500">
                Requires Chromium desktop or Android on HTTPS
              </span>
            </div>

            {probeMessage && (
              <div className="p-3.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 leading-relaxed">
                {probeMessage}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-3">
            <h3 className="text-sm font-medium text-zinc-100">Why Bluetooth sync varies</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Every Bluetooth speaker model adds its own internal codec buffer (typically 120–250 ms for SBC, 40–100 ms for aptX LL). Unrelated speakers cannot share a hardware clock over classic Bluetooth.
            </p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              To align two receivers manually, connect each smartphone via SoundLink and adjust its individual Sync Delay slider (0–500 ms) while playing the built-in Sync Pulse Tone.
            </p>
          </div>
        </div>
      )}

      {mode === 'usb' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h3 className="text-base font-medium text-zinc-100">
                  USB Cable Connection Status
                </h3>
                <p className="text-xs font-mono text-zinc-400">
                  WebUSB: {caps.hasWebUsb ? 'Available' : 'Unavailable'} · Web Serial: {caps.hasWebSerial ? 'Available' : 'Unavailable'}
                </p>
              </div>
              <Usb className="w-5 h-5 text-zinc-400 shrink-0" />
            </div>

            <p className="text-sm text-zinc-300 leading-relaxed">
              Web browsers cannot expose a smartphone as a raw USB Audio Class output device directly. However, you can run SoundLink over a real wired USB tunnel on Android for ultra-low latency without Wi-Fi interference:
            </p>

            <div className="space-y-2">
              <p className="text-xs text-zinc-400">Android USB port-forwarding command (local dev):</p>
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
                Or enable USB Tethering on your phone, then open the pairing link over the USB network interface.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={probeWebUsb}
                disabled={!caps.hasWebUsb}
                className={`min-h-[42px] px-4 py-2 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 ${
                  caps.hasWebUsb
                    ? 'border border-white/15 text-zinc-100 hover:bg-white/[0.06]'
                    : 'border border-white/[0.06] text-zinc-600 cursor-not-allowed'
                }`}
              >
                <Usb className="w-4 h-4" />
                Inspect USB device
              </button>
            </div>

            {probeMessage && (
              <div className="p-3.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-200 leading-relaxed">
                {probeMessage}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-4">
            <h3 className="text-sm font-medium text-zinc-100">Companion App Architecture</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Full OS-level audio capture and wired USB audio require a lightweight native helper (e.g. Tauri/Rust) that feeds the same SoundLink signaling &amp; Opus protocol:
            </p>
            <div className="space-y-2.5 text-xs text-zinc-300 border-t border-white/[0.08] pt-3">
              <div className="flex items-start gap-2.5">
                <Laptop className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-medium text-zinc-100">Windows:</span> WASAPI Loopback capture + virtual audio sink
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <Laptop className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-medium text-zinc-100">macOS:</span> ScreenCaptureKit audio tap or CoreAudio loopback (BlackHole)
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
                  <span className="font-medium text-zinc-100">Transport:</span> AOA / USB-Ethernet + WebRTC SFU scaling (LiveKit / mediasoup)
                </div>
              </div>
            </div>
          </div>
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
                  <th className="px-5 py-3.5 font-medium">Recommended workaround</th>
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
              This browser reports: {caps.osName} · {caps.browserName} · Secure context {caps.isSecureContext ? 'enabled' : 'disabled (WebRTC requires HTTPS or localhost)'}.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
