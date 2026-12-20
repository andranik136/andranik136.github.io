import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Copy,
  Cpu,
  Download,
  Eye,
  Gamepad2,
  Info,
  Laptop,
  Loader2,
  Lock,
  Monitor,
  Moon,
  Radio,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Server,
  ShieldCheck,
  Smartphone,
  Square,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  ApiError,
  authorizePortal,
  configureLan,
  fetchPublicShare,
  fetchSetupState,
  fetchStatus,
  openLanFirewall,
  restartHostService,
  rotateLanPin,
  setHostAudioMute,
  startScreenShare,
  stopScreenShare,
  switchSession,
  triggerPowerAction,
} from './api';
import { InfoView } from './components/InfoView';
import { LanAuthGate } from './components/LanAuthGate';
import { OnboardingWizard } from './components/OnboardingWizard';
import { StreamViewer } from './components/StreamViewer';
import type {
  LanInfo,
  PowerAction,
  PublicShareResponse,
  SessionMode,
  SetupStateResponse,
  StatusResponse,
  StreamProfile,
  StreamProfileId,
} from './types';

type ViewTab = 'remote' | 'host';
type ShareChannel = 'tailscale' | 'lan';
type LanScheme = 'https' | 'http';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const STREAM_TIER_STORAGE_KEY = 'remoteDesktop:streamTier';
const TIER_ORDER: StreamProfileId[] = ['performance', 'standard', 'quality'];

const FALLBACK_PROFILES: StreamProfile[] = [
  {
    id: 'performance',
    label: 'Performance',
    fps: 30,
    bitrate_kbps: 10000,
    bitrate_mbps: 10,
    is_default: false,
    description: 'Low bandwidth and battery draw for cellular or everyday work.',
  },
  {
    id: 'standard',
    label: 'Standard',
    fps: 60,
    bitrate_kbps: 25000,
    bitrate_mbps: 25,
    is_default: true,
    description: 'Smooth 60 FPS balance of sharpness and responsiveness.',
  },
  {
    id: 'quality',
    label: 'Quality',
    fps: 60,
    bitrate_kbps: 50000,
    bitrate_mbps: 50,
    is_default: false,
    description: 'Up to 60+ FPS (matches display refresh rate) at maximum bitrate.',
  },
];

function loadSavedTier(): StreamProfileId {
  try {
    const raw = window.localStorage.getItem(STREAM_TIER_STORAGE_KEY);
    if (raw === 'performance' || raw === 'standard' || raw === 'quality') {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return 'standard';
}

function formatTierFps(profile: StreamProfile): string {
  if (profile.id === 'quality') {
    return profile.fps > 60 ? `${profile.fps} FPS` : '60+ FPS';
  }
  return `${profile.fps} FPS`;
}

function formatTierBitrate(profile: StreamProfile): string {
  return profile.id === 'quality' ? 'Max Mbps' : `${profile.bitrate_mbps} Mbps`;
}

const STATUS_POLL_INTERVAL_MS = 15_000;

function getInitialTab(): ViewTab {
  if (typeof window === 'undefined') return 'remote';
  const host = window.location.hostname;
  return host === '127.0.0.1' || host === 'localhost' ? 'host' : 'remote';
}

function getWatchTokenFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const val = new URLSearchParams(window.location.search).get('watch')?.trim();
  return val || null;
}

function getLanAuthTokenFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const val = new URLSearchParams(window.location.search).get('lan_auth')?.trim();
  return val || null;
}

function formatSessionLabel(session: SessionMode): string {
  if (session === 'gamemode') return 'Game Mode';
  if (session === 'desktop') return 'KDE Desktop';
  return 'Unknown';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ViewTab>(getInitialTab);
  const [infoOpen, setInfoOpen] = useState(false);
  const [installPromptEvent, setInstallPromptEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState(false);
  const [statusData, setStatusData] = useState<StatusResponse | null>(null);
  const [setupState, setSetupState] = useState<SetupStateResponse | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [streaming, setStreaming] = useState(false);
  const [watchingToken, setWatchingToken] = useState<string | null>(null);
  const [urlWatchToken] = useState<string | null>(getWatchTokenFromUrl);
  const [urlLanAuthToken, setUrlLanAuthToken] = useState<string | null>(getLanAuthTokenFromUrl);
  const [lanAuthRequired, setLanAuthRequired] = useState(false);
  const [publicShareInfo, setPublicShareInfo] = useState<PublicShareResponse | null>(null);
  const [shareChannel, setShareChannel] = useState<ShareChannel | null>(null);
  const [watchChannel, setWatchChannel] = useState<ShareChannel | null>(null);
  const [lanScheme, setLanScheme] = useState<LanScheme>('https');
  const [copiedPin, setCopiedPin] = useState(false);
  const [selectedProfileId, setSelectedProfileId] = useState<StreamProfileId>(loadSavedTier);

  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedHost, setCopiedHost] = useState(false);
  const [copiedWatchUrl, setCopiedWatchUrl] = useState(false);
  const [shareMuteHost, setShareMuteHost] = useState(false);
  const [pendingPowerAction, setPendingPowerAction] = useState<PowerAction | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  const remoteTabRef = useRef<HTMLButtonElement | null>(null);
  const hostTabRef = useRef<HTMLButtonElement | null>(null);
  const powerDialogRef = useRef<HTMLDialogElement | null>(null);

  const remoteTabId = useId();
  const hostTabId = useId();
  const powerTitleId = useId();

  const loadStatus = useCallback(async (isInitial = false) => {
    if (isInitial) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }

    try {
      const [data, setup] = await Promise.all([
        fetchStatus(),
        isInitial ? fetchSetupState().catch(() => null) : Promise.resolve(null),
      ]);
      setStatusData(data);
      setLanAuthRequired(false);
      if (setup) {
        setSetupState(setup);
      }
      setFetchError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        if (urlWatchToken) {
          setLanAuthRequired(false);
          try {
            const pub = await fetchPublicShare(urlWatchToken);
            setPublicShareInfo(pub);
            setFetchError(null);
          } catch {
            setPublicShareInfo(null);
          }
        } else {
          setLanAuthRequired(true);
          setFetchError(null);
        }
      } else {
        setFetchError(
          err instanceof ApiError ? err.message : 'Unable to reach host service.',
        );
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [urlWatchToken]);

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window.navigator as { standalone?: boolean }).standalone);
    setIsStandalonePwa(standalone);

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstallPromptEvent(null);
      setIsStandalonePwa(true);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const handleInstallPwa = async () => {
    if (!installPromptEvent) return;
    await installPromptEvent.prompt();
    const { outcome } = await installPromptEvent.userChoice;
    if (outcome === 'accepted') {
      setInstallPromptEvent(null);
      setIsStandalonePwa(true);
    }
  };

  useEffect(() => {
    if (streaming) return;
    const timer = window.setInterval(() => {
      void loadStatus(false);
    }, STATUS_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [streaming, loadStatus]);

  useEffect(() => {
    const dialog = powerDialogRef.current;
    if (!dialog) return;

    if (pendingPowerAction && !dialog.open) {
      dialog.showModal();
    } else if (!pendingPowerAction && dialog.open) {
      dialog.close();
    }
  }, [pendingPowerAction]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STREAM_TIER_STORAGE_KEY, selectedProfileId);
    } catch {
      // Ignore storage quota or privacy errors.
    }
  }, [selectedProfileId]);

  const profiles = useMemo(() => {
    const source = statusData?.profiles?.length ? statusData.profiles : FALLBACK_PROFILES;
    return TIER_ORDER.map(
      (id) =>
        source.find((item) => item.id === id) ??
        FALLBACK_PROFILES.find((item) => item.id === id)!,
    );
  }, [statusData?.profiles]);

  const activeProfile = useMemo(
    () => profiles.find((item) => item.id === selectedProfileId) ?? profiles[1] ?? FALLBACK_PROFILES[1],
    [profiles, selectedProfileId],
  );

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next: ViewTab = activeTab === 'remote' ? 'host' : 'remote';
      setActiveTab(next);
      (next === 'remote' ? remoteTabRef : hostTabRef).current?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab('remote');
      remoteTabRef.current?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab('host');
      hostTabRef.current?.focus();
    }
  };

  const handleLaunchStream = (profileId: StreamProfileId) => {
    setSelectedProfileId(profileId);
    setBanner(null);
    setStreaming(true);
  };

  const handleCopyText = async (value: string, target: 'url' | 'host' | 'watch' | 'pin') => {
    try {
      await navigator.clipboard.writeText(value);
      if (target === 'url') {
        setCopiedUrl(true);
        window.setTimeout(() => setCopiedUrl(false), 2000);
      } else if (target === 'watch') {
        setCopiedWatchUrl(true);
        window.setTimeout(() => setCopiedWatchUrl(false), 2000);
      } else if (target === 'pin') {
        setCopiedPin(true);
        window.setTimeout(() => setCopiedPin(false), 2000);
      } else {
        setCopiedHost(true);
        window.setTimeout(() => setCopiedHost(false), 2000);
      }
    } catch {
      // Ignore clipboard denials on insecure HTTP contexts.
    }
  };

  const applyLanUpdate = (nextLan: LanInfo) => {
    setStatusData((prev) => (prev ? { ...prev, lan: nextLan } : prev));
  };

  const handleToggleLan = async (enabled: boolean) => {
    setActionBusy('lan-toggle');
    setBanner(null);
    try {
      const next = await configureLan({ enabled });
      applyLanUpdate(next);
      if (next.error) {
        setBanner({ text: next.error, tone: 'error' });
      } else {
        setBanner({
          text: enabled
            ? 'Local Wi-Fi access enabled (HTTPS port 8788, HTTP port 8789).'
            : 'Local Wi-Fi listeners stopped.',
          tone: 'info',
        });
      }
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to update Local Wi-Fi state.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleToggleLanHttps = async (httpsEnabled: boolean) => {
    setActionBusy('lan-https');
    setBanner(null);
    try {
      const next = await configureLan({ https_enabled: httpsEnabled });
      applyLanUpdate(next);
      if (next.error) {
        setBanner({ text: next.error, tone: 'error' });
      }
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to update Local HTTPS setting.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleRotateLanPin = async () => {
    setActionBusy('lan-pin');
    setBanner(null);
    try {
      const next = await rotateLanPin();
      applyLanUpdate(next);
      setBanner({
        text: 'Rotated 6-digit PIN and signed out existing LAN sessions.',
        tone: 'info',
      });
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to rotate PIN.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleOpenLanFirewall = async () => {
    setActionBusy('lan-fw');
    setBanner(null);
    try {
      const next = await openLanFirewall();
      applyLanUpdate(next);
      setBanner({
        text: 'Firewall updated for ports 8788 and 8789.',
        tone: 'info',
      });
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to open firewall ports.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleStartScreenShare = async () => {
    setActionBusy('share-start');
    setBanner(null);
    try {
      const info = await startScreenShare({ mute_host_audio: shareMuteHost });
      setStatusData((prev) => (prev ? { ...prev, screen_share: info } : prev));
      setBanner({
        text: 'View-only screen share is live. Share the watch link with anyone on your Tailscale or Local Wi-Fi.',
        tone: 'info',
      });
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to start screen share.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleStopScreenShare = async () => {
    setActionBusy('share-stop');
    setBanner(null);
    try {
      const info = await stopScreenShare();
      setStatusData((prev) => (prev ? { ...prev, screen_share: info } : prev));
      setBanner({ text: 'Screen share stopped and all viewers disconnected.', tone: 'info' });
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to stop screen share.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleToggleShareMute = async () => {
    const isActive = Boolean(statusData?.screen_share.active);
    const nextMuted = isActive ? !statusData?.screen_share.mute_host_audio : !shareMuteHost;
    setShareMuteHost(nextMuted);
    if (!isActive) return;

    setActionBusy('share-mute');
    try {
      const res = await setHostAudioMute({ muted: nextMuted });
      setStatusData((prev) =>
        prev
          ? {
              ...prev,
              audio: res,
              screen_share: { ...prev.screen_share, mute_host_audio: res.host_muted },
            }
          : prev,
      );
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to toggle host audio mute.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleAuthorizePortal = async () => {
    setActionBusy('portal');
    setBanner(null);
    try {
      const response = await authorizePortal();
      setBanner({ text: response.message, tone: 'info' });
      void loadStatus(false);
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to authorize screen sharing.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleSwitchSession = async () => {
    const target = statusData?.active_session === 'gamemode' ? 'plasma' : 'gamescope';
    setActionBusy('session');
    setBanner(null);
    try {
      const response = await switchSession(target);
      setBanner({ text: response.message, tone: 'info' });
      void loadStatus(false);
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to switch host session.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleRestartService = async () => {
    setActionBusy('restart-service');
    setBanner({ text: 'Restarting Remote Desktop service…', tone: 'info' });
    try {
      await restartHostService();
      await new Promise((resolve) => window.setTimeout(resolve, 2200));
      await loadStatus(false);
      setBanner({ text: 'Remote Desktop service restarted.', tone: 'info' });
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : 'Unable to restart host service.',
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleConfirmPowerAction = async () => {
    const action = pendingPowerAction;
    if (!action) return;

    setPendingPowerAction(null);
    setActionBusy(action);
    setBanner(null);
    try {
      const response = await triggerPowerAction(action);
      setBanner({ text: response.message, tone: 'info' });
    } catch (err) {
      setBanner({
        text: err instanceof ApiError ? err.message : `Failed to ${action} host.`,
        tone: 'error',
      });
    } finally {
      setActionBusy(null);
    }
  };

  if (streaming || watchingToken) {
    const isReadOnly = Boolean(watchingToken);
    return (
      <StreamViewer
        profile={activeProfile}
        profiles={profiles}
        encoder={statusData?.gpu.encoder ?? 'unknown'}
        activeSession={statusData?.active_session ?? 'unknown'}
        readOnly={isReadOnly}
        shareToken={watchingToken}
        initialHostMuted={isReadOnly ? statusData?.screen_share.mute_host_audio : true}
        onProfileChange={setSelectedProfileId}
        onSessionSwitched={(nextSession) => {
          setStatusData((prev) => (prev ? { ...prev, active_session: nextSession } : prev));
        }}
        onDisconnect={() => {
          setStreaming(false);
          setWatchingToken(null);
          void loadStatus(false);
        }}
      />
    );
  }

  // Dedicated Discord-style read-only viewer landing screen when opened with ?watch=<token>.
  if (urlWatchToken) {
    const shareHost = statusData?.hostname ?? publicShareInfo?.hostname ?? 'Host Computer';
    const shareCount = statusData?.screen_share.viewer_count ?? publicShareInfo?.viewer_count ?? 0;
    const isLive = Boolean(statusData?.screen_share.active ?? publicShareInfo?.active);
    const shareHostMuted =
      statusData?.screen_share.mute_host_audio ?? publicShareInfo?.mute_host_audio;
    return (
      <div className="app-bg safe-pt safe-pb flex min-h-dvh flex-col items-center justify-center text-zinc-100">
        <div className="safe-px w-full max-w-md py-8">
          <div className="rounded-3xl border border-zinc-800 bg-zinc-900/85 p-7 text-center shadow-2xl backdrop-blur-xl">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-500/35 bg-amber-500/15 text-amber-300">
              <Eye className="h-7 w-7" />
            </div>

            <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-950/70 px-3 py-1 text-xs text-zinc-300">
              <span
                className={`h-2 w-2 rounded-full ${
                  isLive ? 'bg-emerald-400' : 'bg-zinc-500'
                }`}
                aria-hidden="true"
              />
              <span className="font-medium text-zinc-100">
                {loading ? 'Checking…' : isLive ? 'Live' : 'Offline'}
              </span>
              <span className="text-zinc-600">·</span>
              <span>View Only</span>
              {isLive && shareCount > 0 && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span className="font-mono text-[11px]">{shareCount} watching</span>
                </>
              )}
            </div>

            <h1 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-50">
              {shareHost}
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-zinc-400">
              Shared with audio passthrough and zero mouse or keyboard control
              {shareHostMuted ? ' (host speakers muted)' : ''}.
            </p>

            <button
              type="button"
              onClick={() => setWatchingToken(urlWatchToken)}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3.5 text-sm font-semibold text-zinc-950 shadow-lg transition hover:bg-emerald-400"
            >
              <Eye className="h-4 w-4" />
              <span>Watch Stream</span>
            </button>

            <p className="mt-4 text-[11px] text-zinc-500">
              Pinch with 2 fingers to zoom · Audio button controls volume
            </p>
          </div>
        </div>
      </div>
    );
  }

  // LAN PIN / QR authentication gate (never shown on 127.0.0.1 or Tailscale Serve).
  if (lanAuthRequired || urlLanAuthToken) {
    return (
      <LanAuthGate
        initialToken={urlLanAuthToken}
        onAuthenticated={() => {
          setUrlLanAuthToken(null);
          setLanAuthRequired(false);
          void loadStatus(true);
        }}
      />
    );
  }

  if (setupState?.needs_onboarding && !onboardingDismissed) {
    return (
      <OnboardingWizard
        initialState={setupState}
        onStateChange={setSetupState}
        onComplete={() => {
          setOnboardingDismissed(true);
          void loadStatus(false);
        }}
        onSkip={() => setOnboardingDismissed(true)}
      />
    );
  }

  const hostOnline = Boolean(statusData?.online && !fetchError);
  const gpu = statusData?.gpu;
  const portal = statusData?.portal;
  const hostName = statusData?.hostname ?? 'Bazzite Host';
  const tsHostname = statusData?.tailscale.hostname ?? null;
  const webUrl = statusData?.tailscale.web_url ?? null;
  const lan = statusData?.lan;
  const preferredHttpsUrl =
    typeof window !== 'undefined' &&
    window.location.hostname !== '127.0.0.1' &&
    window.location.hostname !== 'localhost' &&
    !window.location.hostname.endsWith('.ts.net') &&
    lan?.https_url
      ? lan.https_url
      : (webUrl ?? lan?.https_url ?? null);
  const isInsecureHttp =
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    Boolean(preferredHttpsUrl);
  const effectiveShareChannel: ShareChannel =
    shareChannel ?? (!webUrl && lan?.enabled ? 'lan' : 'tailscale');
  const effectiveLanScheme: LanScheme =
    lanScheme === 'https' && lan?.https_enabled && lan?.https_url ? 'https' : 'http';
  const activeLanUrl =
    effectiveLanScheme === 'https'
      ? (lan?.https_url ?? lan?.http_url ?? null)
      : (lan?.http_url ?? lan?.https_url ?? null);
  const activeLanQrUrl =
    effectiveLanScheme === 'https'
      ? (lan?.https_qr_url ?? lan?.https_url ?? lan?.http_qr_url ?? lan?.http_url ?? null)
      : (lan?.http_qr_url ?? lan?.http_url ?? lan?.https_qr_url ?? lan?.https_url ?? null);

  const encoderBadge =
    gpu?.encoder === 'nvenc'
      ? 'NVENC'
      : gpu?.encoder === 'vaapi'
        ? 'VAAPI'
        : gpu?.encoder === 'x264'
          ? 'x264'
          : 'Auto';

  const portalReady = Boolean(portal?.has_restore_token || portal?.state === 'ready');
  const sessionLabel = formatSessionLabel(statusData?.active_session ?? 'unknown');
  const switchTargetLabel =
    statusData?.active_session === 'gamemode' ? 'KDE Desktop' : 'Game Mode';

  return (
    <div className="app-bg min-h-dvh text-zinc-100">
      {/* Sticky full-width top navigation bar (extends cleanly under iOS Dynamic Island) */}
      <header className="safe-pt sticky top-0 z-30 border-b border-zinc-800/80 bg-zinc-950/85 backdrop-blur-xl">
        <div className="safe-px mx-auto flex h-14 max-w-5xl items-center justify-between gap-2 sm:gap-3 sm:px-6">
          {/* Brand */}
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 shadow-inner">
              <Monitor className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="hidden items-center gap-2 sm:flex">
              <span className="truncate text-sm font-semibold tracking-tight text-zinc-100">
                Remote Desktop
              </span>
              <span
                title={loading ? 'Checking status' : hostOnline ? 'Host online' : 'Host offline'}
                className={`h-2 w-2 rounded-full ${
                  loading
                    ? 'animate-pulse bg-zinc-500'
                    : hostOnline
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]'
                      : 'bg-red-400'
                }`}
                aria-hidden="true"
              />
            </div>
          </div>

          {/* Centered top tab switcher: Remote / Host */}
          <div
            role="tablist"
            aria-label="View mode"
            onKeyDown={handleTabKeyDown}
            className="flex items-center gap-1 rounded-xl border border-zinc-800/90 bg-zinc-900/90 p-1"
          >
            <button
              ref={remoteTabRef}
              id={remoteTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'remote'}
              tabIndex={activeTab === 'remote' ? 0 : -1}
              onClick={() => {
                setInfoOpen(false);
                setActiveTab('remote');
              }}
              className={`relative inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                activeTab === 'remote' && !infoOpen
                  ? 'bg-zinc-800 text-zinc-100 shadow-sm after:absolute after:inset-x-2.5 after:bottom-0 after:border-b-2 after:border-emerald-400 sm:after:inset-x-3'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
              <span>Remote</span>
            </button>

            <button
              ref={hostTabRef}
              id={hostTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'host'}
              tabIndex={activeTab === 'host' ? 0 : -1}
              onClick={() => {
                setInfoOpen(false);
                setActiveTab('host');
              }}
              className={`relative inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                activeTab === 'host' && !infoOpen
                  ? 'bg-zinc-800 text-zinc-100 shadow-sm after:absolute after:inset-x-2.5 after:bottom-0 after:border-b-2 after:border-emerald-400 sm:after:inset-x-3'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Server className="h-3.5 w-3.5" />
              <span>Host</span>
            </button>
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-2">
            {isInsecureHttp && preferredHttpsUrl ? (
              <a
                href={preferredHttpsUrl}
                className="hidden items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 md:inline-flex"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Open HTTPS</span>
                <ArrowUpRight className="h-3 w-3" />
              </a>
            ) : !isInsecureHttp && typeof window !== 'undefined' && window.location.protocol === 'https:' ? (
              <span className="hidden items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 py-1 text-[11px] font-medium text-zinc-400 md:inline-flex">
                <Lock className="h-3 w-3 text-emerald-400" />
                HTTPS
              </span>
            ) : null}

            <button
              type="button"
              onClick={() => setInfoOpen((prev) => !prev)}
              aria-pressed={infoOpen}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
                infoOpen
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100'
              }`}
            >
              <Info className="h-3.5 w-3.5" />
              <span>Info</span>
            </button>

            <button
              type="button"
              onClick={() => void loadStatus(false)}
              disabled={refreshing}
              aria-label="Refresh host status"
              title="Refresh host status"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </header>

      {/* Main workspace */}
      <main className="safe-px mx-auto max-w-5xl py-6 pb-[calc(env(safe-area-inset-bottom,0px)+2rem)] sm:px-6 sm:py-12">
        {/* Global transient error / feedback banners */}
        {(fetchError || banner) && (
          <div className="mx-auto mb-6 max-w-4xl space-y-2.5">
            {fetchError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <p>{fetchError}</p>
              </div>
            )}
            {banner && (
              <div
                role={banner.tone === 'error' ? 'alert' : 'status'}
                className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
                  banner.tone === 'error'
                    ? 'border-red-500/30 bg-red-500/10 text-red-200'
                    : 'border-zinc-700/80 bg-zinc-900/90 text-zinc-200'
                }`}
              >
                <AlertCircle
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    banner.tone === 'error' ? 'text-red-400' : 'text-emerald-400'
                  }`}
                />
                <p>{banner.text}</p>
              </div>
            )}
          </div>
        )}

        {/* Mobile HTTP -> HTTPS hint */}
        {isInsecureHttp && preferredHttpsUrl && (
          <div className="mx-auto mb-6 flex max-w-4xl items-center justify-between gap-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-100 md:hidden">
            <span>Switch to HTTPS for best streaming.</span>
            <a
              href={preferredHttpsUrl}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 font-semibold text-zinc-950"
            >
              Open
              <ArrowUpRight className="h-3 w-3" />
            </a>
          </div>
        )}

        {/* ========================= INFO VIEW ========================= */}
        {infoOpen ? (
          <InfoView
            statusData={statusData}
            isStandalonePwa={isStandalonePwa}
            canInstallPwa={Boolean(installPromptEvent)}
            onInstallPwa={() => void handleInstallPwa()}
            onClose={() => setInfoOpen(false)}
          />
        ) : (
          <>
            {/* ========================= REMOTE TAB ========================= */}
            <div
              role="tabpanel"
              aria-labelledby={remoteTabId}
              hidden={activeTab !== 'remote'}
            >
          <div className="mx-auto max-w-2xl">
            {/* Hero host header */}
            <div className="mb-8 text-center">
              <div className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/80 px-3 py-1 text-xs text-zinc-300">
                <span
                  className={`h-2 w-2 rounded-full ${
                    loading
                      ? 'animate-pulse bg-zinc-500'
                      : hostOnline
                        ? 'bg-emerald-400'
                        : 'bg-red-400'
                  }`}
                  aria-hidden="true"
                />
                <span className="font-medium text-zinc-100">
                  {loading ? 'Connecting…' : hostOnline ? 'Online' : 'Offline'}
                </span>
                <span className="text-zinc-600">·</span>
                <span>{sessionLabel}</span>
                <span className="text-zinc-600">·</span>
                <span className="font-mono text-[11px] text-zinc-400">{encoderBadge}</span>
              </div>

              <h1 className="mt-4 text-3xl font-semibold tracking-tight text-zinc-50 sm:text-4xl">
                {hostName}
              </h1>
              <p className="mt-2 text-sm text-zinc-400">
                Ready to stream — pick a quality tier and connect.
              </p>
            </div>

            {/* Single large Connect button */}
            <button
              type="button"
              onClick={() => handleLaunchStream(activeProfile.id)}
              className="group relative flex w-full items-center justify-between gap-3 rounded-2xl border border-emerald-500/45 bg-gradient-to-br from-emerald-500/20 via-emerald-500/10 to-zinc-900/95 p-5 text-left shadow-xl transition duration-200 hover:-translate-y-0.5 hover:border-emerald-400/70 hover:from-emerald-500/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 sm:gap-4 sm:p-7"
            >
              <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/35 bg-emerald-500/18 text-emerald-300 shadow-inner sm:h-14 sm:w-14">
                  <Laptop className="h-5 w-5 sm:h-7 sm:w-7" />
                </div>
                <div className="min-w-0">
                  <span className="block text-xl font-semibold tracking-tight text-zinc-50 sm:text-2xl">
                    Connect
                  </span>
                  <span className="mt-0.5 block font-mono text-[11px] leading-snug tabular-nums text-emerald-200/90 sm:mt-1 sm:text-sm">
                    {activeProfile.label} · {formatTierFps(activeProfile)} ·{' '}
                    {formatTierBitrate(activeProfile)}
                  </span>
                </div>
              </div>

              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-500 p-2.5 text-sm font-semibold text-zinc-950 shadow-md transition group-hover:bg-emerald-400 sm:px-4 sm:py-2.5">
                <span className="hidden sm:inline">Launch</span>
                <ArrowUpRight className="h-4 w-4 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
              </span>
            </button>

            {/* 3-tier quality selector */}
            <div
              role="radiogroup"
              aria-label="Stream quality tier"
              className="mt-4 grid grid-cols-3 gap-2 sm:gap-3"
            >
              {profiles.map((tier) => {
                const isSelected = tier.id === activeProfile.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => setSelectedProfileId(tier.id)}
                    className={`flex flex-col items-start rounded-2xl border p-3 text-left transition sm:p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                      isSelected
                        ? 'border-emerald-500/60 bg-emerald-500/12 text-zinc-50 shadow-md'
                        : 'border-zinc-800 bg-zinc-900/75 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span
                        className={`truncate text-xs font-semibold sm:text-sm ${
                          isSelected ? 'text-zinc-50' : 'text-zinc-200'
                        }`}
                      >
                        {tier.label}
                      </span>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full transition ${
                          isSelected ? 'bg-emerald-400' : 'bg-zinc-700'
                        }`}
                        aria-hidden="true"
                      />
                    </div>
                    <div className="mt-2 space-y-0.5 font-mono text-[11px] leading-tight tabular-nums sm:text-xs">
                      <span className={`block ${isSelected ? 'text-emerald-300' : 'text-zinc-400'}`}>
                        {formatTierFps(tier)}
                      </span>
                      <span className="block text-zinc-400">{formatTierBitrate(tier)}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {statusData?.screen_share.active && statusData.screen_share.token && (
              <button
                type="button"
                onClick={() => setWatchingToken(statusData.screen_share.token)}
                className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
              >
                <Eye className="h-3.5 w-3.5" />
                <span>
                  Join Live Screen Share (View Only
                  {statusData.screen_share.viewer_count > 0
                    ? ` · ${statusData.screen_share.viewer_count} watching`
                    : ''}
                  )
                </span>
              </button>
            )}
          </div>
        </div>

        {/* ========================= HOST TAB ========================= */}
        <div
          role="tabpanel"
          aria-labelledby={hostTabId}
          hidden={activeTab !== 'host'}
        >
          <div className="mx-auto max-w-4xl">
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
                  {hostName}
                </h1>
                <p className="mt-1 text-sm text-zinc-400">
                  Share access with your other devices and manage host readiness.
                </p>
              </div>

              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
                  loading
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-400'
                    : hostOnline
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-red-500/30 bg-red-500/10 text-red-300'
                }`}
              >
                {loading ? (
                  'Checking…'
                ) : hostOnline ? (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    Online
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3.5 w-3.5" />
                    Offline
                  </>
                )}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
              {/* Left column: Share Access / QR Code */}
              <section className="flex flex-col rounded-2xl border border-zinc-800 bg-zinc-900/75 p-6 shadow-xl md:col-span-5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-100">Share Access</h2>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Scan from a phone, tablet, or laptop.
                    </p>
                  </div>
                  <Smartphone className="h-4 w-4 text-zinc-500" />
                </div>

                <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-zinc-800 bg-zinc-950/70 p-1">
                  <button
                    type="button"
                    onClick={() => setShareChannel('tailscale')}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                      effectiveShareChannel === 'tailscale'
                        ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Lock className="h-3 w-3" />
                    <span>Tailscale</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShareChannel('lan')}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                      effectiveShareChannel === 'lan'
                        ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Wifi className="h-3 w-3" />
                    <span>Local Wi-Fi</span>
                  </button>
                </div>

                {effectiveShareChannel === 'tailscale' ? (
                  <>
                    <div className="mt-5 flex flex-1 flex-col items-center justify-center">
                      {webUrl ? (
                        <>
                          <div className="rounded-2xl bg-white p-3.5 shadow-md ring-1 ring-white/10">
                            <QRCodeSVG
                              value={webUrl}
                              size={168}
                              level="M"
                              bgColor="#ffffff"
                              fgColor="#09090b"
                            />
                          </div>

                          <div className="mt-5 flex w-full items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950/90 px-3 py-2">
                            <code className="min-w-0 flex-1 truncate font-mono text-xs text-emerald-300">
                              {webUrl}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopyText(webUrl, 'url')}
                              aria-label="Copy link"
                              title="Copy link"
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
                            >
                              {copiedUrl ? (
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>

                          <div className="mt-3 flex w-full gap-2">
                            <button
                              type="button"
                              onClick={() => void handleCopyText(webUrl, 'url')}
                              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700"
                            >
                              {copiedUrl ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                                  Copied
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
                              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-zinc-200"
                            >
                              Open
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            </a>
                          </div>
                        </>
                      ) : (
                        <div className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-zinc-700 bg-zinc-950/60 p-6 text-center text-xs text-zinc-400">
                          <Lock className="h-5 w-5 text-zinc-500" />
                          <p>Tailscale HTTPS address not detected yet.</p>
                          <button
                            type="button"
                            onClick={() => setShareChannel('lan')}
                            className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/20"
                          >
                            <Wifi className="h-3 w-3" />
                            Use Local Wi-Fi Instead
                          </button>
                        </div>
                      )}
                    </div>

                    <ol className="mt-5 space-y-2 border-t border-zinc-800/80 pt-4 text-xs text-zinc-400">
                      <li className="flex items-start gap-2">
                        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[10px] font-semibold text-zinc-200">
                          1
                        </span>
                        <span>
                          Enable <span className="text-zinc-200">Tailscale</span> on your remote
                          device.
                        </span>
                      </li>
                      <li className="flex items-start gap-2">
                        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[10px] font-semibold text-zinc-200">
                          2
                        </span>
                        <span>Scan the QR code to open in your browser.</span>
                      </li>
                    </ol>
                  </>
                ) : (
                  <div className="mt-5 flex flex-1 flex-col items-center justify-center gap-4">
                    {!lan?.enabled ? (
                      <div className="flex w-full flex-col items-center gap-3 rounded-2xl border border-dashed border-zinc-700 bg-zinc-950/60 p-6 text-center text-xs text-zinc-400">
                        <Wifi className="h-6 w-6 text-emerald-400" />
                        <p className="leading-relaxed">
                          Stream over your home Wi-Fi or LAN without Tailscale. Protected by a
                          6-digit PIN and optional Local HTTPS.
                        </p>
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => void handleToggleLan(true)}
                          className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                        >
                          {actionBusy === 'lan-toggle' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Wifi className="h-3.5 w-3.5" />
                          )}
                          Enable Local Wi-Fi Mode
                        </button>
                      </div>
                    ) : (
                      <>
                        {lan.https_enabled && lan.https_url && lan.http_url && (
                          <div className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/80 p-0.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setLanScheme('https')}
                              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                                effectiveLanScheme === 'https'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              <Lock className="h-2.5 w-2.5" />
                              HTTPS (8788)
                            </button>
                            <button
                              type="button"
                              onClick={() => setLanScheme('http')}
                              className={`rounded-md px-2.5 py-1 font-medium transition ${
                                effectiveLanScheme === 'http'
                                  ? 'bg-zinc-800 text-zinc-100'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              HTTP (8789)
                            </button>
                          </div>
                        )}

                        {activeLanQrUrl && (
                          <div className="rounded-2xl bg-white p-3.5 shadow-md ring-1 ring-white/10">
                            <QRCodeSVG
                              value={activeLanQrUrl}
                              size={160}
                              level="M"
                              bgColor="#ffffff"
                              fgColor="#09090b"
                            />
                          </div>
                        )}

                        {activeLanUrl && (
                          <div className="flex w-full items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950/90 px-3 py-2">
                            <code className="min-w-0 flex-1 truncate font-mono text-xs text-emerald-300">
                              {activeLanUrl}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopyText(activeLanUrl, 'url')}
                              aria-label="Copy LAN URL"
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 transition hover:bg-zinc-800"
                            >
                              {copiedUrl ? (
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        )}

                        {lan.pin && (
                          <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                            <div>
                              <span className="block text-[10px] uppercase tracking-wider text-zinc-500">
                                Access PIN
                              </span>
                              <span className="font-mono text-base font-semibold tracking-[0.25em] text-zinc-100">
                                {lan.pin}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleCopyText(lan.pin!, 'pin')}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 text-[11px] text-zinc-300 hover:bg-zinc-800"
                              >
                                {copiedPin ? (
                                  <Check className="h-3 w-3 text-emerald-400" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={actionBusy !== null}
                                onClick={() => void handleRotateLanPin()}
                                title="Rotate PIN & sign out existing LAN devices"
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                              >
                                {actionBusy === 'lan-pin' ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <RotateCw className="h-3 w-3" />
                                )}
                                Rotate
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="w-full space-y-2">
                          {lan.ca_available && (
                            <a
                              href="/api/v1/lan/ca.crt"
                              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
                            >
                              <Download className="h-3.5 w-3.5 text-emerald-400" />
                              Download HTTPS Certificate (.crt)
                            </a>
                          )}

                          {lan.firewall_needs_action && (
                            <button
                              type="button"
                              disabled={actionBusy !== null}
                              onClick={() => void handleOpenLanFirewall()}
                              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/15 px-3 py-2 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
                            >
                              {actionBusy === 'lan-fw' ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <ShieldCheck className="h-3.5 w-3.5" />
                              )}
                              Allow Ports 8788 &amp; 8789 on Firewall
                            </button>
                          )}

                          <p className="text-[11px] leading-relaxed text-zinc-500">
                            <span className="text-zinc-400">HTTPS trust tip:</span> on iPhone,
                            install the profile then enable it in{' '}
                            <em>Settings → General → About → Certificate Trust Settings</em>.
                          </p>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </section>

              {/* Right column: System Status + Controls */}
              <div className="flex flex-col gap-5 md:col-span-7">
                {/* System telemetry card */}
                <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-6 shadow-xl">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">System Status</h2>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        Live host configuration and screen-sharing readiness.
                      </p>
                    </div>
                    <Cpu className="h-4 w-4 text-zinc-500" />
                  </div>

                  <dl className="mt-5 divide-y divide-zinc-800/80 text-xs">
                    <div className="flex items-center justify-between gap-4 py-3 first:pt-0">
                      <dt className="shrink-0 whitespace-nowrap text-zinc-400">Tailscale</dt>
                      <dd className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-mono text-[11px] text-zinc-200 sm:text-xs">
                          {tsHostname ?? 'Not configured'}
                        </span>
                        {tsHostname && (
                          <button
                            type="button"
                            onClick={() => void handleCopyText(tsHostname, 'host')}
                            aria-label="Copy Tailscale hostname"
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
                          >
                            {copiedHost ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </dd>
                    </div>

                    <div className="flex items-center justify-between gap-4 py-3">
                      <dt className="shrink-0 whitespace-nowrap text-zinc-400">Local Network</dt>
                      <dd className="flex flex-wrap items-center justify-end gap-2">
                        <span
                          className={`inline-flex items-center gap-1 font-mono text-[11px] ${
                            lan?.enabled ? 'text-emerald-300' : 'text-zinc-500'
                          }`}
                        >
                          {lan?.enabled
                            ? `${lan.https_active ? 'HTTPS' : 'HTTP'} · ${lan.ipv4 ?? lan.mdns_hostname ?? 'LAN'}`
                            : 'Off'}
                        </span>
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => void handleToggleLan(!lan?.enabled)}
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                            lan?.enabled
                              ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/35'
                              : 'bg-zinc-800 text-zinc-300 ring-1 ring-zinc-700 hover:bg-zinc-700'
                          }`}
                        >
                          {lan?.enabled ? 'On' : 'Off'}
                        </button>
                        {lan?.enabled && (
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() => void handleToggleLanHttps(!lan.https_enabled)}
                            title="Toggle Local HTTPS (port 8788)"
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                              lan.https_enabled
                                ? 'bg-zinc-800 text-emerald-300 ring-1 ring-emerald-500/30'
                                : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-700'
                            }`}
                          >
                            {lan.https_enabled ? 'HTTPS On' : 'HTTPS Off'}
                          </button>
                        )}
                      </dd>
                    </div>

                    <div className="flex items-start justify-between gap-4 py-3 sm:items-center">
                      <dt className="shrink-0 whitespace-nowrap text-zinc-400">Graphics</dt>
                      <dd className="flex min-w-0 flex-wrap items-center justify-end gap-2 text-right">
                        {gpu?.name && (
                          <span className="text-[11px] leading-snug text-zinc-300 sm:text-xs">
                            {gpu.name}
                          </span>
                        )}
                        <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 font-mono text-[11px] font-medium text-zinc-200">
                          {encoderBadge}
                        </span>
                      </dd>
                    </div>

                    <div className="flex items-center justify-between gap-4 py-3">
                      <dt className="text-zinc-400">Active Session</dt>
                      <dd className="inline-flex items-center gap-1.5 text-zinc-200">
                        {statusData?.active_session === 'gamemode' ? (
                          <Gamepad2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Monitor className="h-3.5 w-3.5 text-zinc-400" />
                        )}
                        <span>{sessionLabel}</span>
                      </dd>
                    </div>

                    <div className="flex items-center justify-between gap-4 py-3 last:pb-0">
                      <dt className="text-zinc-400">Screen Sharing</dt>
                      <dd>
                        {portalReady ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Ready
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleAuthorizePortal()}
                            disabled={actionBusy !== null}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 ring-1 ring-amber-500/30 transition hover:bg-amber-500/25 disabled:opacity-50"
                          >
                            {actionBusy === 'portal' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <ShieldCheck className="h-3 w-3" />
                            )}
                            Approve Access
                          </button>
                        )}
                      </dd>
                    </div>
                  </dl>
                </section>

                {/* Screen Share (View Only) card */}
                <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-6 shadow-xl">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-sm font-semibold text-zinc-100">
                          Screen Share (View Only)
                        </h2>
                        {statusData?.screen_share.active && (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Live · {statusData.screen_share.viewer_count} watching
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        Share your screen with audio to multiple Tailscale or Local Wi-Fi viewers —
                        no mouse or keyboard control.
                      </p>
                    </div>
                    <Users className="h-4 w-4 shrink-0 text-zinc-500" />
                  </div>

                  {statusData?.screen_share.active && statusData.screen_share.token ? (
                    <div className="mt-5 space-y-4">
                      {(() => {
                        const tsShareUrl = statusData.screen_share.watch_url;
                        const lanShareUrl = statusData.screen_share.lan_watch_url;
                        const effectiveWatchCh: ShareChannel =
                          watchChannel ?? (!tsShareUrl && lanShareUrl ? 'lan' : 'tailscale');
                        const shareUrl =
                          (effectiveWatchCh === 'lan' ? lanShareUrl : tsShareUrl) ??
                          tsShareUrl ??
                          lanShareUrl ??
                          `${window.location.origin}/?watch=${encodeURIComponent(
                            statusData.screen_share.token,
                          )}`;
                        return (
                          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                            <div className="shrink-0 rounded-xl bg-white p-2.5 shadow ring-1 ring-white/10">
                              <QRCodeSVG
                                value={shareUrl}
                                size={108}
                                level="M"
                                bgColor="#ffffff"
                                fgColor="#09090b"
                              />
                            </div>
                            <div className="min-w-0 flex-1 space-y-2.5 text-xs">
                              {tsShareUrl && lanShareUrl && (
                                <div className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/70 p-0.5 text-[11px]">
                                  <button
                                    type="button"
                                    onClick={() => setWatchChannel('tailscale')}
                                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                                      effectiveWatchCh === 'tailscale'
                                        ? 'bg-zinc-800 text-zinc-100'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    Tailscale
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setWatchChannel('lan')}
                                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                                      effectiveWatchCh === 'lan'
                                        ? 'bg-zinc-800 text-zinc-100'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    Local Wi-Fi
                                  </button>
                                </div>
                              )}
                              <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950/90 px-3 py-2">
                                <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-amber-300">
                                  {shareUrl}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyText(shareUrl, 'watch')}
                                  aria-label="Copy watch link"
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-300 transition hover:bg-zinc-800"
                                >
                                  {copiedWatchUrl ? (
                                    <Check className="h-3 w-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                              </div>

                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleCopyText(shareUrl, 'watch')}
                                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-3 py-2 font-medium text-zinc-100 transition hover:bg-zinc-700"
                                >
                                  {copiedWatchUrl ? (
                                    <>
                                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3.5 w-3.5" />
                                      Copy Watch Link
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleStopScreenShare()}
                                  disabled={actionBusy !== null}
                                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/15 px-3 py-2 font-semibold text-red-300 transition hover:bg-red-500/25 disabled:opacity-50"
                                >
                                  {actionBusy === 'share-stop' ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Square className="h-3 w-3 fill-current" />
                                  )}
                                  Stop Sharing
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })()}

                      <div className="flex items-center justify-between gap-3 border-t border-zinc-800/80 pt-3 text-xs">
                        <span className="inline-flex items-center gap-2 text-zinc-300">
                          {statusData.screen_share.mute_host_audio ? (
                            <VolumeX className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5 text-zinc-400" />
                          )}
                          Mute host speakers while sharing
                        </span>
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          aria-pressed={statusData.screen_share.mute_host_audio}
                          onClick={() => void handleToggleShareMute()}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition disabled:opacity-60 ${
                            statusData.screen_share.mute_host_audio
                              ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                              : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-700 hover:text-zinc-200'
                          }`}
                        >
                          {statusData.screen_share.mute_host_audio ? 'On' : 'Off'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <button
                        type="button"
                        aria-pressed={shareMuteHost}
                        onClick={() => void handleToggleShareMute()}
                        className="inline-flex items-center gap-2 self-start rounded-xl border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs text-zinc-300 transition hover:border-zinc-700"
                      >
                        {shareMuteHost ? (
                          <VolumeX className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5 text-zinc-400" />
                        )}
                        <span>Mute host speakers: {shareMuteHost ? 'On' : 'Off'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleStartScreenShare()}
                        disabled={actionBusy !== null}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 shadow transition hover:bg-emerald-400 disabled:opacity-60"
                      >
                        {actionBusy === 'share-start' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Radio className="h-3.5 w-3.5" />
                        )}
                        <span>Start Screen Share</span>
                      </button>
                    </div>
                  )}
                </section>

                {/* Host Controls card */}
                <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-6 shadow-xl">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">Host Controls</h2>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        Manage session mode and power state on {hostName}.
                      </p>
                    </div>
                  </div>

                  <div className="mt-5 grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleSwitchSession()}
                      disabled={actionBusy !== null}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2.5 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700 disabled:opacity-50"
                    >
                      {actionBusy === 'session' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      <span>{switchTargetLabel}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleRestartService()}
                      disabled={actionBusy !== null}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 py-2.5 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700 disabled:opacity-50"
                    >
                      {actionBusy === 'restart-service' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCw className="h-3.5 w-3.5" />
                      )}
                      <span>Restart Service</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPendingPowerAction('suspend')}
                      disabled={actionBusy !== null}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3 py-2.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {actionBusy === 'suspend' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Moon className="h-3.5 w-3.5" />
                      )}
                      <span>Sleep</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPendingPowerAction('reboot')}
                      disabled={actionBusy !== null}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-xs font-medium text-red-300 transition hover:border-red-500/40 hover:bg-red-500/20 disabled:opacity-50"
                    >
                      {actionBusy === 'reboot' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      <span>Reboot</span>
                    </button>
                  </div>
                </section>
              </div>
            </div>
          </div>
        </div>
          </>
        )}
      </main>

      {/* Native confirmation dialog for Sleep / Reboot */}
      <dialog
        ref={powerDialogRef}
        aria-labelledby={powerTitleId}
        onClose={() => setPendingPowerAction(null)}
        className="m-auto w-[min(92vw,24rem)] rounded-2xl border border-zinc-800 bg-zinc-900 p-6 text-zinc-100 shadow-2xl"
      >
        <h1 id={powerTitleId} className="text-base font-semibold text-zinc-100">
          {pendingPowerAction === 'reboot' ? 'Reboot host?' : 'Put host to sleep?'}
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-zinc-400">
          {pendingPowerAction === 'reboot'
            ? `This will restart ${hostName} and temporarily disconnect any active remote session.`
            : `This will suspend ${hostName}. Wake-on-LAN or physical input is required to resume.`}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => powerDialogRef.current?.close()}
            className="rounded-xl border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirmPowerAction()}
            className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              pendingPowerAction === 'reboot'
                ? 'bg-red-500 text-zinc-950 hover:bg-red-400'
                : 'bg-zinc-100 text-zinc-950 hover:bg-zinc-200'
            }`}
          >
            {pendingPowerAction === 'reboot' ? 'Reboot' : 'Sleep'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
