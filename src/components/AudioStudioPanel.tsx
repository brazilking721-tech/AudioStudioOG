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
    <div className="max-w-3xl mx-auto space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-4xl font-extrabold text-[#111111] tracking-[-0.03em]">
            Audio Settings
          </h1>
          <p className="text-sm font-medium text-[#111111]/65">
            Tune quality, bass, and speaker presets while streaming.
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
          className="nb-btn min-h-[40px] px-4 py-2 bg-white text-[#111111] text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset
        </button>
      </div>

      {/* Quality */}
      <div>
        <span className="nb-folder-tab bg-[#FFD426]" aria-hidden="true" />
        <section className="nb-card p-6 space-y-4">
          <h2 className="font-display text-lg font-extrabold text-[#111111]">
            Streaming quality
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {QUALITY_OPTIONS.map((opt) => {
              const active = settings.qualityMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => update('qualityMode', opt.id)}
                  className={`text-left p-4 rounded-2xl border-2 border-[#111111] transition-all ${
                    active
                      ? 'bg-[#FFD426] shadow-[4px_4px_0_#111111] -translate-x-0.5 -translate-y-0.5'
                      : 'bg-[#FAF9F5] shadow-[2px_2px_0_#111111] hover:bg-white'
                  }`}
                >
                  <p className="font-display text-sm font-extrabold text-[#111111]">{opt.label}</p>
                  <p className="text-xs font-medium text-[#111111]/70 mt-0.5">{opt.hint}</p>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Presets & tone sliders */}
      <div>
        <span className="nb-folder-tab bg-[#B6E623]" aria-hidden="true" />
        <section className="nb-card p-6 space-y-6">
          <div className="space-y-3">
            <h2 className="font-display text-lg font-extrabold text-[#111111]">Sound style</h2>
            <div className="flex flex-wrap gap-2.5">
              {SOUND_PRESETS.map((preset, i) => {
                const colors = ['#FFFFFF', '#8C6BFF', '#FFE48C', '#26D052'];
                return (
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
                    className="nb-btn min-h-[40px] px-4 py-2 text-[#111111] text-xs font-bold"
                    style={{ backgroundColor: colors[i % colors.length] }}
                  >
                    {preset.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-4 border-t-2 border-[#111111]/10 pt-5">
            <label className="block space-y-1">
              <div className="flex justify-between text-xs font-bold">
                <span className="text-[#111111]">Bass</span>
                <span className="font-mono tabular-nums text-[#111111]/70">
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
              <div className="flex justify-between text-xs font-bold">
                <span className="text-[#111111]">Treble</span>
                <span className="font-mono tabular-nums text-[#111111]/70">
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
              <div className="flex justify-between text-xs font-bold">
                <span className="text-[#111111]">Volume boost</span>
                <span className="font-mono tabular-nums text-[#111111]/70">+{settings.boostDb} dB</span>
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

          <div className="divide-y-2 divide-[#111111]/10 border-t-2 border-[#111111]/10 pt-2">
            <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm font-bold text-[#111111]">Play sound on laptop too</p>
                <p className="text-xs font-medium text-[#111111]/60">
                  Keep off to avoid echo when sharing tab or system audio
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings.localMonitor}
                onChange={(e) => update('localMonitor', e.target.checked)}
                className="w-5 h-5 accent-[#111111] rounded"
              />
            </label>

            <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm font-bold text-[#111111]">Reduce background hum</p>
                <p className="text-xs font-medium text-[#111111]/60">
                  Helpful when streaming voice or microphone input
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings.noiseReduction}
                onChange={(e) => update('noiseReduction', e.target.checked)}
                className="w-5 h-5 accent-[#111111] rounded"
              />
            </label>
          </div>

          <details className="border-t-2 border-[#111111]/10 pt-4">
            <summary className="text-xs font-bold text-[#111111] cursor-pointer select-none">
              Advanced: 5-band equalizer
            </summary>
            <div className="grid grid-cols-5 gap-2 pt-5">
              {EQ_FREQUENCIES.map((freq, idx) => {
                const val = settings.bands[idx];
                return (
                  <div key={freq} className="flex flex-col items-center gap-2">
                    <span className="font-mono tabular-nums text-xs font-bold text-[#111111]">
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
                    <span className="text-xs font-bold text-[#111111]/65 font-mono">
                      {BAND_LABELS[idx]}
                    </span>
                  </div>
                );
              })}
            </div>
          </details>
        </section>
      </div>

      {/* Simple Bluetooth & USB hint */}
      <p className="text-xs font-medium text-[#111111]/65 leading-relaxed text-center bg-white/80 rounded-xl border-2 border-[#111111] px-4 py-3">
        Using a Bluetooth speaker? Pair it in your phone’s Bluetooth Settings, then connect that phone to SoundLink. For Android wired audio, enable USB Tethering and open the pairing link.
      </p>
    </div>
  );
}
