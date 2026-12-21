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
  Wifi,
} from 'lucide-react';
import {
  ApiError,
  authorizePortal,
  configureLan,
  fetchSetupState,
  grantTailscaleOperator,
  openLanFirewall,
  setupTailscale,
} from '../api';
import type { LanInfo, SetupStateResponse } from '../types';

type WizardStep = 1 | 2;
type ConnectionMode = 'tailscale' | 'lan';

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

function DeviceSetupCard({ mode }: { mode: ConnectionMode }) {
  if (mode === 'lan') {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
          <Wifi className="h-4 w-4 text-emerald-400" />
          <span>Connect Devices on Your Local Wi-Fi</span>
        </div>
        <ol className="mt-3 space-y-2.5 text-xs leading-relaxed text-zinc-400">
          <li className="flex gap-2.5">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[10px] font-semibold text-zinc-300">
              1
            </span>
            <span>
              Connect your phone, tablet, or laptop to the{' '}
              <strong className="text-zinc-200">same Wi-Fi / LAN</strong> as this PC. No Tailscale
              app or account required.
            </span>
          </li>
          <li className="flex gap-2.5">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[10px] font-semibold text-zinc-300">
              2
            </span>
            <span>
              Scan the <strong className="text-zinc-200">Local Wi-Fi QR code</strong> on the Host
              tab (or open the LAN URL and enter the 6-digit PIN).
            </span>
          </li>
          <li className="flex gap-2.5">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[10px] font-semibold text-zinc-300">
              3
            </span>
            <span>
              For full <strong className="text-zinc-200">HTTPS, clipboard sync &amp; PWA</strong>,
              download and trust the optional Local Certificate from the Host tab once.
            </span>
          </li>
        </ol>
      </div>
    );
  }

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
  const [connMode, setConnMode] = useState<ConnectionMode>(() =>
    initialState.lan_enabled && !initialState.tailscale_connected ? 'lan' : 'tailscale',
  );
  const [step, setStep] = useState<WizardStep>(() =>
    (initialState.tailscale_connected && initialState.tailscale_https_ready) ||
    initialState.lan_enabled
      ? 2
      : 1,
  );

  // Step 1 — Local Wi-Fi (LAN)
  const [lanBusy, setLanBusy] = useState(false);
  const [lanFwBusy, setLanFwBusy] = useState(false);
  const [lanInfo, setLanInfo] = useState<LanInfo | null>(null);
  const [lanError, setLanError] = useState<string | null>(null);

  // Step 1 — Tailscale
  const [tsBusy, setTsBusy] = useState(false);
  const [tsChecking, setTsChecking] = useState(false);
  const [tsGrantingOperator, setTsGrantingOperator] = useState(false);
  const [tsNeedsOperator, setTsNeedsOperator] = useState(
    !initialState.tailscale_daemon_active && initialState.tailscale_installed,
  );
  const [tsAuthUrl, setTsAuthUrl] = useState<string | null>(null);
  const [tsHelpUrl, setTsHelpUrl] = useState<string | null>(null);
  const [tsHelpLabel, setTsHelpLabel] = useState<string | null>(null);
  const [tsManualCmd, setTsManualCmd] = useState<string | null>(null);
  const [tsIssueCode, setTsIssueCode] = useState<string | null>(null);
  const [tsCopiedCmd, setTsCopiedCmd] = useState(false);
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
        setTsHelpUrl(res.help_url ?? null);
        setTsHelpLabel(res.help_label ?? null);
        setTsManualCmd(res.manual_command ?? null);
        setTsIssueCode(res.issue_code ?? null);
        setTsMessage(res.message);
        if (openAuthInNewTab && res.auth_url) {
          window.open(res.auth_url, '_blank', 'noopener,noreferrer');
        }
        const next = await refreshSetupState();
        if (next && next.tailscale_connected && next.tailscale_https_ready) {
          setTsAuthUrl(null);
          setTsHelpUrl(null);
          setTsHelpLabel(null);
          setTsManualCmd(null);
          setTsIssueCode(null);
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

  // Automatically check and load Tailscale once on first launch (only in Tailscale mode).
  useEffect(() => {
    if (autoCheckedRef.current) return;
    autoCheckedRef.current = true;
    if (
      connMode === 'tailscale' &&
      step === 1 &&
      setupState.tailscale_installed &&
      (!setupState.tailscale_connected || !setupState.tailscale_https_ready)
    ) {
      void runTailscaleSetup(false);
    }
  }, [connMode, step, setupState.tailscale_installed, setupState.tailscale_connected, setupState.tailscale_https_ready, runTailscaleSetup]);

  const handleEnableLan = async () => {
    setLanBusy(true);
    setLanError(null);
    try {
      const res = await configureLan({
        enabled: true,
        https_enabled: true,
        prefer_lan_onboarding: true,
      });
      setLanInfo(res);
      await refreshSetupState();
      if (res.error) {
        setLanError(res.error);
      } else {
        setStep(2);
      }
    } catch (err) {
      setLanError(err instanceof ApiError ? err.message : 'Unable to enable Local Wi-Fi mode.');
    } finally {
      setLanBusy(false);
    }
  };

  const handleOpenLanFirewall = async () => {
    setLanFwBusy(true);
    setLanError(null);
    try {
      const res = await openLanFirewall();
      setLanInfo(res);
    } catch (err) {
      setLanError(
        err instanceof ApiError ? err.message : 'Unable to open firewall ports.',
      );
    } finally {
      setLanFwBusy(false);
    }
  };

  // Poll until the user finishes signing in or enabling HTTPS/Serve, and re-check when returning to this tab.
  useEffect(() => {
    const waitingForLogin = Boolean(tsAuthUrl && !setupState.tailscale_connected);
    const waitingForHttps = Boolean(
      setupState.tailscale_connected && !setupState.tailscale_https_ready && tsHelpUrl && !tsNeedsOperator,
    );
    if (step !== 1 || tsBusy || (!waitingForLogin && !waitingForHttps)) return;

    const checkOnce = async () => {
      const next = await refreshSetupState();
      if (!next) return;
      if (next.tailscale_connected && !next.tailscale_https_ready && !autoBoundRef.current) {
        autoBoundRef.current = true;
        await runTailscaleSetup(false);
      } else if (next.tailscale_connected && next.tailscale_https_ready) {
        setTsAuthUrl(null);
        setTsHelpUrl(null);
        setTsManualCmd(null);
        setStep(2);
      }
    };

    const timer = window.setInterval(() => {
      void checkOnce();
    }, waitingForLogin ? 2000 : 3000);
    const onFocus = () => {
      autoBoundRef.current = false;
      void checkOnce();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [
    step,
    tsAuthUrl,
    tsHelpUrl,
    tsNeedsOperator,
    tsBusy,
    setupState.tailscale_connected,
    setupState.tailscale_https_ready,
    refreshSetupState,
    runTailscaleSetup,
  ]);

  const handleCopyManualCmd = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setTsCopiedCmd(true);
      window.setTimeout(() => setTsCopiedCmd(false), 2000);
    } catch {
      // Ignore clipboard denials.
    }
  };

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

  const bookmarkUrl =
    connMode === 'lan'
      ? (lanInfo?.https_url ?? lanInfo?.http_url ?? setupState.lan_url)
      : setupState.tailscale_dns
        ? `https://${setupState.tailscale_dns}`
        : setupState.lan_url;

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
  const networkDone = tailscaleDone || setupState.lan_enabled;
  const dynamicSteps: Array<{ id: WizardStep; title: string; subtitle: string }> = [
    {
      id: 1,
      title: connMode === 'lan' ? 'Local Wi-Fi' : 'Tailscale',
      subtitle: connMode === 'lan' ? 'LAN HTTPS + PIN' : 'Private HTTPS',
    },
    STEPS[1],
  ];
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
            {dynamicSteps.map((item) => {
              const isCurrent = step === item.id;
              const isCompleted =
                (item.id === 1 && networkDone) || (item.id === 2 && setupState.portal_ready);
              const isDisabled = item.id === 2 && !networkDone;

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
              {/* Mode Switcher: Tailscale vs Local Wi-Fi Only */}
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/70 p-1">
                <button
                  type="button"
                  onClick={() => setConnMode('tailscale')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                    connMode === 'tailscale'
                      ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Network className="h-3.5 w-3.5" />
                  <span>Tailscale (Anywhere)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConnMode('lan')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
                    connMode === 'lan'
                      ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Wifi className="h-3.5 w-3.5" />
                  <span>Local Wi-Fi Only</span>
                </button>
              </div>

              {connMode === 'lan' ? (
                <>
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-emerald-400">
                      <Wifi className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                        Enable Local Wi-Fi (No Tailscale)
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                        Stream directly over your home Wi-Fi or LAN with a 6-digit access PIN, QR
                        sign-in, and built-in Local HTTPS — no external account required.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 text-xs">
                    <StatusRow
                      label="Local network listeners"
                      ok={Boolean(lanInfo?.enabled || setupState.lan_enabled)}
                      okText="Active"
                      offText="Disabled"
                    />
                    <StatusRow
                      label="Local HTTPS (TLS)"
                      ok={Boolean(lanInfo?.https_active || setupState.lan_https_ready)}
                      okText="Ready (port 8788)"
                      offText="Starts automatically"
                    />
                    {(lanInfo?.https_url || setupState.lan_url) && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-zinc-400">Local URL</span>
                        <span className="truncate font-mono text-emerald-300">
                          {lanInfo?.https_url ?? lanInfo?.http_url ?? setupState.lan_url}
                        </span>
                      </div>
                    )}
                    {lanInfo?.pin && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-zinc-400">Access PIN</span>
                        <span className="font-mono text-sm font-semibold tracking-widest text-zinc-100">
                          {lanInfo.pin}
                        </span>
                      </div>
                    )}
                  </div>

                  {lanError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-200"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                      <p>{lanError}</p>
                    </div>
                  )}

                  {lanInfo?.firewall_needs_action && (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-100">
                      <span>Open firewall ports 8788 &amp; 8789 for local devices.</span>
                      <button
                        type="button"
                        onClick={() => void handleOpenLanFirewall()}
                        disabled={lanFwBusy}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-60"
                      >
                        {lanFwBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        Allow on Firewall
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleEnableLan()}
                      disabled={lanBusy}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                    >
                      {lanBusy ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Generating HTTPS cert…
                        </>
                      ) : (
                        <>
                          <Wifi className="h-4 w-4" />
                          {setupState.lan_enabled
                            ? 'Local Wi-Fi Enabled — Continue'
                            : 'Enable Local Wi-Fi (HTTPS + HTTP)'}
                        </>
                      )}
                    </button>

                    {setupState.lan_enabled && (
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

                  <DeviceSetupCard mode="lan" />
                </>
              ) : (
                <>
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
                  className={`space-y-2.5 rounded-xl border p-3.5 text-xs ${
                    tsNeedsOperator || tsIssueCode
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-100'
                      : 'border-zinc-700 bg-zinc-800/60 text-zinc-200'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    {tsNeedsOperator || tsIssueCode ? (
                      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    )}
                    <p className="leading-relaxed">{tsMessage}</p>
                  </div>

                  {tsManualCmd && (
                    <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/85 px-2.5 py-2">
                      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[11px] text-emerald-300">
                        {tsManualCmd}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyManualCmd(tsManualCmd)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[10px] font-medium text-zinc-200 hover:bg-zinc-800"
                      >
                        {tsCopiedCmd ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {(tsHelpUrl || tsNeedsOperator || tsIssueCode) && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {tsHelpUrl && tsHelpUrl !== tsAuthUrl && (
                        <a
                          href={tsHelpUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-zinc-950/60 px-2.5 py-1.5 text-[11px] font-medium text-amber-100 transition hover:bg-zinc-900"
                        >
                          <span>{tsHelpLabel ?? 'Open Tailscale Settings'}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => setConnMode('lan')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-950/60 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
                      >
                        <Wifi className="h-3 w-3" />
                        <span>Use Local Wi-Fi Instead</span>
                      </button>
                    </div>
                  )}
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
                          {setupState.tailscale_connected
                            ? 'Grant Tailscale Permission'
                            : 'Start Tailscale & Sign In'}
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

              <DeviceSetupCard mode="tailscale" />
                </>
              )}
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

              <DeviceSetupCard mode={connMode} />
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
