import { RotateCcw, ShieldCheck, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import {
  DEFAULT_STUDIO_SETTINGS,
  EQ_FREQUENCIES,
  QUALITY_PRESETS,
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

const EQ_PRESETS: { name: string; bands: [number, number, number, number, number]; bass: number; treble: number }[] = [
  { name: 'Flat', bands: [0, 0, 0, 0, 0], bass: 0, treble: 0 },
  { name: 'Cinema', bands: [4, 2, -1, 2, 3], bass: 3, treble: 1 },
  { name: 'Voice & Lecture', bands: [-4, -1, 4, 4, 1], bass: -2, treble: 1 },
  { name: 'Bass Warmth', bands: [5, 3, 0, 0, 1], bass: 4, treble: 0 },
  { name: 'Late Night', bands: [-3, 0, 2, 1, -2], bass: -2, treble: -2 },
];

export function AudioStudioPanel({
  settings,
  sampleRate,
  peakReductionDb,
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
    <div className="space-y-8">
      {/* Header row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-semibold text-zinc-50 tracking-tight">
            Audio Enhancement Studio
          </h2>
          <p className="text-sm text-zinc-400">
            Real-time Web Audio API processing applied before Opus encoding and transmission.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <span className="text-xs font-mono tabular-nums text-zinc-500">
            {sampleRate ? `${(sampleRate / 1000).toFixed(1)} kHz DSP` : '48.0 kHz ready'}
          </span>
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
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-zinc-300 hover:bg-white/[0.06] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset EQ
          </button>
        </div>
      </div>

      {/* Quality modes */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-zinc-200">Streaming quality mode</h3>
          <span className="text-xs font-mono tabular-nums text-zinc-500">
            Opus target {(QUALITY_PRESETS[settings.qualityMode].bitrateBps / 1000).toFixed(0)} kbps
            {' · '}
            {QUALITY_PRESETS[settings.qualityMode].ptimeMs} ms frames
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {(['low-latency', 'balanced', 'high-quality'] as QualityMode[]).map((modeId) => {
            const preset = QUALITY_PRESETS[modeId];
            const active = settings.qualityMode === modeId;
            return (
              <button
                key={modeId}
                type="button"
                onClick={() => update('qualityMode', modeId)}
                className={`text-left p-4 rounded-xl border transition-colors ${
                  active
                    ? 'bg-lime-400/10 border-lime-400/50 text-zinc-50'
                    : 'bg-white/[0.02] border-white/[0.08] text-zinc-300 hover:bg-white/[0.05]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm">{preset.label}</span>
                  <span className="font-mono tabular-nums text-xs text-zinc-400">
                    {preset.bitrateBps / 1000}k
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">
                  {preset.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* EQ + Tone Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <section className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-lime-400" />
              <h3 className="text-sm font-medium text-zinc-100">5-Band Equalizer</h3>
            </div>
            <div className="flex flex-wrap items-center gap-1 bg-white/[0.04] p-1 rounded-lg">
              {EQ_PRESETS.map((preset) => (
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
                  className="px-2.5 py-1 rounded-md text-xs font-medium text-zinc-300 hover:text-zinc-50 hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0"
                >
                  {preset.name}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-5 gap-2 pt-2">
            {EQ_FREQUENCIES.map((freq, idx) => {
              const val = settings.bands[idx];
              return (
                <div key={freq} className="flex flex-col items-center gap-2">
                  <span className="font-mono tabular-nums text-xs text-zinc-300">
                    {val > 0 ? `+${val}` : val} dB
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
        </section>

        <section className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-5">
          <h3 className="text-sm font-medium text-zinc-100">Tone &amp; Protection</h3>

          <div className="space-y-4">
            <label className="block space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-zinc-300">Bass shelf (110 Hz)</span>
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
                <span className="text-zinc-300">Treble shelf (6.5 kHz)</span>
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
                <span className="text-zinc-300">Volume boost (with limiter)</span>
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
                <p className="text-sm text-zinc-200">Clipping protection limiter</p>
                <p className="text-xs text-zinc-500 font-mono tabular-nums">
                  {peakReductionDb > 0
                    ? `Active reduction: -${peakReductionDb.toFixed(1)} dB`
                    : 'Caps peaks at -1.5 dBFS'}
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings.limiterEnabled}
                onChange={(e) => update('limiterEnabled', e.target.checked)}
                className="w-4 h-4 accent-lime-400 rounded"
              />
            </label>

            <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm text-zinc-200">Low-frequency noise reduction</p>
                <p className="text-xs text-zinc-500">85 Hz high-pass filter for voice/mic sources</p>
              </div>
              <input
                type="checkbox"
                checked={settings.noiseReduction}
                onChange={(e) => update('noiseReduction', e.target.checked)}
                className="w-4 h-4 accent-lime-400 rounded"
              />
            </label>

            <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm text-zinc-200 flex items-center gap-1.5">
                  {settings.localMonitor ? (
                    <Volume2 className="w-3.5 h-3.5 text-lime-400" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5 text-zinc-500" />
                  )}
                  Laptop speaker monitoring
                </p>
                <p className="text-xs text-zinc-500">
                  Off by default to prevent echo when streaming system audio
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings.localMonitor}
                onChange={(e) => update('localMonitor', e.target.checked)}
                className="w-4 h-4 accent-lime-400 rounded"
              />
            </label>
          </div>
        </section>
      </div>

      <div className="flex items-start gap-2.5 text-xs text-zinc-400 pt-1">
        <ShieldCheck className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
        <p>
          All DSP runs locally in your browser via Web Audio API. Streamed audio is transmitted peer-to-peer with DTLS-SRTP encryption and is never stored or recorded.
        </p>
      </div>
    </div>
  );
}
