import { useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Cpu,
  Download,
  Fingerprint,
  Hand,
  Layers,
  Lock,
  Monitor,
  MousePointer2,
  Network,
  Radio,
  ShieldCheck,
  Smartphone,
  Zap,
  ZoomIn,
} from 'lucide-react';
import type { StatusResponse } from '../types';

interface InfoViewProps {
  statusData: StatusResponse | null;
  isStandalonePwa: boolean;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onClose: () => void;
}

type StageId = 'portal' | 'pipewire' | 'webrtc' | 'tailscale' | 'client';

interface PipelineStage {
  id: StageId;
  step: string;
  title: string;
  shortLabel: string;
  protocol: string;
  summary: string;
  details: string[];
  icon: typeof Monitor;
}

const STAGES: PipelineStage[] = [
  {
    id: 'portal',
    step: '01',
    title: 'KDE Wayland Portal',
    shortLabel: 'KDE Portal',
    protocol: 'D-Bus · XDG Desktop Portal',
    summary:
      'Requests screen-casting and remote input permission through KDE Plasma’s official security boundary — no root access required.',
    details: [
      'Uses org.freedesktop.portal.RemoteDesktop + ScreenCast',
      'Saves a chmod 600 restore token so KDE only asks once',
      'Dispatches cursor movement, clicks, scroll, and keysyms',
    ],
    icon: ShieldCheck,
  },
  {
    id: 'pipewire',
    step: '02',
    title: 'PipeWire Capture',
    shortLabel: 'PipeWire',
    protocol: 'DMA-BUF · GStreamer appsink',
    summary:
      'Streams raw compositor frames out of KWin over a private PipeWire file descriptor directly into the app process.',
    details: [
      'Zero external Sunshine server or Podman bridge container',
      'Drops stale frames (leaky queue) to keep latency low',
      'Scales framerate dynamically between 30 and 60 FPS',
    ],
    icon: Layers,
  },
  {
    id: 'webrtc',
    step: '03',
    title: 'WebRTC Engine (aiortc)',
    shortLabel: 'WebRTC',
    protocol: 'H.264 RTP · SCTP DataChannel',
    summary:
      'Packages captured frames into H.264 video packets and creates a bidirectional DTLS/SRTP encrypted peer connection.',
    details: [
      'Prefers H.264 for hardware decode on iOS Safari & desktops',
      'Carries mouse/touch/keyboard over a low-latency DataChannel',
      'Adapts target bitrate between 6 Mbps and 25 Mbps live',
    ],
    icon: Cpu,
  },
  {
    id: 'tailscale',
    step: '04',
    title: 'Tailscale Mesh HTTPS',
    shortLabel: 'Tailscale',
    protocol: 'WireGuard · MagicDNS TLS',
    summary:
      'Provides a private, automatically trusted HTTPS address across Wi-Fi and cellular with zero open router ports.',
    details: [
      'Routes / and /api/v1/* over a single encrypted origin',
      'Enables WebRTC, Pointer Lock, Clipboard, and PWA install',
      'Traffic never leaves your private Tailscale network',
    ],
    icon: Network,
  },
  {
    id: 'client',
    step: '05',
    title: 'Browser / PWA Client',
    shortLabel: 'PWA Client',
    protocol: 'RTCPeerConnection · <video>',
    summary:
      'Decodes video natively inside the browser with a trackpad-first interface and zero on-screen gamepad clutter.',
    details: [
      'Works on iPhone, iPad, Mac, Windows, and Linux browsers',
      'Installable as a standalone full-screen app (PWA)',
      'Tracks real-time FPS, Mbps, codec, and RTT via getStats()',
    ],
    icon: Smartphone,
  },
];

const GESTURES = [
  {
    title: '1-Finger Drag',
    desc: 'Moves cursor smoothly like a laptop trackpad',
    badge: 'Move',
    icon: MousePointer2,
  },
  {
    title: '1-Finger Tap',
    desc: 'Instant left-click at current cursor position',
    badge: 'Left Click',
    icon: Fingerprint,
  },
  {
    title: 'Tap & Drag',
    desc: 'Holds left button to drag windows or select text',
    badge: 'Drag',
    icon: Hand,
  },
  {
    title: '2-Finger Drag',
    desc: 'Natural vertical & horizontal scrolling',
    badge: 'Scroll',
    icon: Radio,
  },
  {
    title: '2-Finger Tap',
    desc: 'Opens context menus cleanly anywhere',
    badge: 'Right Click',
    icon: Zap,
  },
  {
    title: 'Pinch (2 Fingers)',
    desc: 'Zoom & pan the live stream from 1× to 4×',
    badge: 'Zoom',
    icon: ZoomIn,
  },
];

export function InfoView({
  statusData,
  isStandalonePwa,
  canInstallPwa,
  onInstallPwa,
  onClose,
}: InfoViewProps) {
  const [selectedStageId, setSelectedStageId] = useState<StageId>('portal');

  const selectedStage = STAGES.find((stage) => stage.id === selectedStageId) ?? STAGES[0];
  const encoderLabel = (statusData?.gpu.encoder ?? 'auto').toUpperCase();
  const portalReady = Boolean(
    statusData?.portal.has_restore_token || statusData?.portal.state === 'ready',
  );
  const hostName = statusData?.hostname ?? 'Linux Host';
  const tsHost = statusData?.tailscale.hostname ?? 'Private Tailnet';

  const liveStageBadge = (id: StageId): string | null => {
    if (!statusData) return null;
    if (id === 'portal') return portalReady ? 'Authorized' : 'Needs Approval';
    if (id === 'pipewire') return `${statusData.active_session === 'gamemode' ? 'Game Mode' : 'KDE Wayland'}`;
    if (id === 'webrtc') return `${encoderLabel} detected`;
    if (id === 'tailscale') return tsHost;
    if (id === 'client') return isStandalonePwa ? 'Standalone PWA' : 'Web Browser';
    return null;
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onClose}
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-zinc-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Dashboard
          </button>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
            How Remote Desktop Works
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Single-service architecture streaming {hostName} directly from KDE Wayland to your
            browser over private WebRTC.
          </p>
        </div>

        {isStandalonePwa ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Installed as PWA
          </span>
        ) : canInstallPwa ? (
          <button
            type="button"
            onClick={onInstallPwa}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
          >
            <Download className="h-3.5 w-3.5" />
            Install App
          </button>
        ) : null}
      </div>

      {/* 1. Interactive Architecture Pipeline */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 shadow-xl sm:p-6">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">End-to-End Pipeline</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Tap any stage to inspect its protocol and live host state.
            </p>
          </div>
          <div className="flex items-center gap-4 text-[11px] text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded-full bg-emerald-400" />
              Video (downstream)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded-full bg-sky-400" />
              Input (upstream)
            </span>
          </div>
        </div>

        {/* Clickable 5-stage visual flow */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
          {STAGES.map((stage, idx) => {
            const Icon = stage.icon;
            const active = stage.id === selectedStageId;
            return (
              <div key={stage.id} className="relative flex items-center">
                <button
                  type="button"
                  onClick={() => setSelectedStageId(stage.id)}
                  className={`flex w-full flex-col items-start rounded-xl border p-3.5 text-left transition ${
                    active
                      ? 'border-emerald-500/60 bg-emerald-500/12 shadow-sm'
                      : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700 hover:bg-zinc-900'
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    <span
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${
                        active
                          ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="font-mono text-[10px] font-semibold text-zinc-500">
                      {stage.step}
                    </span>
                  </div>
                  <span
                    className={`mt-3 text-xs font-semibold ${
                      active ? 'text-zinc-50' : 'text-zinc-200'
                    }`}
                  >
                    {stage.shortLabel}
                  </span>
                </button>
                {idx < STAGES.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="hidden h-px w-2 shrink-0 bg-emerald-500/50 sm:block"
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Bidirectional flow SVG bar */}
        <svg
          viewBox="0 0 800 62"
          className="mt-4 hidden w-full sm:block"
          role="img"
          aria-label="Bidirectional flow: H.264 video travels from host to browser while input travels from browser to host"
        >
          <defs>
            <marker
              id="arrow-green"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
            </marker>
            <marker
              id="arrow-blue"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
            </marker>
          </defs>
          <text x="400" y="13" textAnchor="middle" fill="#6ee7b7" fontSize="10.5" fontFamily="monospace">
            H.264 RTP Video Stream (DTLS / SRTP encrypted)
          </text>
          <line
            x1="28"
            y1="23"
            x2="772"
            y2="23"
            stroke="#34d399"
            strokeWidth="2"
            strokeDasharray="6 4"
            markerEnd="url(#arrow-green)"
            opacity="0.9"
          />
          <line
            x1="772"
            y1="40"
            x2="28"
            y2="40"
            stroke="#38bdf8"
            strokeWidth="2"
            strokeDasharray="6 4"
            markerEnd="url(#arrow-blue)"
            opacity="0.9"
          />
          <text x="400" y="56" textAnchor="middle" fill="#7dd3fc" fontSize="10.5" fontFamily="monospace">
            Trackpad / Mouse / Keyboard / Scroll (SCTP DataChannel)
          </text>
        </svg>

        {/* Selected stage detail panel */}
        <div className="mt-4 rounded-xl border border-zinc-800 bg-zinc-950/80 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">{selectedStage.title}</h3>
              <p className="font-mono text-[11px] text-emerald-300">{selectedStage.protocol}</p>
            </div>
            {liveStageBadge(selectedStage.id) && (
              <span className="truncate rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-0.5 font-mono text-[11px] text-zinc-300">
                Live: {liveStageBadge(selectedStage.id)}
              </span>
            )}
          </div>
          <p className="mt-2.5 text-xs leading-relaxed text-zinc-300">{selectedStage.summary}</p>
          <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {selectedStage.details.map((item) => (
              <li
                key={item}
                className="flex items-start gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/60 px-3 py-2 text-[11px] leading-snug text-zinc-400"
              >
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* 2. Profile Comparison Charts & Signaling Sequence */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
        {/* Horizontal bar charts */}
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 shadow-xl sm:p-6 md:col-span-6">
          <h2 className="text-sm font-semibold text-zinc-100">Profile Comparison</h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Three tiers balance battery, bandwidth, and frame rate smoothness.
          </p>

          <div className="mt-5 space-y-5 text-xs">
            {/* Frame Rate */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="font-medium text-zinc-200">Frame Rate</span>
                <span className="font-mono text-[11px] text-zinc-500">Higher = smoother motion</span>
              </div>
              <div className="space-y-2">
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-zinc-300">Performance</span>
                    <span className="font-mono tabular-nums text-zinc-300">30 FPS (33.3 ms)</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-1/2 rounded-full bg-zinc-400" />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-emerald-300">Standard</span>
                    <span className="font-mono tabular-nums text-zinc-300">60 FPS (16.7 ms)</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-[85%] rounded-full bg-emerald-500" />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-sky-300">Quality</span>
                    <span className="font-mono tabular-nums text-zinc-300">60+ FPS (Display max)</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-full rounded-full bg-sky-400" />
                  </div>
                </div>
              </div>
            </div>

            {/* Target Bitrate */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="font-medium text-zinc-200">Target Bitrate</span>
                <span className="font-mono text-[11px] text-zinc-500">Mbps</span>
              </div>
              <div className="space-y-2">
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-zinc-300">Performance</span>
                    <span className="font-mono tabular-nums text-zinc-300">10 Mbps</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-[20%] rounded-full bg-zinc-400" />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-emerald-300">Standard</span>
                    <span className="font-mono tabular-nums text-zinc-300">25 Mbps</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-1/2 rounded-full bg-emerald-500" />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-sky-300">Quality</span>
                    <span className="font-mono tabular-nums text-zinc-300">Max (50 Mbps)</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-full rounded-full bg-sky-400" />
                  </div>
                </div>
              </div>
            </div>

            {/* Hourly Data Usage */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="font-medium text-zinc-200">Est. Hourly Data</span>
                <span className="font-mono text-[11px] text-zinc-500">GB / hour</span>
              </div>
              <div className="space-y-2">
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-zinc-300">Performance</span>
                    <span className="font-mono tabular-nums text-zinc-300">~4.5 GB/hr</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-[20%] rounded-full bg-zinc-400" />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-emerald-300">Standard</span>
                    <span className="font-mono tabular-nums text-zinc-300">~11.2 GB/hr</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-1/2 rounded-full bg-emerald-500" />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <span className="text-sky-300">Quality</span>
                    <span className="font-mono tabular-nums text-zinc-300">~22.5 GB/hr</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-zinc-950">
                    <div className="h-full w-full rounded-full bg-sky-400" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Sequence diagram SVG */}
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 shadow-xl sm:p-6 md:col-span-6">
          <h2 className="text-sm font-semibold text-zinc-100">Connection Handshake</h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            WebSocket sets up the session; WebRTC carries live video and input.
          </p>

          <svg
            viewBox="0 0 380 232"
            className="mt-4 w-full"
            role="img"
            aria-label="Sequence diagram showing WebSocket SDP offer/answer handshake followed by direct WebRTC H.264 video and input data channel"
          >
            {/* Actor boxes */}
            <rect x="20" y="6" width="96" height="28" rx="8" fill="#18181b" stroke="#3f3f46" />
            <text x="68" y="24" textAnchor="middle" fill="#e4e4e7" fontSize="11" fontWeight="600">
              Your Device
            </text>
            <rect x="264" y="6" width="96" height="28" rx="8" fill="#18181b" stroke="#3f3f46" />
            <text x="312" y="24" textAnchor="middle" fill="#e4e4e7" fontSize="11" fontWeight="600">
              Linux Host
            </text>

            {/* Lifelines */}
            <line x1="68" y1="34" x2="68" y2="222" stroke="#3f3f46" strokeDasharray="3 3" />
            <line x1="312" y1="34" x2="312" y2="222" stroke="#3f3f46" strokeDasharray="3 3" />

            {/* Step 1: WS Open */}
            <line x1="72" y1="58" x2="306" y2="58" stroke="#a1a1aa" strokeWidth="1.5" />
            <polygon points="306,54 312,58 306,62" fill="#a1a1aa" />
            <text x="190" y="52" textAnchor="middle" fill="#d4d4d8" fontSize="9.5" fontFamily="monospace">
              1. WSS /api/v1/stream/ws
            </text>

            {/* Step 2: SDP Offer */}
            <line x1="308" y1="90" x2="74" y2="90" stroke="#34d399" strokeWidth="1.5" />
            <polygon points="74,86 68,90 74,94" fill="#34d399" />
            <text x="190" y="84" textAnchor="middle" fill="#6ee7b7" fontSize="9.5" fontFamily="monospace">
              2. SDP Offer + Tailscale ICE
            </text>

            {/* Step 3: SDP Answer */}
            <line x1="72" y1="122" x2="306" y2="122" stroke="#34d399" strokeWidth="1.5" />
            <polygon points="306,118 312,122 306,126" fill="#34d399" />
            <text x="190" y="116" textAnchor="middle" fill="#6ee7b7" fontSize="9.5" fontFamily="monospace">
              3. SDP Answer
            </text>

            {/* Direct session band */}
            <rect
              x="44"
              y="142"
              width="292"
              height="68"
              rx="10"
              fill="rgba(16, 185, 129, 0.08)"
              stroke="rgba(52, 211, 153, 0.35)"
            />
            <text x="190" y="156" textAnchor="middle" fill="#6ee7b7" fontSize="9" fontWeight="600">
              ENCRYPTED P2P WEBRTC SESSION
            </text>

            <line x1="304" y1="174" x2="78" y2="174" stroke="#34d399" strokeWidth="2" />
            <polygon points="78,170 72,174 78,178" fill="#34d399" />
            <text x="190" y="169" textAnchor="middle" fill="#e4e4e7" fontSize="9" fontFamily="monospace">
              Live H.264 Video (30/60 FPS)
            </text>

            <line x1="76" y1="198" x2="302" y2="198" stroke="#38bdf8" strokeWidth="2" />
            <polygon points="302,194 308,198 302,202" fill="#38bdf8" />
            <text x="190" y="193" textAnchor="middle" fill="#7dd3fc" fontSize="9" fontFamily="monospace">
              Mouse · Trackpad · Keyboard
            </text>
          </svg>
        </section>
      </div>

      {/* 3. Trackpad Gestures Reference */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 shadow-xl sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Trackpad Gestures</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Default mode on touch screens. Toggle anytime to Direct Touch from the stream pill.
            </p>
          </div>
          <span className="rounded-full border border-zinc-700 bg-zinc-800/80 px-2.5 py-0.5 text-[11px] font-medium text-zinc-300">
            No virtual gamepads
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {GESTURES.map((g) => {
            const Icon = g.icon;
            return (
              <div
                key={g.title}
                className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5"
              >
                <div className="flex items-center justify-between">
                  <Icon className="h-4 w-4 text-emerald-400" />
                  <span className="rounded-md bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                    {g.badge}
                  </span>
                </div>
                <p className="mt-3 text-xs font-semibold text-zinc-100">{g.title}</p>
                <p className="mt-1 text-[11px] leading-snug text-zinc-400">{g.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. Security & PWA Installation */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 shadow-xl sm:p-6">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Security &amp; System Footprint</h2>
          </div>
          <ul className="mt-4 space-y-2.5 text-xs text-zinc-300">
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>Double-encrypted transport via Tailscale (WireGuard) and WebRTC (DTLS/SRTP).</span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>Zero open router ports or third-party cloud relays.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>Runs strictly in user-space with chmod 600 config &amp; portal tokens.</span>
            </li>
          </ul>
        </section>

        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/75 p-5 shadow-xl sm:p-6">
          <div className="flex items-center gap-2">
            <Download className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Install as App (PWA)</h2>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-zinc-400">
            {isStandalonePwa
              ? 'You are running Remote Desktop in standalone app mode with cached assets and full-screen launching.'
              : 'Add Remote Desktop to your home screen or dock for an instant full-screen app experience.'}
          </p>
          <ul className="mt-3 space-y-1.5 text-[11px] text-zinc-300">
            <li>
              <strong className="text-zinc-100">iPhone / iPad (Safari):</strong> Tap{' '}
              <em>Share</em> → <em>Add to Home Screen</em>.
            </li>
            <li>
              <strong className="text-zinc-100">Desktop (Chrome / Edge):</strong> Click the install
              icon in the address bar.
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
