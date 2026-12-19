import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Monitor,
  Network,
  ShieldCheck,
} from 'lucide-react';
import {
  ApiError,
  authorizePortal,
  fetchSetupState,
  grantTailscaleOperator,
  setupTailscale,
} from '../api';
import type { SetupStateResponse } from '../types';

type WizardStep = 1 | 2;

interface OnboardingWizardProps {
  initialState: SetupStateResponse;
  onStateChange: (next: SetupStateResponse) => void;
  onComplete: () => void;
  onSkip: () => void;
}

const STEPS: Array<{ id: WizardStep; title: string; subtitle: string }> = [
  { id: 1, title: 'Tailscale', subtitle: 'Private HTTPS' },
  { id: 2, title: 'Screen Sharing', subtitle: 'KDE Wayland' },
];

export function OnboardingWizard({
  initialState,
  onStateChange,
  onComplete,
  onSkip,
}: OnboardingWizardProps) {
  const [setupState, setSetupState] = useState<SetupStateResponse>(initialState);
  const [step, setStep] = useState<WizardStep>(() =>
    initialState.tailscale_connected && initialState.tailscale_https_ready ? 2 : 1,
  );

  // Step 1 — Tailscale
  const [tsBusy, setTsBusy] = useState(false);
  const [tsGrantingOperator, setTsGrantingOperator] = useState(false);
  const [tsNeedsOperator, setTsNeedsOperator] = useState(false);
  const [tsAuthUrl, setTsAuthUrl] = useState<string | null>(null);
  const [tsError, setTsError] = useState<string | null>(null);
  const [tsMessage, setTsMessage] = useState<string | null>(null);
  const autoBoundRef = useRef(false);

  // Step 2 — KDE Portal authorization
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [portalMessage, setPortalMessage] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const applySetupState = useCallback(
    (next: SetupStateResponse) => {
      setSetupState(next);
      onStateChange(next);
    },
    [onStateChange],
  );

  const refreshSetupState = useCallback(async (): Promise<SetupStateResponse | null> => {
    try {
      const next = await fetchSetupState();
      applySetupState(next);
      return next;
    } catch {
      return null;
    }
  }, [applySetupState]);

  const runTailscaleSetup = useCallback(async () => {
    setTsBusy(true);
    setTsError(null);
    setTsMessage(null);
    try {
      const res = await setupTailscale();
      setTsNeedsOperator(res.needs_operator);
      setTsAuthUrl(res.auth_url);
      setTsMessage(res.message);
      const next = await refreshSetupState();
      if (next && next.tailscale_connected && next.tailscale_https_ready) {
        setTsAuthUrl(null);
        setTsNeedsOperator(false);
        setStep(2);
      }
    } catch (err) {
      setTsError(
        err instanceof ApiError ? err.message : 'Unable to configure Tailscale right now.',
      );
      await refreshSetupState();
    } finally {
      setTsBusy(false);
    }
  }, [refreshSetupState]);

  const handleGrantOperator = useCallback(async () => {
    setTsGrantingOperator(true);
    setTsError(null);
    setTsMessage('Approve the system password prompt on your desktop to continue…');
    try {
      await grantTailscaleOperator();
      setTsNeedsOperator(false);
      setTsGrantingOperator(false);
      await runTailscaleSetup();
    } catch (err) {
      setTsGrantingOperator(false);
      setTsError(
        err instanceof ApiError
          ? err.message
          : 'Unable to grant Tailscale permission via desktop prompt.',
      );
      setTsMessage(null);
    }
  }, [runTailscaleSetup]);

  useEffect(() => {
    if (step !== 1 || !tsAuthUrl || tsBusy || setupState.tailscale_connected) return;
    const timer = window.setInterval(() => {
      void (async () => {
        const next = await refreshSetupState();
        if (!next) return;
        if (next.tailscale_connected && !next.tailscale_https_ready && !autoBoundRef.current) {
          autoBoundRef.current = true;
          await runTailscaleSetup();
        } else if (next.tailscale_connected && next.tailscale_https_ready) {
          setTsAuthUrl(null);
          setStep(2);
        }
      })();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [step, tsAuthUrl, tsBusy, setupState.tailscale_connected, refreshSetupState, runTailscaleSetup]);

  const handleAuthorizePortal = async () => {
    setPortalBusy(true);
    setPortalError(null);
    setPortalMessage('Click Allow on the KDE screen sharing popup on your desktop…');
    try {
      const res = await authorizePortal();
      setPortalMessage(res.message);
      await refreshSetupState();
    } catch (err) {
      setPortalError(
        err instanceof ApiError ? err.message : 'Unable to authorize KDE screen sharing.',
      );
      setPortalMessage(null);
    } finally {
      setPortalBusy(false);
    }
  };

  const bookmarkUrl = setupState.tailscale_dns ? `https://${setupState.tailscale_dns}` : null;

  const handleCopyBookmark = async () => {
    if (!bookmarkUrl) return;
    try {
      await navigator.clipboard.writeText(bookmarkUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard denials in non-HTTPS contexts.
    }
  };

  const tailscaleDone = setupState.tailscale_connected && setupState.tailscale_https_ready;

  return (
    <div className="safe-pt safe-pb min-h-dvh bg-zinc-950 text-zinc-100">
      <div className="safe-px mx-auto flex min-h-dvh max-w-xl flex-col justify-center py-8 sm:px-6">
        <header className="mb-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-emerald-400">
              <Monitor className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-zinc-100">
                Remote Desktop Setup
              </h1>
              <p className="text-xs text-zinc-500">Two quick steps — no Sunshine or Podman</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSkip}
            className="text-xs font-medium text-zinc-400 transition hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-500"
          >
            Skip for now
          </button>
        </header>

        <main className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-6 shadow-2xl sm:p-7">
          <ol className="mb-7 grid grid-cols-2 gap-2" aria-label="Setup steps">
            {STEPS.map((item) => {
              const isCurrent = step === item.id;
              const isCompleted =
                (item.id === 1 && tailscaleDone) || (item.id === 2 && setupState.portal_ready);

              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => setStep(item.id)}
                    className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                      isCurrent
                        ? 'border-emerald-500/50 bg-emerald-500/10'
                        : isCompleted
                          ? 'border-zinc-700/80 bg-zinc-950/60 hover:border-zinc-600'
                          : 'border-zinc-800 bg-zinc-950/40 hover:border-zinc-700'
                    }`}
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                        isCompleted
                          ? 'bg-emerald-500 text-zinc-950'
                          : isCurrent
                            ? 'border border-emerald-400/60 bg-emerald-500/20 text-emerald-300'
                            : 'border border-zinc-700 bg-zinc-900 text-zinc-400'
                      }`}
                    >
                      {isCompleted ? <Check className="h-3.5 w-3.5" /> : item.id}
                    </span>
                    <span className="min-w-0">
                      <span
                        className={`block truncate text-xs font-semibold ${
                          isCurrent || isCompleted ? 'text-zinc-100' : 'text-zinc-400'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="hidden truncate text-[11px] text-zinc-500 sm:block">
                        {item.subtitle}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          {step === 1 && (
            <section className="space-y-5">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-emerald-400">
                  <Network className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                    Connect Tailscale HTTPS
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                    Bind a private HTTPS address for this Bazzite PC so WebRTC, mouse input, and
                    clipboard work cleanly from any device on your tailnet.
                  </p>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Tailscale connection</span>
                  <span
                    className={`inline-flex items-center gap-1.5 font-medium ${
                      setupState.tailscale_connected ? 'text-emerald-300' : 'text-zinc-400'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        setupState.tailscale_connected ? 'bg-emerald-400' : 'bg-zinc-600'
                      }`}
                    />
                    {setupState.tailscale_connected ? 'Connected' : 'Not connected'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">HTTPS route (port 8787)</span>
                  <span
                    className={`inline-flex items-center gap-1.5 font-medium ${
                      setupState.tailscale_https_ready ? 'text-emerald-300' : 'text-zinc-400'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        setupState.tailscale_https_ready ? 'bg-emerald-400' : 'bg-zinc-600'
                      }`}
                    />
                    {setupState.tailscale_https_ready ? 'Ready' : 'Not configured'}
                  </span>
                </div>
                {setupState.tailscale_dns && (
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-zinc-400">MagicDNS host</span>
                    <span className="font-mono text-zinc-200">{setupState.tailscale_dns}</span>
                  </div>
                )}
              </div>

              {tsError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <p>{tsError}</p>
                </div>
              )}

              {tsMessage && !tsError && (
                <div
                  role="status"
                  className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs ${
                    tsNeedsOperator
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                      : 'border-zinc-700 bg-zinc-800/60 text-zinc-200'
                  }`}
                >
                  {tsNeedsOperator ? (
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  )}
                  <p>{tsMessage}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                {tsNeedsOperator && (
                  <button
                    type="button"
                    onClick={() => void handleGrantOperator()}
                    disabled={tsGrantingOperator || tsBusy}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                  >
                    {tsGrantingOperator ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Waiting for password prompt…
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-4 w-4" />
                        Grant Tailscale Permission
                      </>
                    )}
                  </button>
                )}

                {tsAuthUrl && !tsNeedsOperator && (
                  <a
                    href={tsAuthUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
                  >
                    {setupState.tailscale_connected
                      ? 'Enable Tailscale Serve'
                      : 'Open Tailscale Login'}
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => void runTailscaleSetup()}
                  disabled={tsBusy || tsGrantingOperator}
                  className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition disabled:opacity-60 ${
                    tsAuthUrl || tsNeedsOperator
                      ? 'border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                      : 'flex-1 bg-emerald-500 text-zinc-950 hover:bg-emerald-400'
                  }`}
                >
                  {tsBusy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Connecting…
                    </>
                  ) : tsNeedsOperator ? (
                    'Retry'
                  ) : setupState.tailscale_connected ? (
                    'Bind HTTPS Route'
                  ) : (
                    'Connect Tailscale'
                  )}
                </button>

                {tailscaleDone && (
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2.5 text-sm font-medium text-zinc-100 hover:bg-zinc-700"
                  >
                    Next
                    <ArrowRight className="h-4 w-4" />
                  </button>
                )}
              </div>
            </section>
          )}

          {step === 2 && (
            <section className="space-y-5">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-emerald-400">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                    Approve KDE Screen Sharing
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                    Click below once to open KDE&apos;s built-in ScreenCast &amp; Remote Input
                    dialog. Check <em className="text-zinc-200">Allow restoring on future sessions</em>{' '}
                    so you won&apos;t be asked again.
                  </p>
                </div>
              </div>

              {portalError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <p>{portalError}</p>
                </div>
              )}

              {(portalMessage || setupState.portal_ready) && !portalError && (
                <div
                  role="status"
                  className="flex items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  <p>{portalMessage ?? 'KDE Wayland screen sharing is authorized and ready.'}</p>
                </div>
              )}

              {bookmarkUrl && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                    Bookmark this URL on your devices
                  </p>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <a
                      href={bookmarkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate font-mono text-sm text-emerald-300 hover:underline"
                    >
                      {bookmarkUrl}
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopyBookmark()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
                    >
                      {copiedUrl ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleAuthorizePortal()}
                  disabled={portalBusy}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {portalBusy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Waiting for KDE popup…
                    </>
                  ) : setupState.portal_ready ? (
                    'Re-authorize Screen Sharing'
                  ) : (
                    'Approve Screen Sharing'
                  )}
                </button>

                <button
                  type="button"
                  onClick={onComplete}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-zinc-200"
                >
                  Open Dashboard
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
