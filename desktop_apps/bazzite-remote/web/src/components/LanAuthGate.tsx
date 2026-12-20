import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Download,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { ApiError, authenticateLanPin, authenticateLanToken, fetchLanAuthStatus } from '../api';
import type { LanAuthStatusResponse } from '../types';

interface LanAuthGateProps {
  initialToken?: string | null;
  onAuthenticated: () => void;
}

export function LanAuthGate({ initialToken, onAuthenticated }: LanAuthGateProps) {
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [verifyingToken, setVerifyingToken] = useState(Boolean(initialToken));
  const [error, setError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<LanAuthStatusResponse | null>(null);
  const triedTokenRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchLanAuthStatus(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setAuthStatus(data);
        }
      })
      .catch(() => {
        // Ignore; user can still submit PIN.
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!initialToken || triedTokenRef.current) return;
    triedTokenRef.current = true;
    setVerifyingToken(true);
    setError(null);

    void authenticateLanToken(initialToken)
      .then(() => {
        const cleanUrl = `${window.location.pathname}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
        onAuthenticated();
      })
      .catch((err) => {
        const cleanUrl = `${window.location.pathname}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
        setError(
          err instanceof ApiError
            ? err.message
            : 'QR login link could not be verified. Enter the 6-digit PIN shown on your PC.',
        );
        setVerifyingToken(false);
      });
  }, [initialToken, onAuthenticated]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = pin.replace(/\D/g, '').slice(0, 6);
    if (cleaned.length !== 6) {
      setError('Enter the 6-digit PIN shown on the Host tab of your PC.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await authenticateLanPin(cleaned);
      onAuthenticated();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to verify PIN right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const isHttp = typeof window !== 'undefined' && window.location.protocol === 'http:';
  const showHttpsSwitch = isHttp && Boolean(authStatus?.https_url);

  return (
    <div className="app-bg safe-pt safe-pb flex min-h-dvh flex-col items-center justify-center text-zinc-100">
      <div className="safe-px w-full max-w-md py-8">
        <div className="rounded-3xl border border-zinc-800 bg-zinc-900/90 p-7 shadow-2xl backdrop-blur-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-500/35 bg-emerald-500/15 text-emerald-300">
            {verifyingToken ? (
              <Loader2 className="h-6 w-6 animate-spin" />
            ) : (
              <KeyRound className="h-6 w-6" />
            )}
          </div>

          <div className="mt-4 text-center">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
              {authStatus?.hostname ? `Unlock ${authStatus.hostname}` : 'Local Network Unlock'}
            </h1>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {verifyingToken
                ? 'Verifying your QR sign-in link…'
                : 'Enter the 6-digit access PIN shown on your PC’s Host tab, or scan the Local Wi-Fi QR code.'}
            </p>
          </div>

          {!verifyingToken && (
            <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
              <div>
                <label htmlFor="lan-pin-input" className="sr-only">
                  6-digit access PIN
                </label>
                <input
                  id="lan-pin-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={6}
                  placeholder="••••••"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full rounded-2xl border border-zinc-700 bg-zinc-950/90 px-4 py-3.5 text-center font-mono text-2xl font-semibold tracking-[0.4em] text-zinc-50 placeholder:text-zinc-700 focus:border-emerald-500/70 focus:outline-none focus:ring-2 focus:ring-emerald-500/25"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <p>{error}</p>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || pin.length !== 6}
                className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3 text-sm font-semibold text-zinc-950 shadow-lg transition hover:bg-emerald-400 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Unlocking…</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-4 w-4" />
                    <span>Unlock Device</span>
                  </>
                )}
              </button>
            </form>
          )}

          {(showHttpsSwitch || authStatus?.ca_available) && (
            <div className="mt-6 space-y-2 border-t border-zinc-800/80 pt-4 text-center text-xs">
              {showHttpsSwitch && authStatus?.https_url && (
                <a
                  href={authStatus.https_url}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 font-medium text-emerald-300 transition hover:bg-emerald-500/20"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>Switch to Local HTTPS</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              )}
              {authStatus?.ca_available && (
                <a
                  href="/api/v1/lan/ca.crt"
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
                >
                  <Download className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Download HTTPS Certificate (.crt)</span>
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
