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
  const [copiedCmd, setCopiedCmd] = useState(false);

  const adbCommand = 'adb reverse tcp:3000 tcp:3000';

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
            Free to use with your normal phone and laptop settings—nothing extra to buy or configure.
          </p>
        </div>

        <div className="flex items-center gap-1 bg-white/[0.04] p-1 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setMode('bluetooth')}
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
            onClick={() => setMode('usb')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              mode === 'usb' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Usb className="w-3.5 h-3.5" />
            USB Cable
          </button>
          <button
            type="button"
            onClick={() => setMode('matrix')}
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
          <div className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-zinc-50">
                  Play laptop audio on any Bluetooth speaker
                </h3>
                <p className="text-sm text-zinc-400 leading-relaxed">
                  No browser Bluetooth permission popup is used here. Connect your speaker directly through your phone or laptop Bluetooth Settings, and SoundLink sends the audio over Wi-Fi:
                </p>
              </div>
              <Headphones className="w-5 h-5 text-lime-400 shrink-0 mt-0.5" />
            </div>

            <div className="divide-y divide-white/[0.07] border-t border-white/[0.07]">
              <div className="py-3.5 flex items-start gap-3">
                <span className="font-mono text-xs text-lime-400 pt-0.5 shrink-0">01</span>
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-zinc-100">
                    Connect your Bluetooth speaker to your phone
                  </p>
                  <p className="text-xs text-zinc-400">
                    Open your phone’s normal Settings → Bluetooth and pair your speaker or earbuds.
                  </p>
                </div>
              </div>
              <div className="py-3.5 flex items-start gap-3">
                <span className="font-mono text-xs text-lime-400 pt-0.5 shrink-0">02</span>
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-zinc-100">
                    Pair that phone with SoundLink
                  </p>
                  <p className="text-xs text-zinc-400">
                    Go to the Pair tab and connect via the QR code or 6-digit code over Wi-Fi.
                  </p>
                </div>
              </div>
              <div className="py-3.5 flex items-start gap-3">
                <span className="font-mono text-xs text-lime-400 pt-0.5 shrink-0">03</span>
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-zinc-100">
                    Press Start Streaming on the laptop
                  </p>
                  <p className="text-xs text-zinc-400">
                    Audio flows live to the phone and plays straight out of your Bluetooth speaker. Connect a second phone for a second speaker.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-4">
            <h3 className="text-sm font-medium text-zinc-100">Why pairing goes through your phone</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Modern web browsers (Chrome, Safari, Firefox) do not allow websites to send speaker audio directly over Bluetooth—that is locked to your phone or laptop operating system.
            </p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Using your phone as the bridge works with every Bluetooth speaker and earbuds automatically. If two speakers sound slightly out of sync, play <strong className="text-zinc-200">Sync Pulse</strong> and trim the faster phone’s <strong className="text-zinc-200">Sync delay offset</strong> slider (0–500 ms).
            </p>
            <div className="pt-2 border-t border-white/[0.08] text-xs text-zinc-500 flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Works completely free using your existing phone Bluetooth connection.
              </span>
            </div>
          </div>
        </div>
      )}

      {mode === 'usb' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-zinc-50">
                  Wired audio using your phone’s USB cable
                </h3>
                <p className="text-xs text-zinc-400">
                  Lowest latency · Zero Wi-Fi interference
                </p>
              </div>
              <Usb className="w-5 h-5 text-lime-400 shrink-0" />
            </div>

            <p className="text-sm text-zinc-300 leading-relaxed">
              Plug your Android phone into the laptop via USB and turn on <strong className="text-zinc-100">USB Tethering</strong> in phone Settings, then open SoundLink using the pairing link. For local development on your laptop, you can also tunnel port 3000 over ADB:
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
              Direct USB soundcard mode (without USB tethering or a network link) requires a native desktop companion driver.
            </p>
          </div>

          <div className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-4">
            <h3 className="text-sm font-medium text-zinc-100">Native companion roadmap</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              A lightweight desktop helper (e.g. Tauri/Rust) can capture full OS audio and feed the same SoundLink protocol:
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
