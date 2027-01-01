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

        const minBarH = 2.5 * dpr;
        const barH = Math.max(minBarH, normalized * targetH * 0.88);
        const x = i * (barWidth + gap);
        const y = midY - barH / 2;

        if (normalized > 0.04) {
          const alpha = 0.45 + Math.min(0.55, normalized * 0.75);
          ctx.fillStyle = `rgba(163, 230, 53, ${alpha.toFixed(3)})`;
        } else {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        }

        const radius = Math.min(barWidth / 2, 3 * dpr);
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, radius);
        ctx.fill();
      }

      if (active && totalEnergy < 0.01 && !compact) {
        ctx.fillStyle = 'rgba(161, 161, 170, 0.75)';
        ctx.font = `${11 * dpr}px "DM Sans", system-ui, sans-serif`;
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
    <div className="relative w-full" style={{ height }}>
      <canvas
        ref={canvasRef}
        className="w-full h-full block"
        aria-label={active ? 'Live audio frequency spectrum' : idleLabel}
      />
      {!active && (
        <div className="pointer-events-none absolute inset-0 flex items-end justify-center pb-2">
          <span className="text-xs text-zinc-500">{idleLabel}</span>
        </div>
      )}
    </div>
  );
}
