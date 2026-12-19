import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, ExternalLink, Smartphone, X } from 'lucide-react';

interface PairingModalProps {
  open: boolean;
  onClose: () => void;
  hostLabel: string;
  webUrl: string | null;
}

export function PairingModal({ open, onClose, hostLabel, webUrl }: PairingModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setCopiedUrl(false);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers lacking `closedby` (e.g. Safari).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const handleNativeClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    onClose();
  }, [onClose]);

  const handleCopyUrl = async () => {
    if (!webUrl) return;
    try {
      await navigator.clipboard.writeText(webUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard denials in non-HTTPS contexts.
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={handleNativeClose}
      className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-zinc-800 bg-zinc-900 p-0 text-zinc-100 shadow-2xl"
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 id={titleId} className="text-lg font-semibold tracking-tight text-zinc-100">
              Connect a Device
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              Open <span className="font-medium text-zinc-200">{hostLabel}</span> directly in any
              browser — no extra apps or PINs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close connect dialog"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex flex-col items-center">
          {webUrl ? (
            <>
              <div className="rounded-2xl bg-white p-4 shadow-sm">
                <QRCodeSVG
                  value={webUrl}
                  size={196}
                  level="M"
                  bgColor="#ffffff"
                  fgColor="#09090b"
                />
              </div>

              <p className="mt-3 max-w-full truncate font-mono text-xs text-emerald-300">
                {webUrl}
              </p>

              <div className="mt-4 flex w-full gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      Copied Link
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy Link
                    </>
                  )}
                </button>
                <a
                  href={webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                >
                  Open in New Tab
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </>
          ) : (
            <div className="flex w-full flex-col items-center gap-2 rounded-2xl border border-zinc-800 bg-zinc-950 p-6 text-center text-xs text-zinc-400">
              <Smartphone className="h-6 w-6 text-zinc-500" />
              <p>
                Connect Tailscale first to generate a private HTTPS QR code for your phone or
                tablet.
              </p>
            </div>
          )}

          <ol className="mt-5 w-full space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 text-xs text-zinc-300">
            <li className="flex gap-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[11px] font-semibold text-emerald-300">
                1
              </span>
              <span>
                Turn on <strong className="text-zinc-100">Tailscale</strong> on your phone, tablet,
                or laptop.
              </span>
            </li>
            <li className="flex gap-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[11px] font-semibold text-emerald-300">
                2
              </span>
              <span>
                Scan the QR code — it opens straight into your desktop in Safari or Chrome.
              </span>
            </li>
          </ol>
        </div>
      </div>
    </dialog>
  );
}
