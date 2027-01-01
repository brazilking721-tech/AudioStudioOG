import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import type { HostSessionSnapshot } from '../types/protocol';

interface QrCodePanelProps {
  session: HostSessionSnapshot | null;
  signalingState: 'connecting' | 'connected' | 'disconnected';
  onRegenerate: () => void;
  onOpenReceiverPreview: () => void;
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function QrCodePanel({
  session,
  signalingState,
  onRegenerate,
  onOpenReceiverPreview,
}: QrCodePanelProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [now, setNow] = useState(() => Date.now());
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);

  useEffect(() => {
    if (!session?.pairingUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(session.pairingUrl, {
      width: 240,
      margin: 2,
      color: {
        dark: '#09090b',
        light: '#f4f4f5',
      },
      errorCorrectionLevel: 'M',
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
  }, [session?.pairingUrl]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const remainingMs = session ? Math.max(0, session.expiresAt - now) : 0;
  const expired = Boolean(session && remainingMs <= 0);

  const copyText = async (value: string, key: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard blocked inside some restricted frames
    }
  };

  if (signalingState === 'connecting' || !session) {
    return (
      <div className="py-10 text-center space-y-2">
        <p className="text-sm text-zinc-300">
          {signalingState === 'disconnected'
            ? 'Reconnecting to signaling server…'
            : 'Generating secure pairing session…'}
        </p>
        <p className="text-xs text-zinc-500">
          A temporary 6-digit code and QR token appear once connected.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-6 items-start">
      <div className="flex flex-col items-center gap-3">
        <div className="w-[200px] h-[200px] rounded-xl bg-zinc-100 p-2 flex items-center justify-center overflow-hidden">
          {qrDataUrl && !expired ? (
            <img
              src={qrDataUrl}
              alt={`QR code to pair receiver using code ${session.pairingCode}`}
              className="w-full h-full object-contain rounded-md"
            />
          ) : (
            <div className="text-center px-4 space-y-2">
              <p className="text-xs font-medium text-zinc-900">
                {expired ? 'QR code expired' : 'Generating QR…'}
              </p>
              {expired && (
                <button
                  type="button"
                  onClick={onRegenerate}
                  className="px-3 py-1.5 rounded-md bg-zinc-900 text-zinc-100 text-xs font-medium"
                >
                  Refresh
                </button>
              )}
            </div>
          )}
        </div>
        <span className="text-xs text-zinc-500">
          Scan with your phone camera
        </span>
      </div>

      <div className="space-y-5 min-w-0">
        <div className="space-y-1.5">
          <p className="text-xs text-zinc-400">Temporary 6-digit pairing code</p>
          <div className="flex items-center flex-wrap gap-3">
            <span
              className={`font-mono tabular-nums text-4xl font-semibold tracking-[0.2em] ${
                expired ? 'text-zinc-600 line-through' : 'text-zinc-50'
              }`}
            >
              {session.pairingCode.slice(0, 3)} {session.pairingCode.slice(3)}
            </span>
            <button
              type="button"
              onClick={() => copyText(session.pairingCode, 'code')}
              className="min-h-[40px] px-3 py-2 rounded-lg border border-white/10 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              aria-label="Copy pairing code"
            >
              {copiedKey === 'code' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-lime-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy
                </>
              )}
            </button>
          </div>
          <div className="flex items-center gap-2 text-xs text-zinc-500 font-mono tabular-nums">
            <span className={expired ? 'text-amber-400' : 'text-zinc-400'}>
              {expired ? 'Expired' : `Expires in ${formatCountdown(remainingMs)}`}
            </span>
            <span aria-hidden="true">·</span>
            <span>Host approval required</span>
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-xs text-zinc-400">Direct receiver link</p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={session.pairingUrl}
              aria-label="Direct receiver pairing URL"
              className="w-full min-w-0 bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-xs font-mono text-zinc-300 truncate"
            />
            <button
              type="button"
              onClick={() => copyText(session.pairingUrl, 'link')}
              className="min-h-[38px] px-3 py-2 rounded-lg border border-white/10 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
            >
              {copiedKey === 'link' ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={onRegenerate}
            className="min-h-[40px] px-4 py-2 rounded-lg border border-white/12 text-sm font-medium text-zinc-200 hover:bg-white/[0.06] transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-4 h-4" />
            New code
          </button>
          <a
            href={session.pairingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[40px] px-4 py-2 rounded-lg bg-lime-400/10 text-lime-300 hover:bg-lime-400/20 text-sm font-medium transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-4 h-4" />
            Open receiver in new tab
          </a>
        </div>
      </div>
    </div>
  );
}
