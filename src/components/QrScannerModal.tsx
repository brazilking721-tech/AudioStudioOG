import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ImageUp, X } from 'lucide-react';

interface QrScannerModalProps {
  onDecoded: (result: { code: string; token?: string }) => void;
  onClose: () => void;
}

function parseSoundLinkPayload(raw: string): { code: string; token?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Case 1: Full SoundLink URL containing ?pair=XXXXXX&t=TOKEN
  try {
    const parsed = new URL(trimmed);
    const pair = (parsed.searchParams.get('pair') || '').replace(/\D/g, '').slice(0, 6);
    const token = parsed.searchParams.get('t') || undefined;
    if (pair.length === 6) {
      return { code: pair, token };
    }
  } catch {
    // Not a URL, fall through
  }

  // Case 2: Raw 6-digit pairing code (optionally with space like "123 456")
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 6) {
    return { code: digits };
  }

  return null;
}

export function QrScannerModal({ onDecoded, onClose }: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const handledRef = useRef(false);

  const [cameraState, setCameraState] = useState<'starting' | 'active' | 'error'>('starting');
  const [message, setMessage] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleScanText = useCallback(
    (text: string): boolean => {
      if (handledRef.current) return true;
      const parsed = parseSoundLinkPayload(text);
      if (parsed) {
        handledRef.current = true;
        stopCamera();
        onDecoded(parsed);
        return true;
      }
      setMessage('That QR code is not a SoundLink pairing code. Try again.');
      return false;
    },
    [onDecoded, stopCamera],
  );

  useEffect(() => {
    let cancelled = false;
    handledRef.current = false;

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState('error');
        setMessage('Camera is not available here. You can upload a QR screenshot below.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        setCameraState('active');
        setMessage(null);

        const scanLoop = () => {
          if (cancelled || handledRef.current) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            const targetW = Math.min(640, v.videoWidth);
            const scale = targetW / v.videoWidth;
            const targetH = Math.round(v.videoHeight * scale);
            if (c.width !== targetW || c.height !== targetH) {
              c.width = targetW;
              c.height = targetH;
            }
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, targetW, targetH);
              const imgData = ctx.getImageData(0, 0, targetW, targetH);
              const decoded = jsQR(imgData.data, targetW, targetH, {
                inversionAttempts: 'attemptBoth',
              });
              if (decoded?.data) {
                if (handleScanText(decoded.data)) return;
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanLoop);
        };

        rafRef.current = requestAnimationFrame(scanLoop);
      } catch (err) {
        if (cancelled) return;
        setCameraState('error');
        const msg = err instanceof Error ? err.message : '';
        if (/denied|permission/i.test(msg)) {
          setMessage('Camera permission was blocked. Allow camera access or upload a QR photo below.');
        } else {
          setMessage('Could not open camera on this device. Upload a QR screenshot instead.');
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [handleScanText, stopCamera]);

  const handleImageUpload = (file: File | null) => {
    if (!file) return;
    setMessage(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        const maxSide = 960;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const imgData = ctx.getImageData(0, 0, c.width, c.height);
        const decoded = jsQR(imgData.data, c.width, c.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (decoded?.data) {
          handleScanText(decoded.data);
        } else {
          setMessage('No QR code found in that image. Try a clearer photo.');
        }
      };
      img.onerror = () => setMessage('Could not read that image file.');
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#111111]/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Scan QR code"
    >
      <div className="w-full max-w-sm rounded-2xl bg-[#FAF9F5] border-[3px] border-[#111111] shadow-[6px_6px_0_#111111] overflow-hidden">
        <div className="px-5 py-3.5 flex items-center justify-between border-b-[2.5px] border-[#111111] bg-white">
          <div className="flex items-center gap-2.5 text-[#111111] font-display font-extrabold text-sm">
            <span className="nb-icon-tile w-8 h-8 bg-[#8C6BFF]">
              <Camera className="w-4 h-4" strokeWidth={2.5} />
            </span>
            Scan QR Code
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="nb-btn w-9 h-9 bg-white text-[#111111] flex items-center justify-center"
            aria-label="Close scanner"
          >
            <X className="w-4 h-4" strokeWidth={2.5} />
          </button>
        </div>

        <div className="relative aspect-square bg-[#111111] overflow-hidden">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`w-full h-full object-cover ${cameraState === 'active' ? 'opacity-100' : 'opacity-0'}`}
          />
          <canvas ref={canvasRef} className="hidden" />

          {cameraState === 'active' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="w-56 h-56 rounded-2xl border-[3px] border-[#FFD426] shadow-[0_0_0_9999px_rgba(17,17,17,0.45)]" />
            </div>
          )}

          {cameraState !== 'active' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center gap-2">
              <Camera className="w-8 h-8 text-white/40" />
              <p className="text-xs font-medium text-white/85 leading-relaxed">
                {cameraState === 'starting'
                  ? 'Opening camera…'
                  : message || 'Camera unavailable.'}
              </p>
            </div>
          )}
        </div>

        <div className="p-4 space-y-3 bg-[#FAF9F5]">
          {message && cameraState === 'active' && (
            <p className="text-xs font-bold text-[#111111] bg-[#FFE48C] border-2 border-[#111111] rounded-lg px-2.5 py-1.5 text-center">
              {message}
            </p>
          )}
          <p className="text-xs font-medium text-[#111111]/70 text-center">
            Point your camera at the QR code shown on your laptop.
          </p>

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              handleImageUpload(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="nb-btn w-full min-h-[44px] px-4 py-2 bg-[#FFD426] text-[#111111] text-xs font-bold inline-flex items-center justify-center gap-2"
          >
            <ImageUp className="w-4 h-4" strokeWidth={2.5} />
            Upload QR photo instead
          </button>
        </div>
      </div>
    </div>
  );
}
