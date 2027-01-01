import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import type { HostSessionSnapshot } from '../types/protocol';

interface QrCodePanelProps {
  session: HostSessionSnapshot | null;
  signalingState: 'connecting' | 'connected' | 'disconnected';
  onRegenerate: () => void;
  onRetry?: () => void;
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function copySafely(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function QrCodePanel({
  session,
  signalingState,
  onRegenerate,
  onRetry,
}: QrCodePanelProps) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const [customUrl, setCustomUrl] = useState('');
  const [showCustomUrl, setShowCustomUrl] = useState(false);

  useEffect(() => {
    setElapsedMs(0);
    if (!session) return;
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      setElapsedMs(performance.now() - startedAt);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [session?.sessionId, session?.pairingToken, session?.pairingCode]);

  const effectiveUrl = useMemo(() => {
    if (!session) return '';
    const trimmed = customUrl.trim();
    if (!trimmed) return session.pairingUrl;
    try {
      const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const base = new URL(withProto);
      if (base.protocol !== 'http:' && base.protocol !== 'https:') return session.pairingUrl;
      const out = new URL(base.origin);
      out.searchParams.set('role', 'receiver');
      out.searchParams.set('pair', session.pairingCode);
      out.searchParams.set('t', session.pairingToken);
      return out.toString();
    } catch {
      return session.pairingUrl;
    }
  }, [customUrl, session]);

  const remainingMs = session ? Math.max(0, (session.ttlMs ?? 300_000) - elapsedMs) : 0;
  const expired = Boolean(session && remainingMs <= 0);

  useEffect(() => {
    if (!effectiveUrl || expired) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(effectiveUrl, {
      width: 480,
      margin: 4,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveUrl, expired]);

  const handleCopy = async (value: string, key: 'code' | 'link') => {
    if (await copySafely(value)) {
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1500);
    }
  };

  if (!session) {
    return (
      <div className="py-10 text-center space-y-3">
        <p className="text-sm text-zinc-300">
          {signalingState === 'disconnected'
            ? 'Connection paused. Retrying…'
            : 'Getting your QR code…'}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="min-h-[36px] px-4 py-1.5 rounded-lg border border-white/12 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry now
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 text-center">
      {/* Crisp white QR code */}
      <div className="w-[180px] h-[180px] rounded-2xl bg-white p-1.5 flex items-center justify-center shrink-0">
        {qrDataUrl && !expired ? (
          <img
            src={qrDataUrl}
            alt={`Scan to connect with code ${session.pairingCode}`}
            className="w-full h-full object-contain rounded-lg"
          />
        ) : (
          <div className="text-center px-3 space-y-2">
            <p className="text-xs font-medium text-zinc-900">
              {expired ? 'Code expired' : 'Loading QR…'}
            </p>
            {expired && (
              <button
                type="button"
                onClick={onRegenerate}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 text-white text-xs font-medium"
              >
                Refresh
              </button>
            )}
          </div>
        )}
      </div>

      {/* 6-digit code */}
      <div className="space-y-0.5">
        <p
          className={`font-mono tabular-nums text-3xl font-semibold tracking-[0.2em] ${
            expired ? 'text-zinc-600 line-through' : 'text-zinc-50'
          }`}
        >
          {session.pairingCode.slice(0, 3)} {session.pairingCode.slice(3)}
        </p>
        <p className="text-xs text-zinc-500 font-mono tabular-nums">
          {expired
            ? 'Expired — tap New'
            : `${signalingState === 'disconnected' ? 'Reconnecting · ' : ''}Valid ${formatCountdown(remainingMs)}`}
        </p>
      </div>

      {/* Action row */}
      <div className="flex flex-wrap justify-center items-center gap-2">
        <button
          type="button"
          onClick={() => void handleCopy(session.pairingCode, 'code')}
          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/12 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          {copied === 'code' ? <Check className="w-3.5 h-3.5 text-lime-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copied === 'code' ? 'Copied' : 'Copy code'}
        </button>

        <button
          type="button"
          onClick={() => void handleCopy(effectiveUrl, 'link')}
          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/12 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          {copied === 'link' ? <Check className="w-3.5 h-3.5 text-lime-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copied === 'link' ? 'Copied' : 'Copy link'}
        </button>

        <button
          type="button"
          onClick={onRegenerate}
          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/12 text-xs font-medium text-zinc-300 hover:bg-white/[0.06] inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          New
        </button>
      </div>

      <div className="flex flex-wrap justify-center items-center gap-x-4 gap-y-1 text-xs">
        <a
          href={effectiveUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-lime-300 hover:text-lime-200 inline-flex items-center gap-1 font-medium"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Test in new tab
        </a>
        <button
          type="button"
          onClick={() => setShowCustomUrl((v) => !v)}
          className="text-zinc-500 hover:text-zinc-300"
        >
          {showCustomUrl ? 'Hide link' : 'Custom link'}
        </button>
      </div>

      {showCustomUrl && (
        <input
          type="text"
          value={customUrl}
          onChange={(e) => setCustomUrl(e.target.value)}
          placeholder="Paste shared link or http://192.168.x.x:3000"
          className="w-full h-9 rounded-lg bg-black/50 border border-white/12 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-lime-400/70 focus:outline-none"
        />
      )}
    </div>
  );
}
