import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Laptop,
  Loader2,
  Monitor,
  Network,
  RefreshCw,
  ShieldCheck,
  Smartphone,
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

const DEVICE_LINKS = [
  {
    label: 'iPhone / iPad',
    href: 'https://apps.apple.com/app/tailscale/id1470499037',
    icon: Smartphone,
  },
  {
    label: 'Android',
    href: 'https://play.google.com/store/apps/details?id=com.tailscale.ipn',
    icon: Smartphone,
  },
  {
    label: 'Windows / Mac / Linux',
    href: 'https://tailscale.com/download',
    icon: Laptop,
  },
];

function StatusRow({
  label,
  ok,
  okText,
  offText,
}: {
  label: string;
  ok: boolean;
  okText: string;
  offText: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-zinc-400">{label}</span>
      <span
        className={`inline-flex items-center gap-1.5 font-medium ${
          ok ? 'text-emerald-300' : 'text-zinc-400'
        }`}
      >
        <span className={`h-2 w-2 rounded-full ${ok ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
        {ok ? okText : offText}
      </span>
    </div>
  );
}

function DeviceSetupCard() {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
      <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
        <Smartphone className="h-4 w-4 text-emerald-400" />
        <span>Set Up Your Phone, Tablet, or Other Device</span>
      </div>
      <ol className="mt-3 space-y-2.5 text-xs leading-relaxed text-zinc-400">
        <li className="flex gap-2.5">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[10px] font-semibold text-zinc-300">
            1
          </span>
          <div className="min-w-0 flex-1">
            <span className="text-zinc-200">Install Tailscale on your device:</span>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {DEVICE_LINKS.map((item) => {
                const Icon = item.icon;
                return (
                  <a
                    key={item.label}
                    href={item.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
                  >
                    <Icon className="h-3 w-3" />
                    <span>{item.label}</span>
                    <ExternalLink className="h-2.5 w-2.5 opacity-70" />
                  </a>
                );
              })}
            </div>
          </div>
        </li>
        <li className="flex gap-2.5">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[10px] font-semibold text-zinc-300">
            2
          </span>
          <span>
            <span className="text-zinc-200">Sign in with the same Tailscale account</span> you used
            on this PC and switch Tailscale <strong className="text-zinc-200">On</strong>.
          </span>
        </li>
        <li className="flex gap-2.5">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[10px] font-semibold text-zinc-300">
            3
          </span>
          <span>
            <span className="text-zinc-200">Open your private URL</span> (or scan the QR code on the
            Host tab) in Safari or Chrome — on iPhone, tap{' '}
            <strong className="text-zinc-200">Share → Add to Home Screen</strong> for the
            full-screen app.
          </span>
        </li>
      </ol>
    </div>
  );
}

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
  const [tsChecking, setTsChecking] = useState(false);
  const [tsGrantingOperator, setTsGrantingOperator] = useState(false);
  const [tsNeedsOperator, setTsNeedsOperator] = useState(
    !initialState.tailscale_daemon_active && initialState.tailscale_installed,
  );
  const [tsAuthUrl, setTsAuthUrl] = useState<string | null>(null);
  const [tsError, setTsError] = useState<string | null>(null);
  const [tsMessage, setTsMessage] = useState<string | null>(null);
  const autoCheckedRef = useRef(false);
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

  const runTailscaleSetup = useCallback(
    async (openAuthInNewTab = false) => {
      setTsBusy(true);
      setTsError(null);
      setTsMessage(null);
      try {
        const res = await setupTailscale();
        setTsNeedsOperator(res.needs_operator);
        setTsAuthUrl(res.auth_url);
        setTsMessage(res.message);
        if (openAuthInNewTab && res.auth_url) {
          window.open(res.auth_url, '_blank', 'noopener,noreferrer');
        }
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
    },
    [refreshSetupState],
  );

  const handleGrantOperator = useCallback(async () => {
    setTsGrantingOperator(true);
    setTsError(null);
    setTsMessage('Approve the system password prompt on your desktop to start Tailscale…');
    try {
      await grantTailscaleOperator();
      setTsNeedsOperator(false);
      setTsGrantingOperator(false);
      await runTailscaleSetup(true);
    } catch (err) {
      setTsGrantingOperator(false);
      setTsError(
        err instanceof ApiError
          ? err.message
          : 'Unable to start Tailscale or grant permission via desktop prompt.',
      );
      setTsMessage(null);
    }
  }, [runTailscaleSetup]);

  const handleCheckAgain = async () => {
    setTsChecking(true);
    setTsError(null);
    const next = await refreshSetupState();
    setTsChecking(false);
    if (next?.tailscale_installed && (!next.tailscale_connected || !next.tailscale_https_ready)) {
      await runTailscaleSetup(false);
    }
  };

  // Automatically check and load Tailscale once on first launch.
  useEffect(() => {
    if (autoCheckedRef.current) return;
    autoCheckedRef.current = true;
    if (
      step === 1 &&
      setupState.tailscale_installed &&
      (!setupState.tailscale_connected || !setupState.tailscale_https_ready)
    ) {
      void runTailscaleSetup(false);
    }
  }, [step, setupState.tailscale_installed, setupState.tailscale_connected, setupState.tailscale_https_ready, runTailscaleSetup]);

  // Poll until the user finishes signing in or creating a Tailscale account.
  useEffect(() => {
    if (step !== 1 || !tsAuthUrl || tsBusy || setupState.tailscale_connected) return;
    const timer = window.setInterval(() => {
      void (async () => {
        const next = await refreshSetupState();
        if (!next) return;
        if (next.tailscale_connected && !next.tailscale_https_ready && !autoBoundRef.current) {
          autoBoundRef.current = true;
          await runTailscaleSetup(false);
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
  const needsStartAction =
    setupState.tailscale_installed && (tsNeedsOperator || !setupState.tailscale_daemon_active);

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
              <p className="text-xs text-zinc-500">Two quick steps — private &amp; encrypted</p>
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
              const isDisabled = item.id === 2 && !tailscaleDone;

              return (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={() => {
                      if (!isDisabled) setStep(item.id);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                      isCurrent
                        ? 'border-emerald-500/50 bg-emerald-500/10'
                        : isCompleted
                          ? 'border-zinc-700/80 bg-zinc-950/60 hover:border-zinc-600'
                          : isDisabled
                            ? 'cursor-not-allowed border-zinc-800/70 bg-zinc-950/30 opacity-60'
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
                    Tailscale creates a free private encrypted link between this PC and your other
                    devices — no router port forwarding required.
                  </p>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 text-xs">
                <StatusRow
                  label="Tailscale app"
                  ok={setupState.tailscale_installed}
                  okText="Installed"
                  offText="Not installed"
                />
                <StatusRow
                  label="Background service"
                  ok={setupState.tailscale_daemon_active}
                  okText="Active"
                  offText="Not active"
                />
                <StatusRow
                  label="Account sign-in"
                  ok={setupState.tailscale_connected}
                  okText="Signed in"
                  offText="Sign in required"
                />
                <StatusRow
                  label="Private HTTPS route"
                  ok={setupState.tailscale_https_ready}
                  okText="Ready"
                  offText="Pending"
                />
                {setupState.tailscale_dns && (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-zinc-400">MagicDNS host</span>
                    <span className="truncate font-mono text-zinc-200">
                      {setupState.tailscale_dns}
                    </span>
                  </div>
                )}
              </div>

              {!setupState.tailscale_installed && (
                <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-100">
                  <p className="font-semibold text-amber-200">
                    Tailscale is not installed on this PC yet
                  </p>
                  <p className="leading-relaxed text-amber-100/90">
                    On Bazzite Linux, run this command once in a terminal to enable Tailscale:
                  </p>
                  <code className="block rounded-lg border border-amber-500/30 bg-zinc-950/80 px-3 py-2 font-mono text-[12px] text-emerald-300">
                    ujust setup-tailscale
                  </code>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href="https://tailscale.com/download/linux"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-zinc-950/60 px-3 py-1.5 font-medium text-amber-100 transition hover:bg-zinc-900"
                    >
                      Other Linux Distros
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCheckAgain()}
                      disabled={tsChecking || tsBusy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                    >
                      {tsChecking ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Check Again
                    </button>
                  </div>
                </div>
              )}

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

              {tsAuthUrl && !tsNeedsOperator && !setupState.tailscale_connected && (
                <p className="flex items-center gap-2 text-xs text-zinc-400">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                  <span>
                    Waiting for you to sign in or create an account — this page will continue
                    automatically.
                  </span>
                </p>
              )}

              {setupState.tailscale_installed && (
                <div className="flex flex-wrap items-center gap-2.5">
                  {needsStartAction && (
                    <button
                      type="button"
                      onClick={() => void handleGrantOperator()}
                      disabled={tsGrantingOperator || tsBusy}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                    >
                      {tsGrantingOperator ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Starting Tailscale…
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="h-4 w-4" />
                          Start Tailscale &amp; Sign In
                        </>
                      )}
                    </button>
                  )}

                  {tsAuthUrl && !needsStartAction && (
                    <a
                      href={tsAuthUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
                    >
                      {setupState.tailscale_connected
                        ? 'Enable Tailscale Serve'
                        : 'Sign In or Create Free Tailscale Account'}
                      <ExternalLink className="h-4 w-4 shrink-0" />
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => void runTailscaleSetup(true)}
                    disabled={tsBusy || tsGrantingOperator}
                    className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition disabled:opacity-60 ${
                      tsAuthUrl || needsStartAction
                        ? 'border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                        : 'flex-1 bg-emerald-500 text-zinc-950 hover:bg-emerald-400'
                    }`}
                  >
                    {tsBusy ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Checking…
                      </>
                    ) : needsStartAction ? (
                      'Retry'
                    ) : setupState.tailscale_connected ? (
                      'Bind HTTPS Route'
                    ) : (
                      'Sign In to Tailscale'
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
              )}

              <DeviceSetupCard />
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

              <DeviceSetupCard />
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
