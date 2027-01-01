import { RotateCcw } from 'lucide-react';
import {
  DEFAULT_STUDIO_SETTINGS,
  EQ_FREQUENCIES,
  type QualityMode,
  type StudioEqSettings,
} from '../types/protocol';

interface AudioStudioPanelProps {
  settings: StudioEqSettings;
  sampleRate: number | null;
  peakReductionDb: number;
  onChange: (next: StudioEqSettings) => void;
}

const BAND_LABELS = ['60 Hz', '250 Hz', '1 kHz', '4 kHz', '12 kHz'];

const SOUND_PRESETS: {
  name: string;
  bands: [number, number, number, number, number];
  bass: number;
  treble: number;
}[] = [
  { name: 'Normal', bands: [0, 0, 0, 0, 0], bass: 0, treble: 0 },
  { name: 'Movies', bands: [4, 2, -1, 2, 3], bass: 3, treble: 1 },
  { name: 'Voice', bands: [-4, -1, 4, 4, 1], bass: -2, treble: 1 },
  { name: 'Extra Bass', bands: [5, 3, 0, 0, 1], bass: 4, treble: 0 },
];

const QUALITY_OPTIONS: { id: QualityMode; label: string; hint: string }[] = [
  { id: 'low-latency', label: 'Low delay', hint: 'Best for games & videos' },
  { id: 'balanced', label: 'Balanced', hint: 'Best for everyday Wi-Fi' },
  { id: 'high-quality', label: 'Best sound', hint: 'Richest audio for music' },
];

export function AudioStudioPanel({
  settings,
  onChange,
}: AudioStudioPanelProps) {
  const update = <K extends keyof StudioEqSettings>(key: K, value: StudioEqSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  const updateBand = (index: number, value: number) => {
    const nextBands = [...settings.bands] as StudioEqSettings['bands'];
    nextBands[index] = value;
    onChange({ ...settings, bands: nextBands });
  };

  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-semibold text-zinc-50 tracking-tight">
            Audio Settings
          </h1>
          <p className="text-sm text-zinc-400">
            Adjust sound quality, bass, and speaker presets while streaming.
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...DEFAULT_STUDIO_SETTINGS,
              qualityMode: settings.qualityMode,
              masterVolume: settings.masterVolume,
              masterMuted: settings.masterMuted,
            })
          }
          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-zinc-300 hover:bg-white/[0.06] inline-flex items-center gap-1.5 shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset
        </button>
      </div>

      {/* Quality */}
      <section className="glass-panel rounded-2xl p-6 space-y-4">
        <h2 className="text-sm font-medium text-zinc-200">Streaming quality</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {QUALITY_OPTIONS.map((opt) => {
            const active = settings.qualityMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => update('qualityMode', opt.id)}
                className={`text-left p-3.5 rounded-xl border transition-colors ${
                  active
                    ? 'bg-lime-400/10 border-lime-400/50 text-zinc-50'
                    : 'bg-white/[0.02] border-white/[0.08] text-zinc-300 hover:bg-white/[0.05]'
                }`}
              >
                <p className="text-sm font-medium">{opt.label}</p>
                <p className="text-xs text-zinc-400 mt-0.5">{opt.hint}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Presets & simple tone sliders */}
      <section className="glass-panel rounded-2xl p-6 space-y-6">
        <div className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-200">Sound style</h2>
          <div className="flex flex-wrap gap-2">
            {SOUND_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                onClick={() =>
                  onChange({
                    ...settings,
                    bands: [...preset.bands] as StudioEqSettings['bands'],
                    bassGainDb: preset.bass,
                    trebleGainDb: preset.treble,
                  })
                }
                className="min-h-[38px] px-4 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs font-medium text-zinc-100 transition-colors"
              >
                {preset.name}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4 border-t border-white/[0.06] pt-5">
          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-zinc-300">Bass</span>
              <span className="font-mono tabular-nums text-zinc-400">
                {settings.bassGainDb > 0 ? `+${settings.bassGainDb}` : settings.bassGainDb} dB
              </span>
            </div>
            <input
              type="range"
              min={-6}
              max={12}
              step={0.5}
              value={settings.bassGainDb}
              onChange={(e) => update('bassGainDb', Number(e.target.value))}
              className="soundlink-slider"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-zinc-300">Treble</span>
              <span className="font-mono tabular-nums text-zinc-400">
                {settings.trebleGainDb > 0 ? `+${settings.trebleGainDb}` : settings.trebleGainDb} dB
              </span>
            </div>
            <input
              type="range"
              min={-6}
              max={12}
              step={0.5}
              value={settings.trebleGainDb}
              onChange={(e) => update('trebleGainDb', Number(e.target.value))}
              className="soundlink-slider"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-zinc-300">Volume boost</span>
              <span className="font-mono tabular-nums text-zinc-400">+{settings.boostDb} dB</span>
            </div>
            <input
              type="range"
              min={0}
              max={12}
              step={0.5}
              value={settings.boostDb}
              onChange={(e) => update('boostDb', Number(e.target.value))}
              className="soundlink-slider"
            />
          </label>
        </div>

        <div className="divide-y divide-white/[0.06] border-t border-white/[0.06] pt-2">
          <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
            <div>
              <p className="text-sm text-zinc-200">Play sound on laptop too</p>
              <p className="text-xs text-zinc-500">Keep off to avoid echo when sharing tab or system audio</p>
            </div>
            <input
              type="checkbox"
              checked={settings.localMonitor}
              onChange={(e) => update('localMonitor', e.target.checked)}
              className="w-4 h-4 accent-lime-400 rounded"
            />
          </label>

          <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
            <div>
              <p className="text-sm text-zinc-200">Reduce background hum</p>
              <p className="text-xs text-zinc-500">Helpful when streaming voice or microphone input</p>
            </div>
            <input
              type="checkbox"
              checked={settings.noiseReduction}
              onChange={(e) => update('noiseReduction', e.target.checked)}
              className="w-4 h-4 accent-lime-400 rounded"
            />
          </label>
        </div>

        <details className="border-t border-white/[0.06] pt-4">
          <summary className="text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer select-none">
            Advanced: 5-band equalizer
          </summary>
          <div className="grid grid-cols-5 gap-2 pt-5">
            {EQ_FREQUENCIES.map((freq, idx) => {
              const val = settings.bands[idx];
              return (
                <div key={freq} className="flex flex-col items-center gap-2">
                  <span className="font-mono tabular-nums text-xs text-zinc-300">
                    {val > 0 ? `+${val}` : val}
                  </span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={val}
                    onChange={(e) => updateBand(idx, Number(e.target.value))}
                    aria-label={`${BAND_LABELS[idx]} equalizer gain`}
                    className="eq-slider"
                  />
                  <span className="text-xs text-zinc-500 font-mono">{BAND_LABELS[idx]}</span>
                </div>
              );
            })}
          </div>
        </details>
      </section>

      {/* Simple Bluetooth & USB hint */}
      <p className="text-xs text-zinc-500 leading-relaxed text-center">
        Using a Bluetooth speaker? Pair it in your phone’s Bluetooth Settings, then connect that phone to SoundLink. For Android wired audio, enable USB Tethering and open the pairing link.
      </p>
    </div>
  );
}
