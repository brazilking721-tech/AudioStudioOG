import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import type { HostSessionSnapshot } from '../types/protocol';

interface QrCodePanelProps {
  session: HostSessionSnapshot | null;
  signalingState: 'connecting' | 'connected' | 'disconnected';
  onRegenerate: () => void;
  onOpenReceiverPreview?: () => void;
}

function formatCountdown(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function buildEffectivePairingUrl(baseUrlOverride: string, fallbackUrl: string, code: string, token: string): string {
  const trimmed = baseUrlOverride.trim();
  if (!trimmed) return fallbackUrl;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallbackUrl;
    const out = new URL(parsed.origin);
    out.searchParams.set('role', 'receiver');
    out.searchParams.set('pair', code);
    out.searchParams.set('t', token);
    return out.toString();
  } catch {
    return fallbackUrl;
  }
}

async function copySafely(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback below for restricted iframe permissions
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
}: QrCodePanelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [showAddressEditor, setShowAddressEditor] = useState(false);

  const effectiveUrl = useMemo(() => {
    if (!session) return '';
    return buildEffectivePairingUrl(
      customBaseUrl,
      session.pairingUrl,
      session.pairingCode,
      session.pairingToken,
    );
  }, [customBaseUrl, session]);

  const isCustomInvalid = useMemo(() => {
    const t = customBaseUrl.trim();
    if (!t) return false;
    try {
      const withProto = /^https?:\/\//i.test(t) ? t : `https://${t}`;
      const p = new URL(withProto);
      return p.protocol !== 'http:' && p.protocol !== 'https:';
    } catch {
      return true;
    }
  }, [customBaseUrl]);

  const remainingMs = session ? Math.max(0, session.expiresAt - now) : 0;
  const expired = Boolean(session && remainingMs <= 0);
  const effectiveIsPrivateDev = useMemo(() => {
    if (!effectiveUrl) return false;
    try {
      return new URL(effectiveUrl).hostname.startsWith('ais-dev-');
    } catch {
      return false;
    }
  }, [effectiveUrl]);

  // Render crisp high-contrast QR directly onto canvas (reliable on all phones & strict CSP)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !effectiveUrl || expired) return;
    setQrError(null);
    QRCode.toCanvas(
      canvas,
      effectiveUrl,
      {
        width: 240,
        margin: 4,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      },
      (err) => {
        if (err) setQrError('Could not render QR code. Use the 6-digit code or direct link.');
      },
    );
  }, [effectiveUrl, expired]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const copyText = async (value: string, key: 'code' | 'link') => {
    const ok = await copySafely(value);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    }
  };

  const downloadQr = () => {
    const canvas = canvasRef.current;
    if (!canvas || !session) return;
    try {
      const a = document.createElement('a');
      a.download = `soundlink-pair-${session.pairingCode}.png`;
      a.href = canvas.toDataURL('image/png');
      a.click();
    } catch {
      // ignore download block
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
          A temporary 6-digit code and QR code will appear once connected.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Helpful notice when viewing from a private ais-dev- preview URL */}
      {effectiveIsPrivateDev && (
        <div className="p-4 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] flex flex-col sm:flex-row sm:items-start gap-3">
          <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
          <div className="space-y-2 text-xs text-zinc-200 leading-relaxed flex-1">
            <p>
              This QR code currently points to a private preview URL (
              <span className="font-mono text-amber-200">ais-dev-…</span>
              ), which may ask your phone to sign in. Open SoundLink using the{' '}
              <strong className="text-zinc-50">Shared App URL</strong> (or paste it below) so any phone camera opens it directly.
            </p>
            <button
              type="button"
              onClick={() => setShowAddressEditor(true)}
              className="text-lime-300 hover:text-lime-200 font-medium underline underline-offset-4"
            >
              Set custom / shared URL for QR code
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-[248px_1fr] gap-8 items-start">
        <div className="flex flex-col items-center gap-3">
          <div className="w-[248px] h-[248px] rounded-xl bg-white p-1 flex items-center justify-center overflow-hidden">
            {!expired && !qrError ? (
              <canvas
                ref={canvasRef}
                width={240}
                height={240}
                aria-label={`QR code to pair receiver using code ${session.pairingCode}`}
                className="w-[240px] h-[240px] block"
              />
            ) : (
              <div className="text-center px-4 space-y-2">
                <p className="text-xs font-medium text-zinc-900">
                  {expired ? 'QR code expired' : qrError}
                </p>
                {expired && (
                  <button
                    type="button"
                    onClick={onRegenerate}
                    className="px-3 py-1.5 rounded-md bg-zinc-900 text-zinc-100 text-xs font-medium"
                  >
                    Generate new QR
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-3 text-xs text-zinc-400">
            <span>Scan with phone camera</span>
            {!expired && !qrError && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={downloadQr}
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-lime-300 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Save PNG
                </button>
              </>
            )}
          </div>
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
                onClick={() => void copyText(session.pairingCode, 'code')}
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
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-zinc-400">Direct receiver link</p>
              <button
                type="button"
                onClick={() => setShowAddressEditor((v) => !v)}
                className="text-xs text-lime-300 hover:text-lime-200"
              >
                {showAddressEditor ? 'Hide URL options' : 'Change QR address'}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={effectiveUrl}
                aria-label="Direct receiver pairing URL"
                className="w-full min-w-0 bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-xs font-mono text-zinc-300 truncate"
              />
              <button
                type="button"
                onClick={() => void copyText(effectiveUrl, 'link')}
                className="min-h-[38px] px-3 py-2 rounded-lg border border-white/10 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
              >
                {copiedKey === 'link' ? 'Copied' : 'Copy link'}
              </button>
            </div>

            {showAddressEditor && (
              <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-300">
                    Custom public URL or laptop Wi-Fi IP (updates QR immediately)
                  </span>
                  <input
                    type="text"
                    value={customBaseUrl}
                    onChange={(e) => setCustomBaseUrl(e.target.value)}
                    placeholder="https://your-shared-url.example.com or http://192.168.1.10:3000"
                    className="w-full h-10 rounded-lg bg-black/50 border border-white/12 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-lime-400/70 focus:outline-none"
                  />
                </label>
                {isCustomInvalid && (
                  <p className="text-xs text-amber-300">Enter a valid http:// or https:// address.</p>
                )}
                {session.lanUrls && session.lanUrls.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-zinc-500">Detected Wi-Fi IPs:</span>
                    {session.lanUrls.map((url) => (
                      <button
                        key={url}
                        type="button"
                        onClick={() => setCustomBaseUrl(url)}
                        className="px-2.5 py-1 rounded-md border border-white/12 text-xs font-mono text-zinc-200 hover:bg-white/[0.08]"
                      >
                        {url}
                      </button>
                    ))}
                  </div>
                )}
                {customBaseUrl && (
                  <button
                    type="button"
                    onClick={() => setCustomBaseUrl('')}
                    className="text-xs text-zinc-400 hover:text-zinc-200 underline underline-offset-4"
                  >
                    Reset to automatic URL
                  </button>
                )}
              </div>
            )}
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
              href={effectiveUrl}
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
    </div>
  );
}
