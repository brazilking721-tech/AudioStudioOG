import { useEffect, useRef } from 'react';

interface AudioVisualizerProps {
  analyser: AnalyserNode | null;
  active: boolean;
  height?: number;
  barCount?: number;
  idleLabel?: string;
  compact?: boolean;
}

/**
 * Real FFT spectrum visualizer bound directly to a Web Audio AnalyserNode.
 * Renders a calm flat baseline when no audio signal is active (never fake random bars).
 */
export function AudioVisualizer({
  analyser,
  active,
  height = 128,
  barCount = 48,
  idleLabel = 'No active audio signal',
  compact = false,
}: AudioVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    const freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

    const renderFrame = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(120, Math.round(rect.width * dpr));
      const targetH = Math.max(40, Math.round(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.clearRect(0, 0, targetW, targetH);

      const gap = Math.max(2, 3 * dpr);
      const totalGap = gap * (barCount - 1);
      const barWidth = Math.max(2, (targetW - totalGap) / barCount);
      const midY = targetH / 2;

      if (active && analyser && freqData) {
        analyser.getByteFrequencyData(freqData);
      }

      const barColors = ['#26D052', '#B6E623', '#FFD426', '#8C6BFF', '#FF4F87'];

      let totalEnergy = 0;
      for (let i = 0; i < barCount; i++) {
        let normalized = 0;
        if (active && analyser && freqData) {
          // Logarithmic bin grouping favors audible speech & music bands
          const startRatio = Math.pow(i / barCount, 1.55);
          const endRatio = Math.pow((i + 1) / barCount, 1.55);
          const startBin = Math.floor(startRatio * (freqData.length * 0.72));
          const endBin = Math.max(
            startBin + 1,
            Math.floor(endRatio * (freqData.length * 0.72)),
          );
          let sum = 0;
          let count = 0;
          for (let b = startBin; b < endBin && b < freqData.length; b++) {
            sum += freqData[b];
            count++;
          }
          normalized = count > 0 ? sum / (count * 255) : 0;
          totalEnergy += normalized;
        }

        const minBarH = 5 * dpr;
        const barH = Math.max(minBarH, normalized * targetH * 0.84);
        const x = i * (barWidth + gap);
        const y = midY - barH / 2;
        const radius = Math.min(barWidth / 2, 4 * dpr);

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, radius);
        if (normalized > 0.04) {
          ctx.fillStyle = barColors[Math.floor((i / barCount) * barColors.length) % barColors.length];
          ctx.fill();
          ctx.lineWidth = Math.max(1, 1.2 * dpr);
          ctx.strokeStyle = '#111111';
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(17, 17, 17, 0.14)';
          ctx.fill();
        }
      }

      if (active && totalEnergy < 0.01 && !compact) {
        ctx.fillStyle = 'rgba(17, 17, 17, 0.65)';
        ctx.font = `600 ${11 * dpr}px "DM Sans", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText('Waiting for audio energy', targetW / 2, targetH - 8 * dpr);
      }

      if (active && !prefersReduced) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    renderFrame();
    const onResize = () => {
      if (!active || prefersReduced) renderFrame();
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
    };
  }, [analyser, active, barCount, compact]);

  return (
    <div
      className="relative w-full rounded-xl border-2 border-[#111111] bg-[#FAF9F5] px-3 py-2"
      style={{ height }}
    >
      <canvas
        ref={canvasRef}
        className="w-full h-full block"
        aria-label={active ? 'Live audio frequency spectrum' : idleLabel}
      />
      {!active && (
        <div className="pointer-events-none absolute inset-0 flex items-end justify-center pb-2.5">
          <span className="text-xs font-medium text-[#111111]/60">{idleLabel}</span>
        </div>
      )}
    </div>
  );
}
