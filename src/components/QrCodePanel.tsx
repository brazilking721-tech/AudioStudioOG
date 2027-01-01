import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { AlertTriangle, Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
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
  const [qrMode, setQrMode] = useState<'server' | 'client' | 'failed'>('server');
  const [clientQrDataUrl, setClientQrDataUrl] = useState('');
  const [qrRetryNonce, setQrRetryNonce] = useState(0);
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

  const { effectiveOrigin, effectiveUrl } = useMemo(() => {
    if (!session) return { effectiveOrigin: '', effectiveUrl: '' };
    const defaultOrigin =
      session.baseUrl ||
      (() => {
        try {
          return new URL(session.pairingUrl).origin;
        } catch {
          return window.location.origin;
        }
      })();
    const trimmed = customUrl.trim();
    if (!trimmed) {
      return { effectiveOrigin: defaultOrigin, effectiveUrl: session.pairingUrl };
    }
    try {
      const isLocal = /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(trimmed);
      const withProto = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `${isLocal ? 'http' : 'https'}://${trimmed}`;
      const base = new URL(withProto);
      if (base.protocol !== 'http:' && base.protocol !== 'https:') {
        return { effectiveOrigin: defaultOrigin, effectiveUrl: session.pairingUrl };
      }
      const out = new URL(base.origin);
      out.searchParams.set('role', 'receiver');
      out.searchParams.set('pair', session.pairingCode);
      out.searchParams.set('t', session.pairingToken);
      return { effectiveOrigin: base.origin, effectiveUrl: out.toString() };
    } catch {
      return { effectiveOrigin: defaultOrigin, effectiveUrl: session.pairingUrl };
    }
  }, [customUrl, session]);

  const serverQrUrl = useMemo(() => {
    if (!session || !effectiveOrigin) return '';
    const params = new URLSearchParams({
      pair: session.pairingCode,
      t: session.pairingToken,
      base: effectiveOrigin,
      v: String(qrRetryNonce),
    });
    return `/api/qr.png?${params.toString()}`;
  }, [effectiveOrigin, qrRetryNonce, session]);

  const remainingMs = session ? Math.max(0, (session.ttlMs ?? 600_000) - elapsedMs) : 0;
  const expired = Boolean(session && remainingMs <= 0);

  useEffect(() => {
    setQrMode('server');
    setClientQrDataUrl('');
  }, [serverQrUrl]);

  useEffect(() => {
    if (qrMode !== 'client' || !effectiveUrl || expired) return;
    let cancelled = false;
    QRCode.toDataURL(effectiveUrl, {
      width: 480,
      margin: 4,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelled) setClientQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrMode('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveUrl, expired, qrMode]);

  const handleCopy = async (value: string, key: 'code' | 'link') => {
    if (await copySafely(value)) {
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1500);
    }
  };

  if (!session) {
    return (
      <div className="py-10 text-center space-y-3">
        <p className="text-sm font-semibold text-[#111111]">
          {signalingState === 'disconnected'
            ? 'Connection paused. Retrying…'
            : 'Getting your QR code…'}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="nb-btn bg-[#FFD426] text-[#111111] min-h-[40px] px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry now
          </button>
        )}
      </div>
    );
  }

  const activeQrSrc = qrMode === 'server' ? serverQrUrl : clientQrDataUrl;
  const showPrivateWarning = Boolean(session.isPrivatePreview && !customUrl.trim());

  return (
    <div className="flex flex-col items-center gap-3.5 text-center">
      {/* Crisp white QR code framed in bold neo-brutalist border + shadow */}
      <div className="w-[188px] h-[188px] rounded-2xl bg-white border-[2.5px] border-[#111111] shadow-[4px_4px_0_#111111] p-1.5 flex items-center justify-center shrink-0">
        {expired ? (
          <div className="text-center px-3 space-y-2">
            <p className="text-xs font-bold text-[#111111]">Code expired</p>
            <button
              type="button"
              onClick={onRegenerate}
              className="nb-btn px-3 py-1.5 bg-[#FFD426] text-[#111111] text-xs font-bold"
            >
              Refresh
            </button>
          </div>
        ) : qrMode === 'failed' ? (
          <div className="text-center px-3 space-y-2">
            <p className="text-xs font-bold text-[#111111]">QR could not load</p>
            <button
              type="button"
              onClick={() => {
                setQrRetryNonce((n) => n + 1);
                setQrMode('server');
              }}
              className="nb-btn px-3 py-1.5 bg-[#FFD426] text-[#111111] text-xs font-bold inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              Retry
            </button>
          </div>
        ) : activeQrSrc ? (
          <img
            src={activeQrSrc}
            alt={`Scan to connect with code ${session.pairingCode}`}
            className="w-full h-full object-contain rounded-lg"
            onError={() => {
              if (qrMode === 'server') {
                setQrMode('client');
              } else {
                setQrMode('failed');
              }
            }}
          />
        ) : (
          <p className="text-xs font-bold text-[#111111]">Loading QR…</p>
        )}
      </div>

      {/* 6-digit code */}
      <div className="space-y-0.5">
        <p
          className={`font-mono tabular-nums text-3xl font-bold tracking-[0.18em] ${
            expired ? 'text-[#111111]/40 line-through' : 'text-[#111111]'
          }`}
        >
          {session.pairingCode.slice(0, 3)} {session.pairingCode.slice(3)}
        </p>
        <p className="text-xs text-[#111111]/60 font-mono tabular-nums font-medium">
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
          className="nb-btn min-h-[38px] px-3 py-1.5 bg-white text-[#111111] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          {copied === 'code' ? <Check className="w-3.5 h-3.5 text-[#178A35]" /> : <Copy className="w-3.5 h-3.5" />}
          {copied === 'code' ? 'Copied' : 'Copy code'}
        </button>

        <button
          type="button"
          onClick={() => void handleCopy(effectiveUrl, 'link')}
          className="nb-btn min-h-[38px] px-3 py-1.5 bg-white text-[#111111] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          {copied === 'link' ? <Check className="w-3.5 h-3.5 text-[#178A35]" /> : <Copy className="w-3.5 h-3.5" />}
          {copied === 'link' ? 'Copied' : 'Copy link'}
        </button>

        <button
          type="button"
          onClick={onRegenerate}
          className="nb-btn min-h-[38px] px-3 py-1.5 bg-[#FFD426] text-[#111111] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          New
        </button>
      </div>

      {showPrivateWarning && (
        <div className="w-full rounded-xl bg-[#FFE48C] border-2 border-[#111111] px-3 py-2 text-left flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-[#111111] shrink-0 mt-0.5" />
          <p className="text-[11px] leading-snug font-medium text-[#111111]">
            Private editor preview link — phones cannot open it directly. Open the{' '}
            <strong className="font-bold">Shared / Published link</strong> on both laptop and phone to scan and connect.
          </p>
        </div>
      )}

      <div className="flex flex-wrap justify-center items-center gap-x-4 gap-y-1 text-xs font-bold">
        <a
          href={effectiveUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#111111] underline decoration-2 underline-offset-2 hover:text-[#6B4AE2] inline-flex items-center gap-1"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Test in new tab
        </a>
        <button
          type="button"
          onClick={() => setShowCustomUrl((v) => !v)}
          className="text-[#111111]/60 hover:text-[#111111]"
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
          className="w-full h-10 rounded-xl bg-[#FAF9F5] border-2 border-[#111111] px-3 text-xs font-mono text-[#111111] placeholder:text-[#111111]/40 focus:outline-none"
        />
      )}
    </div>
  );
}

