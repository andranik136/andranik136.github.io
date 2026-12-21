import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Eye,
  Gauge,
  Hand,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Monitor,
  MousePointer2,
  Plus,
  PowerOff,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  ApiError,
  applyDisplayPreset,
  fetchDisplayPresets,
  setHostAudioMute,
  switchSession,
} from '../api';
import { QualityDial } from './QualityDial';
import type {
  DisplayPresetId,
  DisplayPresetsResponse,
  SessionMode,
  StreamProfile,
  StreamProfileId,
} from '../types';

interface StreamViewerProps {
  profile: StreamProfile;
  profiles: StreamProfile[];
  encoder: string;
  activeSession: SessionMode;
  readOnly?: boolean;
  shareToken?: string | null;
  initialHostMuted?: boolean;
  onProfileChange: (profileId: StreamProfileId) => void;
  onSessionSwitched: (session: SessionMode) => void;
  onDisconnect: () => void;
}

interface LiveStats {
  fps: number | null;
  mbps: number | null;
  rttMs: number | null;
  codec: string;
  width: number | null;
  height: number | null;
}

const AUTO_COLLAPSE_MS = 3200;
const TRACKPAD_PREFS_KEY = 'remoteDesktop:trackpadPrefs';
const TRACKPAD_SENSITIVITY_MIN = 0.5;
const TRACKPAD_SENSITIVITY_MAX = 3.5;
const DEFAULT_TRACKPAD_PREFS: TrackpadPrefs = {
  sensitivity: 1.5,
  acceleration: true,
};
const TRACKPAD_SCROLL_SENSITIVITY = 0.25;
const TRACKPAD_MOVE_THRESHOLD_PX = 4;
const SINGLE_TAP_MAX_MS = 260;
const TWO_FINGER_TAP_MAX_MS = 300;
const TAP_DRAG_WINDOW_MS = 280;
const ZOOM_MIN = 1.0;
const ZOOM_MAX = 4.0;
const TWO_FINGER_DECIDE_PX = 12;

type TouchInteractionMode = 'trackpad' | 'direct';
type TwoFingerMode = 'undecided' | 'pinch' | 'scroll';

interface ViewTransform {
  zoom: number;
  panX: number;
  panY: number;
}

const DEFAULT_VIEW_TRANSFORM: ViewTransform = { zoom: 1, panX: 0, panY: 0 };

interface TrackpadPrefs {
  sensitivity: number;
  acceleration: boolean;
}

function clampSensitivity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TRACKPAD_PREFS.sensitivity;
  const clamped = Math.min(TRACKPAD_SENSITIVITY_MAX, Math.max(TRACKPAD_SENSITIVITY_MIN, value));
  return Math.round(clamped * 10) / 10;
}

function loadTrackpadPrefs(): TrackpadPrefs {
  try {
    const raw = window.localStorage.getItem(TRACKPAD_PREFS_KEY);
    if (!raw) return DEFAULT_TRACKPAD_PREFS;
    const parsed = JSON.parse(raw) as Partial<TrackpadPrefs>;
    return {
      sensitivity: clampSensitivity(
        typeof parsed.sensitivity === 'number'
          ? parsed.sensitivity
          : DEFAULT_TRACKPAD_PREFS.sensitivity,
      ),
      acceleration:
        typeof parsed.acceleration === 'boolean'
          ? parsed.acceleration
          : DEFAULT_TRACKPAD_PREFS.acceleration,
    };
  } catch {
    return DEFAULT_TRACKPAD_PREFS;
  }
}

interface TrackpadGestureState {
  maxFingers: number;
  moved: boolean;
  startTime: number;
  lastTapTime: number;
  dragLockActive: boolean;
  twoFingerMode: TwoFingerMode;
  pinchStartDist: number;
  pinchStartMidX: number;
  pinchStartMidY: number;
  pinchStartZoom: number;
  pinchStartPanX: number;
  pinchStartPanY: number;
}

function getNormalizedVideoCoords(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = video.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  const vw = video.videoWidth || rect.width;
  const vh = video.videoHeight || rect.height;
  const videoAspect = vw / vh;
  const rectAspect = rect.width / rect.height;

  let drawW = rect.width;
  let drawH = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (videoAspect > rectAspect) {
    drawH = rect.width / videoAspect;
    offsetY = (rect.height - drawH) / 2;
  } else {
    drawW = rect.height * videoAspect;
    offsetX = (rect.width - drawW) / 2;
  }

  const x = (clientX - rect.left - offsetX) / drawW;
  const y = (clientY - rect.top - offsetY) / drawH;
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
  }
  return { x, y };
}

export function StreamViewer({
  profile,
  profiles,
  encoder,
  activeSession,
  readOnly = false,
  shareToken = null,
  initialHostMuted,
  onProfileChange,
  onSessionSwitched,
  onDisconnect,
}: StreamViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const keyboardInputRef = useRef<HTMLInputElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const prevBytesRef = useRef<{ bytes: number; ts: number } | null>(null);

  const [connectionState, setConnectionState] = useState<'connecting' | 'streaming' | 'error'>(
    'connecting',
  );
  const [connectAttempt, setConnectAttempt] = useState(0);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState(
    readOnly ? 'Joining live screen share…' : 'Connecting to Bazzite host…',
  );
  const [activeEncoder, setActiveEncoder] = useState(encoder);
  const [localMuted, setLocalMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [hostMuted, setHostMuted] = useState<boolean>(initialHostMuted ?? !readOnly);
  const [hostMuteBusy, setHostMuteBusy] = useState(false);
  const [hasAudio, setHasAudio] = useState(true);
  const [viewerCount, setViewerCount] = useState(0);
  const [liveStats, setLiveStats] = useState<LiveStats>({
    fps: null,
    mbps: null,
    rttMs: null,
    codec: 'H.264',
    width: null,
    height: null,
  });

  const [toolbarExpanded, setToolbarExpanded] = useState(true);
  const [toolbarPinned, setToolbarPinned] = useState(false);
  const [touchMode, setTouchMode] = useState<TouchInteractionMode>('trackpad');
  const [trackpadPrefs, setTrackpadPrefs] = useState<TrackpadPrefs>(loadTrackpadPrefs);
  const [showPointerSettings, setShowPointerSettings] = useState(false);
  const [showQualityDial, setShowQualityDial] = useState(false);
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [switchingSession, setSwitchingSession] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'error' } | null>(null);
  const [viewTransform, setViewTransform] = useState<ViewTransform>(DEFAULT_VIEW_TRANSFORM);
  const viewTransformRef = useRef<ViewTransform>(DEFAULT_VIEW_TRANSFORM);
  const [displayInfo, setDisplayInfo] = useState<DisplayPresetsResponse | null>(null);
  const [displayBusy, setDisplayBusy] = useState<DisplayPresetId | 'restore' | null>(null);

  const activeTouchesRef = useRef<
    Map<number, { x: number; y: number; startX: number; startY: number; time: number }>
  >(new Map());
  const gestureRef = useRef<TrackpadGestureState>({
    maxFingers: 0,
    moved: false,
    startTime: 0,
    lastTapTime: 0,
    dragLockActive: false,
    twoFingerMode: 'undecided',
    pinchStartDist: 0,
    pinchStartMidX: 0,
    pinchStartMidY: 0,
    pinchStartZoom: 1,
    pinchStartPanX: 0,
    pinchStartPanY: 0,
  });

  const clampTransform = useCallback((zoom: number, panX: number, panY: number): ViewTransform => {
    const clampedZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
    if (clampedZoom <= 1.03) {
      return DEFAULT_VIEW_TRANSFORM;
    }
    const rect = containerRef.current?.getBoundingClientRect();
    const maxPanX = rect ? (rect.width * (clampedZoom - 1)) / 2 : 0;
    const maxPanY = rect ? (rect.height * (clampedZoom - 1)) / 2 : 0;
    return {
      zoom: Math.round(clampedZoom * 100) / 100,
      panX: Math.max(-maxPanX, Math.min(maxPanX, panX)),
      panY: Math.max(-maxPanY, Math.min(maxPanY, panY)),
    };
  }, []);

  const updateTransform = useCallback((next: ViewTransform) => {
    viewTransformRef.current = next;
    setViewTransform(next);
  }, []);

  const resetZoom = useCallback(() => {
    updateTransform(DEFAULT_VIEW_TRANSFORM);
  }, [updateTransform]);

  const adjustZoom = useCallback(
    (delta: number) => {
      const curr = viewTransformRef.current;
      const nextZoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, curr.zoom + delta)) * 10) / 10;
      const scaleRatio = curr.zoom > 0 ? nextZoom / curr.zoom : 1;
      updateTransform(clampTransform(nextZoom, curr.panX * scaleRatio, curr.panY * scaleRatio));
    },
    [clampTransform, updateTransform],
  );

  // Load host display aspect-ratio presets once per viewer session.
  useEffect(() => {
    const controller = new AbortController();
    void fetchDisplayPresets(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setDisplayInfo(data);
        }
      })
      .catch(() => {
        // Ignore silently if unavailable.
      });
    return () => controller.abort();
  }, []);

  const handleSelectDisplayPreset = async (presetId: DisplayPresetId) => {
    if (displayBusy) return;
    setDisplayBusy(presetId);
    clearHideTimer();
    try {
      const updated = await applyDisplayPreset({ preset: presetId });
      setDisplayInfo(updated);
      resetZoom();
      const matched = updated.presets.find((p) => p.id === presetId);
      showToast(
        matched
          ? `Host display set to ${matched.label} (${matched.width}×${matched.height})`
          : `Host display updated.`,
      );
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to change host display.', 'error');
    } finally {
      setDisplayBusy(null);
    }
  };

  const handleToggleAutoRestore = async () => {
    if (!displayInfo || displayBusy) return;
    setDisplayBusy('restore');
    clearHideTimer();
    try {
      const updated = await applyDisplayPreset({ auto_restore: !displayInfo.auto_restore });
      setDisplayInfo(updated);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to update restore setting.', 'error');
    } finally {
      setDisplayBusy(null);
    }
  };

const isQualityTier = profile.id === 'quality';
  const tierFpsLabel = isQualityTier
    ? profile.fps > 60
      ? `${profile.fps} FPS`
      : '60+ FPS'
    : `${profile.fps} FPS`;
  const tierBitrateLabel = isQualityTier ? 'Max Mbps' : `${profile.bitrate_mbps} Mbps`;

  const sendInput = useCallback(
    (payload: Record<string, unknown>) => {
      if (readOnly) return;
      const dc = dcRef.current;
      if (dc && dc.readyState === 'open') {
        try {
          dc.send(JSON.stringify(payload));
          return;
        } catch {
          // Fall through to WebSocket.
        }
      }
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', ...payload }));
      }
    },
    [readOnly],
  );

  // Connect WebSocket signaling + native RTCPeerConnection (re-runnable via connectAttempt).
  useEffect(() => {
    setConnectionState('connecting');
    setErrorCode(null);
    setStatusMessage(
      readOnly ? 'Joining live screen share…' : 'Connecting to host…',
    );
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({
      profile: profile.id,
      mode: readOnly ? 'watch' : 'control',
    });
    if (readOnly && shareToken) {
      params.set('token', shareToken);
    }
    const wsUrl = `${wsProto}//${window.location.host}/api/v1/stream/ws?${params.toString()}`;

    mediaStreamRef.current = new MediaStream();
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    pcRef.current = pc;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    pc.ontrack = (event) => {
      const video = videoRef.current;
      if (!video) return;
      let stream = mediaStreamRef.current;
      if (!stream) {
        stream = new MediaStream();
        mediaStreamRef.current = stream;
      }
      if (!stream.getTracks().some((t) => t.id === event.track.id)) {
        stream.addTrack(event.track);
      }
      if (video.srcObject !== stream) {
        video.srcObject = stream;
      }
      void video.play().catch(() => {
        // Browsers often block unmuted autoplay before a user gesture.
        video.muted = true;
        setLocalMuted(true);
        setAutoplayBlocked(true);
        void video.play().catch(() => {
          // Ignore second rejection.
        });
      });
      setConnectionState('streaming');
      setStatusMessage('');
      video.focus();
    };

    pc.ondatachannel = (event) => {
      if (!readOnly) {
        dcRef.current = event.channel;
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'ice',
            candidate: event.candidate.candidate,
            sdpMLineIndex: event.candidate.sdpMLineIndex ?? 0,
          }),
        );
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setConnectionState('streaming');
        setErrorCode(null);
      } else if (pc.connectionState === 'failed') {
        setConnectionState('error');
        setErrorCode('webrtc_failed');
        setStatusMessage('WebRTC connection failed. Check that both devices can reach each other over Tailscale or the same Wi-Fi.');
      }
    };

    ws.onmessage = async (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.type === 'status' && typeof msg.message === 'string') {
        setStatusMessage(msg.message);
      } else if (msg.type === 'viewers' && typeof msg.count === 'number') {
        setViewerCount(msg.count);
      } else if (msg.type === 'profile_applied' && typeof msg.profile === 'string') {
        setSwitchingProfile(false);
        const applied = profiles.find((p) => p.id === msg.profile);
        if (applied) {
          const fpsTxt =
            applied.id === 'quality'
              ? applied.fps > 60
                ? `${applied.fps} FPS`
                : '60+ FPS'
              : `${applied.fps} FPS`;
          const dimTxt =
            typeof msg.width === 'number' && typeof msg.height === 'number'
              ? `${msg.width}×${msg.height}`
              : applied.resolution_label;
          showToast(`${applied.label} active · ${dimTxt} · ${fpsTxt}`);
        }
      } else if (msg.type === 'error' && typeof msg.message === 'string') {
        setConnectionState('error');
        setErrorCode(typeof msg.code === 'string' ? msg.code : null);
        setStatusMessage(msg.message);
      } else if (msg.type === 'offer' && typeof msg.sdp === 'string') {
        if (typeof msg.encoder === 'string') {
          setActiveEncoder(msg.encoder);
        }
        if (typeof msg.has_audio === 'boolean') {
          setHasAudio(msg.has_audio);
        }
        try {
          await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (ws.readyState === WebSocket.OPEN && answer.sdp) {
            ws.send(JSON.stringify({ type: 'answer', sdp: answer.sdp }));
          }
        } catch (err) {
          setConnectionState('error');
          setStatusMessage(err instanceof Error ? err.message : 'SDP negotiation failed.');
        }
      } else if (msg.type === 'ice' && typeof msg.candidate === 'string') {
        try {
          await pc.addIceCandidate({
            candidate: msg.candidate,
            sdpMLineIndex: Number(msg.sdpMLineIndex ?? 0),
          });
        } catch {
          // Ignore late ICE candidate errors.
        }
      }
    };

    ws.onerror = () => {
      setConnectionState('error');
      setErrorCode((prev) => prev ?? 'ws_error');
      setStatusMessage(
        window.location.protocol === 'https:' && window.location.port === '8788'
          ? 'Could not open encrypted Local HTTPS stream. Trust the Local Certificate (.crt) on this device or switch to Local HTTP (port 8789).'
          : 'Signaling WebSocket error. Confirm the host service is running and reachable.',
      );
    };

    ws.onclose = (event) => {
      if (event.code === 4401) {
        setConnectionState('error');
        setErrorCode('lan_auth_required');
        setStatusMessage('Your Local Wi-Fi session expired or the PIN was rotated. Go back and enter the current PIN or scan the QR code.');
        return;
      }
      setConnectionState((prev) => (prev === 'error' ? prev : 'error'));
      setStatusMessage((prev) => prev || 'Stream disconnected.');
    };

    return () => {
      dcRef.current = null;
      wsRef.current = null;
      pcRef.current = null;
      try {
        ws.close();
      } catch {
        // Ignore.
      }
      try {
        pc.close();
      } catch {
        // Ignore.
      }
    };
    // Intentionally reconnect only when connectAttempt increments; profile switches send live WS updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectAttempt]);

  // Poll real WebRTC stats when the stats pill is enabled.
  useEffect(() => {
    if (!showStats) return;
    prevBytesRef.current = null;
    const timer = window.setInterval(() => {
      const pc = pcRef.current;
      if (!pc) return;
      void pc.getStats().then((report) => {
        let fps: number | null = null;
        let mbps: number | null = null;
        let rttMs: number | null = null;
        let codec = 'H.264';

        report.forEach((stat) => {
          if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
            if (typeof stat.framesPerSecond === 'number') {
              fps = Math.round(stat.framesPerSecond);
            }
            if (typeof stat.bytesReceived === 'number') {
              const now = typeof stat.timestamp === 'number' ? stat.timestamp : performance.now();
              const prev = prevBytesRef.current;
              if (prev && now > prev.ts) {
                const bitsPerSec = ((stat.bytesReceived - prev.bytes) * 8 * 1000) / (now - prev.ts);
                mbps = Math.max(0, Math.round((bitsPerSec / 1_000_000) * 10) / 10);
              }
              prevBytesRef.current = { bytes: stat.bytesReceived, ts: now };
            }
          } else if (
            stat.type === 'candidate-pair' &&
            stat.state === 'succeeded' &&
            typeof stat.currentRoundTripTime === 'number'
          ) {
            rttMs = Math.round(stat.currentRoundTripTime * 1000);
          } else if (stat.type === 'codec' && typeof stat.mimeType === 'string') {
            if (stat.mimeType.toLowerCase().startsWith('video/')) {
              codec = stat.mimeType.split('/')[1]?.toUpperCase() || 'H.264';
            }
          }
        });

        const videoEl = videoRef.current;
        const width = videoEl && videoEl.videoWidth > 0 ? videoEl.videoWidth : null;
        const height = videoEl && videoEl.videoHeight > 0 ? videoEl.videoHeight : null;
        setLiveStats({ fps, mbps, rttMs, codec, width, height });
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [showStats]);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleCollapse = useCallback(() => {
    clearHideTimer();
    if (toolbarPinned || showPointerSettings || showQualityDial) return;
    hideTimerRef.current = window.setTimeout(() => {
      setToolbarExpanded(false);
      setShowPointerSettings(false);
      setShowQualityDial(false);
    }, AUTO_COLLAPSE_MS);
  }, [clearHideTimer, toolbarPinned, showPointerSettings, showQualityDial]);

  const revealToolbar = useCallback(() => {
    setToolbarExpanded(true);
    scheduleCollapse();
  }, [scheduleCollapse]);

  const showToast = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(TRACKPAD_PREFS_KEY, JSON.stringify(trackpadPrefs));
    } catch {
      // Ignore storage quota or privacy errors.
    }
  }, [trackpadPrefs]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    scheduleCollapse();
    return clearHideTimer;
  }, [scheduleCollapse, clearHideTimer]);

  useEffect(() => {
    const releaseAll = () => {
      sendInput({ kind: 'release_all' });
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        releaseAll();
      }
    };
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      releaseAll();
    };
  }, [sendInput]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // Keep pointer auto-reveal restricted to the dedicated top-edge strip so hovering/tapping
  // collapsed dock buttons (Keyboard, Reset Zoom) never expands the toolbar under the cursor.

  // Input event handlers: Trackpad gestures (default) or Direct Touch on touch screens;
  // 2-finger pinch zooms (1x-4x) & pans in BOTH modes, while 2-finger drag at 1x scrolls in Trackpad mode.
  // Desktop mouse/pen always uses direct normalized coordinates (zero virtual gamepads).
  const handlePointerMove = (event: ReactPointerEvent<HTMLVideoElement>) => {
    const video = videoRef.current;
    if (!video) return;

    if (event.pointerType === 'touch') {
      const touches = activeTouchesRef.current;
      const prev = touches.get(event.pointerId);
      if (prev) {
        const now = performance.now();
        const dx = event.clientX - prev.x;
        const dy = event.clientY - prev.y;
        const dt = Math.max(4, Math.min(80, now - prev.time));
        touches.set(event.pointerId, { ...prev, x: event.clientX, y: event.clientY, time: now });

        const gesture = gestureRef.current;
        if (touches.size === 2) {
          const pts = Array.from(touches.values());
          const p0 = pts[0];
          const p1 = pts[1];
          const currDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
          const currMidX = (p0.x + p1.x) / 2;
          const currMidY = (p0.y + p1.y) / 2;
          const distDelta = Math.abs(currDist - gesture.pinchStartDist);
          const midDelta = Math.hypot(
            currMidX - gesture.pinchStartMidX,
            currMidY - gesture.pinchStartMidY,
          );

          if (gesture.twoFingerMode === 'undecided') {
            if (
              distDelta >= TWO_FINGER_DECIDE_PX &&
              (distDelta > midDelta * 0.65 ||
                gesture.pinchStartZoom > 1.02 ||
                touchMode === 'direct')
            ) {
              gesture.twoFingerMode = 'pinch';
              gesture.moved = true;
            } else if (midDelta >= TWO_FINGER_DECIDE_PX) {
              gesture.twoFingerMode =
                gesture.pinchStartZoom > 1.02 || touchMode === 'direct' ? 'pinch' : 'scroll';
              gesture.moved = true;
            }
          }

          if (gesture.twoFingerMode === 'pinch') {
            const containerRect = containerRef.current?.getBoundingClientRect();
            const centerX = containerRect ? containerRect.left + containerRect.width / 2 : 0;
            const centerY = containerRect ? containerRect.top + containerRect.height / 2 : 0;
            const startZoom = gesture.pinchStartZoom;
            const rawZoom = startZoom * (currDist / Math.max(1, gesture.pinchStartDist));
            const nextZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, rawZoom));
            const ratio = nextZoom / Math.max(0.01, startZoom);
            const anchorX = gesture.pinchStartMidX - centerX;
            const anchorY = gesture.pinchStartMidY - centerY;
            const nextPanX =
              currMidX - centerX - (anchorX - gesture.pinchStartPanX) * ratio;
            const nextPanY =
              currMidY - centerY - (anchorY - gesture.pinchStartPanY) * ratio;
            updateTransform(clampTransform(nextZoom, nextPanX, nextPanY));
            return;
          }

          if (gesture.twoFingerMode === 'scroll') {
            if (dx !== 0 || dy !== 0) {
              // Divide by 2 so both pointers' move events average to natural 2-finger scroll.
              sendInput({
                kind: 'wheel',
                dx: -dx * TRACKPAD_SCROLL_SENSITIVITY * 0.5,
                dy: -dy * TRACKPAD_SCROLL_SENSITIVITY * 0.5,
              });
            }
            return;
          }
          return;
        }

        if (touchMode === 'trackpad' && touches.size === 1) {
          const totalDist = Math.hypot(event.clientX - prev.startX, event.clientY - prev.startY);
          if (totalDist > TRACKPAD_MOVE_THRESHOLD_PX) {
            gesture.moved = true;
          }
          if (gesture.moved && (dx !== 0 || dy !== 0)) {
            const speed = Math.hypot(dx, dy) / dt;
            const accelGain = trackpadPrefs.acceleration
              ? 0.75 + Math.min(2.6, Math.pow(speed, 1.25) * 1.45)
              : 1.0;
            const scale = trackpadPrefs.sensitivity * accelGain;
            sendInput({
              kind: 'move_rel',
              dx: dx * scale,
              dy: dy * scale,
            });
          }
          return;
        }
      }
    }

    const coords = getNormalizedVideoCoords(video, event.clientX, event.clientY);
    if (coords) {
      sendInput({ kind: 'move', x: coords.x, y: coords.y });
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLVideoElement>) => {
    const video = videoRef.current;
    if (!video) return;
    video.focus();

    if (event.pointerType === 'touch') {
      try {
        video.setPointerCapture(event.pointerId);
      } catch {
        // Ignore if capture is unsupported.
      }
      const touches = activeTouchesRef.current;
      const gesture = gestureRef.current;
      const now = performance.now();

      if (touches.size === 0) {
        gesture.maxFingers = 1;
        gesture.moved = false;
        gesture.startTime = now;
        gesture.twoFingerMode = 'undecided';
        if (touchMode === 'trackpad' && now - gesture.lastTapTime <= TAP_DRAG_WINDOW_MS) {
          gesture.dragLockActive = true;
          sendInput({ kind: 'button', button: 0, pressed: true });
        } else {
          gesture.dragLockActive = false;
        }
      } else {
        gesture.maxFingers = Math.max(gesture.maxFingers, touches.size + 1);
        if (gesture.dragLockActive || touchMode === 'direct') {
          gesture.dragLockActive = false;
          sendInput({ kind: 'button', button: 0, pressed: false });
        }
      }

      touches.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
        startX: event.clientX,
        startY: event.clientY,
        time: now,
      });

      if (touches.size === 2) {
        const pts = Array.from(touches.values());
        const p0 = pts[0];
        const p1 = pts[1];
        gesture.twoFingerMode = 'undecided';
        gesture.pinchStartDist = Math.max(1, Math.hypot(p1.x - p0.x, p1.y - p0.y));
        gesture.pinchStartMidX = (p0.x + p1.x) / 2;
        gesture.pinchStartMidY = (p0.y + p1.y) / 2;
        gesture.pinchStartZoom = viewTransformRef.current.zoom;
        gesture.pinchStartPanX = viewTransformRef.current.panX;
        gesture.pinchStartPanY = viewTransformRef.current.panY;
        return;
      }

      if (touchMode === 'trackpad') {
        return;
      }
    }

    const coords = getNormalizedVideoCoords(video, event.clientX, event.clientY);
    if (coords) {
      sendInput({ kind: 'move', x: coords.x, y: coords.y });
    }
    sendInput({ kind: 'button', button: event.button, pressed: true });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLVideoElement>) => {
    if (event.pointerType === 'touch') {
      const touches = activeTouchesRef.current;
      const gesture = gestureRef.current;
      touches.delete(event.pointerId);

      if (touches.size < 2 && gesture.twoFingerMode === 'pinch') {
        if (viewTransformRef.current.zoom < 1.06) {
          resetZoom();
        }
      }

      if (touches.size === 0) {
        const elapsed = performance.now() - gesture.startTime;
        if (touchMode === 'trackpad') {
          if (gesture.dragLockActive) {
            gesture.dragLockActive = false;
            gesture.lastTapTime = 0;
            sendInput({ kind: 'button', button: 0, pressed: false });
          } else if (
            gesture.twoFingerMode === 'undecided' &&
            !gesture.moved &&
            gesture.maxFingers === 1 &&
            elapsed < SINGLE_TAP_MAX_MS
          ) {
            gesture.lastTapTime = performance.now();
            sendInput({ kind: 'button', button: 0, pressed: true });
            sendInput({ kind: 'button', button: 0, pressed: false });
          } else if (
            gesture.twoFingerMode === 'undecided' &&
            !gesture.moved &&
            gesture.maxFingers === 2 &&
            elapsed < TWO_FINGER_TAP_MAX_MS
          ) {
            gesture.lastTapTime = 0;
            sendInput({ kind: 'button', button: 2, pressed: true });
            sendInput({ kind: 'button', button: 2, pressed: false });
          }
        } else {
          sendInput({ kind: 'button', button: event.button, pressed: false });
        }
        gesture.maxFingers = 0;
        gesture.moved = false;
        gesture.twoFingerMode = 'undecided';
      } else if (touches.size < 2) {
        gesture.twoFingerMode = 'undecided';
      }
      return;
    }

    sendInput({ kind: 'button', button: event.button, pressed: false });
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLVideoElement>) => {
    if (event.pointerType === 'touch') {
      activeTouchesRef.current.delete(event.pointerId);
      const gesture = gestureRef.current;
      if (activeTouchesRef.current.size < 2 && gesture.twoFingerMode === 'pinch') {
        if (viewTransformRef.current.zoom < 1.06) {
          resetZoom();
        }
        gesture.twoFingerMode = 'undecided';
      }
      if (activeTouchesRef.current.size === 0) {
        if (gesture.dragLockActive) {
          gesture.dragLockActive = false;
          sendInput({ kind: 'button', button: 0, pressed: false });
        }
        gesture.maxFingers = 0;
        gesture.moved = false;
        gesture.twoFingerMode = 'undecided';
      }
    }
  };

  const handleToggleTouchMode = () => {
    if (gestureRef.current.dragLockActive) {
      gestureRef.current.dragLockActive = false;
      sendInput({ kind: 'button', button: 0, pressed: false });
    }
    activeTouchesRef.current.clear();
    const next: TouchInteractionMode = touchMode === 'trackpad' ? 'direct' : 'trackpad';
    setTouchMode(next);
    revealToolbar();
    showToast(
      next === 'trackpad'
        ? 'Trackpad mode (1-finger move/tap, 2-finger scroll/right-click)'
        : 'Direct touch mode (tap where you want to click)',
    );
  };

  const handleWheel = (event: ReactWheelEvent<HTMLVideoElement>) => {
    event.preventDefault();
    sendInput({ kind: 'wheel', dx: event.deltaX * 0.1, dy: event.deltaY * 0.1 });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLVideoElement>) => {
    if (event.key === 'F11') return;
    event.preventDefault();
    if (event.key === 'CapsLock' || event.code === 'CapsLock') {
      if (!event.repeat) {
        sendInput({ kind: 'key_tap', key: 'CapsLock', code: 'CapsLock' });
      }
      return;
    }
    if (
      event.repeat &&
      (event.key === 'Shift' ||
        event.key === 'Control' ||
        event.key === 'Alt' ||
        event.key === 'Meta')
    ) {
      return;
    }
    sendInput({ kind: 'key', key: event.key, code: event.code, pressed: true });
  };

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLVideoElement>) => {
    if (event.key === 'F11') return;
    event.preventDefault();
    if (event.key === 'CapsLock' || event.code === 'CapsLock') {
      return;
    }
    sendInput({ kind: 'key', key: event.key, code: event.code, pressed: false });
  };

  // Toggle native iOS / mobile virtual keyboard synchronously inside the click gesture.
  const handleToggleKeyboard = () => {
    const input = keyboardInputRef.current;
    if (!input) return;
    if (keyboardOpen) {
      input.blur();
      setKeyboardOpen(false);
    } else {
      input.value = '';
      input.focus({ preventScroll: true });
      setKeyboardOpen(true);
    }
    clearHideTimer();
  };

  const SPECIAL_MOBILE_KEYS = new Set([
    'Enter',
    'Backspace',
    'Tab',
    'Escape',
    'Delete',
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Home',
    'End',
  ]);

  const handleMobileKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (SPECIAL_MOBILE_KEYS.has(event.key)) {
      event.preventDefault();
      sendInput({ kind: 'key_tap', key: event.key, code: event.code });
    }
  };

  const handleMobileBeforeInput = (event: FormEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as InputEvent;
    if (native.inputType === 'deleteContentBackward' && event.currentTarget.value === '') {
      sendInput({ kind: 'key_tap', key: 'Backspace', code: 'Backspace' });
    } else if (native.inputType === 'insertLineBreak') {
      sendInput({ kind: 'key_tap', key: 'Enter', code: 'Enter' });
    }
  };

  const handleMobileInput = (event: FormEvent<HTMLInputElement>) => {
    const text = event.currentTarget.value;
    if (!text) return;
    for (const ch of text) {
      if (ch === '\n' || ch === '\r') {
        sendInput({ kind: 'key_tap', key: 'Enter', code: 'Enter' });
      } else {
        sendInput({ kind: 'key_tap', key: ch, code: '' });
      }
    }
    event.currentTarget.value = '';
  };

  const handleToggleLocalMute = () => {
    const video = videoRef.current;
    setLocalMuted((prev) => {
      const next = !prev;
      if (video) {
        video.muted = next;
        if (!next) {
          void video.play().catch(() => {
            // Ignore.
          });
        }
      }
      if (!next) {
        setAutoplayBlocked(false);
      }
      return next;
    });
    if (toolbarExpanded) {
      revealToolbar();
    }
  };

  const handleToggleHostMute = async () => {
    if (readOnly || hostMuteBusy) return;
    setHostMuteBusy(true);
    clearHideTimer();
    try {
      const res = await setHostAudioMute({ muted: !hostMuted });
      setHostMuted(res.host_muted);
      showToast(res.host_muted ? 'Host speakers muted (audio routed to you)' : 'Host speakers unmuted');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to toggle host audio.', 'error');
    } finally {
      setHostMuteBusy(false);
    }
  };

  const handleSelectProfile = (targetId: StreamProfileId) => {
    if (readOnly || targetId === profile.id) return;
    const nextProfile = profiles.find((item) => item.id === targetId);
    onProfileChange(targetId);
    setSwitchingProfile(true);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'profile', profile: targetId }));
    } else {
      setSwitchingProfile(false);
    }
    window.setTimeout(() => setSwitchingProfile(false), 4500);
    clearHideTimer();
    if (nextProfile) {
      const fpsText =
        nextProfile.id === 'quality'
          ? nextProfile.fps > 60
            ? `${nextProfile.fps} FPS`
            : '60+ FPS'
          : `${nextProfile.fps} FPS`;
      showToast(`Switching to ${nextProfile.label} (${nextProfile.resolution_label} · ${fpsText})…`);
    }
  };

  const handleToggleProfile = () => {
    if (readOnly) return;
    setShowQualityDial((prev) => {
      const next = !prev;
      if (next) {
        setShowPointerSettings(false);
        clearHideTimer();
        setToolbarExpanded(true);
      }
      return next;
    });
  };

  const handleClipboardSync = async () => {
    revealToolbar();
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      showToast('Async clipboard API requires HTTPS in this browser.', 'error');
      return;
    }

    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        showToast('Clipboard is empty.');
        return;
      }
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'clipboard', text }));
        showToast(`Sent clipboard (${text.length} chars) to host.`);
      }
    } catch {
      showToast('Clipboard access denied by browser.', 'error');
    }
  };

  const handleSwitchSession = async () => {
    if (switchingSession) return;
    const target = activeSession === 'gamemode' ? 'plasma' : 'gamescope';
    setSwitchingSession(true);
    revealToolbar();
    try {
      const result = await switchSession(target);
      onSessionSwitched(result.active_session);
      showToast(`Switching to ${target === 'gamescope' ? 'Game Mode' : 'KDE Desktop'}…`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to switch host session.', 'error');
    } finally {
      setSwitchingSession(false);
    }
  };

  const handleToggleFullscreen = async () => {
    revealToolbar();
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      }
    } catch {
      showToast('Fullscreen unavailable in this browser.', 'error');
    }
  };

  const handleDisconnect = async () => {
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // Ignore.
      }
    }
    onDisconnect();
  };

  const encoderLabel = activeEncoder === 'unknown' ? 'AUTO' : activeEncoder.toUpperCase();

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 flex h-dvh flex-col bg-zinc-950 select-none"
    >
      {/* Hidden input used to summon the native iOS/mobile keyboard for remote typing.
          16px font size prevents iOS Safari auto-zoom on focus. */}
      <input
        ref={keyboardInputRef}
        type="text"
        inputMode="text"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="send"
        aria-label="Remote keyboard input"
        onFocus={() => setKeyboardOpen(true)}
        onBlur={() => setKeyboardOpen(false)}
        onKeyDown={handleMobileKeyDown}
        onBeforeInput={handleMobileBeforeInput}
        onInput={handleMobileInput}
        className="pointer-events-none fixed -left-[9999px] top-0 h-10 w-10 text-[16px] opacity-0"
      />

      {/* Top hover trigger strip for desktop mouse */}
      <div
        className="pointer-events-auto fixed inset-x-0 top-0 z-30 hidden h-4 sm:block"
        onPointerEnter={revealToolbar}
        aria-hidden="true"
      />

      {/* Auto-collapsing floating top pill toolbar — offset safely below iOS Dynamic Island */}
      <div
        className="safe-top-offset safe-px pointer-events-none fixed inset-x-0 z-40 flex flex-col items-center gap-2"
        onMouseEnter={() => {
          if (toolbarExpanded) {
            setToolbarPinned(true);
            clearHideTimer();
          }
        }}
        onMouseLeave={() => {
          setToolbarPinned(false);
          scheduleCollapse();
        }}
        onFocus={() => {
          if (toolbarExpanded) {
            setToolbarPinned(true);
            clearHideTimer();
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setToolbarPinned(false);
            scheduleCollapse();
          }
        }}
      >
        {toolbarExpanded ? (
          <nav
            aria-label="Stream controls"
            className="animate-pop-in pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-zinc-700/70 bg-zinc-900/95 px-2 py-1.5 shadow-2xl backdrop-blur-md sm:rounded-full"
          >
            {readOnly ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 ring-1 ring-amber-500/35">
                <Eye className="h-3.5 w-3.5" />
                <span>View Only</span>
                {viewerCount > 0 && (
                  <span className="ml-0.5 font-mono text-[11px] text-amber-200/90">
                    · {viewerCount}
                  </span>
                )}
              </span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleToggleProfile}
                  aria-expanded={showQualityDial}
                  title="Open Stream Quality Dial"
                  className={`btn-tactile inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
                    profile.id === 'quality'
                      ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/45 hover:bg-sky-500/30'
                      : profile.id === 'standard'
                        ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/45 hover:bg-emerald-500/30'
                        : 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/45 hover:bg-amber-500/30'
                  }`}
                >
                  {switchingProfile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : profile.id === 'quality' ? (
                    <Sparkles className="h-3.5 w-3.5" />
                  ) : profile.id === 'standard' ? (
                    <Monitor className="h-3.5 w-3.5" />
                  ) : (
                    <Gauge className="h-3.5 w-3.5" />
                  )}
                  <span>{profile.resolution_label}</span>
                  <span className="opacity-50">·</span>
                  <span>{tierFpsLabel}</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleKeyboard}
                  aria-pressed={keyboardOpen}
                  aria-label={keyboardOpen ? 'Hide keyboard' : 'Show keyboard'}
                  title={keyboardOpen ? 'Hide keyboard' : 'Show remote keyboard'}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium transition ${
                    keyboardOpen
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'bg-zinc-800/80 text-zinc-200 ring-1 ring-zinc-700/80 hover:bg-zinc-700'
                  }`}
                >
                  <Keyboard className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Keyboard</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleToggleLocalMute}
              aria-pressed={!localMuted}
              aria-label={localMuted ? 'Unmute audio' : 'Mute audio'}
              title={localMuted ? 'Unmute stream audio' : 'Mute stream audio'}
              className={`inline-flex items-center justify-center rounded-full p-1.5 text-xs font-medium transition ${
                localMuted
                  ? 'bg-zinc-800/80 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100'
                  : 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/35 hover:bg-emerald-500/25'
              }`}
            >
              {localMuted ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
            </button>

            <span className="mx-0.5 h-4 w-px bg-zinc-700/70" aria-hidden="true" />

            {!readOnly && (
              <>
                <button
                  type="button"
                  onClick={handleToggleTouchMode}
                  title={
                    touchMode === 'trackpad'
                      ? 'Switch to Direct Touch mode'
                      : 'Switch to Trackpad mode'
                  }
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800/80 hover:text-zinc-100"
                >
                  {touchMode === 'trackpad' ? (
                    <>
                      <MousePointer2 className="h-3.5 w-3.5 text-emerald-400" />
                      <span className="hidden sm:inline">Trackpad</span>
                    </>
                  ) : (
                    <>
                      <Hand className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Direct</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowPointerSettings((prev) => {
                      const next = !prev;
                      if (next) {
                        setShowQualityDial(false);
                        clearHideTimer();
                        setToolbarExpanded(true);
                      }
                      return next;
                    });
                  }}
                  aria-pressed={showPointerSettings}
                  aria-label="Cursor speed and acceleration"
                  title="Display, audio, zoom & cursor settings"
                  className={`inline-flex items-center justify-center rounded-full p-1.5 text-xs font-medium transition ${
                    showPointerSettings
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'text-zinc-300 hover:bg-zinc-800/80 hover:text-zinc-100'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setShowStats((prev) => !prev);
                revealToolbar();
              }}
              aria-pressed={showStats}
              title="Toggle live WebRTC stats"
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium transition ${
                showStats
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Stats</span>
            </button>

            {!readOnly && (
              <>
                <button
                  type="button"
                  onClick={() => void handleClipboardSync()}
                  title="Send local clipboard to host"
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800/80 hover:text-zinc-100"
                >
                  <Clipboard className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Clipboard</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleSwitchSession()}
                  disabled={switchingSession}
                  title={
                    activeSession === 'gamemode'
                      ? 'Switch host to KDE Desktop'
                      : 'Switch host to Game Mode'
                  }
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800/80 hover:text-zinc-100 disabled:opacity-50"
                >
                  {switchingSession ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden md:inline">
                    {activeSession === 'gamemode' ? 'KDE Desktop' : 'Game Mode'}
                  </span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void handleToggleFullscreen()}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className="inline-flex items-center justify-center rounded-full p-1.5 text-zinc-300 transition hover:bg-zinc-800/80 hover:text-zinc-100"
            >
              {isFullscreen ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>

            <span className="mx-0.5 h-4 w-px bg-zinc-700/70" aria-hidden="true" />

            <button
              type="button"
              onClick={() => void handleDisconnect()}
              title={readOnly ? 'Leave screen share' : 'Disconnect stream'}
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-500/20 hover:text-red-200"
            >
              <PowerOff className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{readOnly ? 'Leave' : 'Disconnect'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                clearHideTimer();
                setToolbarPinned(false);
                setShowPointerSettings(false);
                setShowQualityDial(false);
                setToolbarExpanded(false);
              }}
              aria-label="Collapse toolbar"
              title="Collapse toolbar"
              className="inline-flex items-center justify-center rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-800/80 hover:text-zinc-100"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
          </nav>
        ) : (
          <div className="animate-pop-in pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onClick={revealToolbar}
              aria-label="Show stream controls"
              className="btn-tactile inline-flex items-center gap-1.5 rounded-full border border-zinc-700/70 bg-zinc-900/90 px-3.5 py-1.5 text-xs font-medium text-zinc-200 shadow-lg backdrop-blur-md hover:bg-zinc-800 hover:text-zinc-50"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  profile.id === 'quality'
                    ? 'bg-sky-400'
                    : profile.id === 'standard'
                      ? 'bg-emerald-400'
                      : 'bg-amber-400'
                }`}
                aria-hidden="true"
              />
              <span>{liveStats.fps !== null ? `${liveStats.fps} FPS` : tierFpsLabel}</span>
              <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
            </button>

            {!readOnly && (
              <button
                type="button"
                onClick={handleToggleKeyboard}
                aria-pressed={keyboardOpen}
                aria-label={keyboardOpen ? 'Hide keyboard' : 'Show keyboard'}
                title={keyboardOpen ? 'Hide keyboard' : 'Show remote keyboard'}
                className={`inline-flex items-center justify-center rounded-full border p-1.5 shadow-lg backdrop-blur-md transition ${
                  keyboardOpen
                    ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-300'
                    : 'border-zinc-700/70 bg-zinc-900/90 text-zinc-200 hover:bg-zinc-800 hover:text-zinc-50'
                }`}
              >
                <Keyboard className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleToggleLocalMute}
              aria-pressed={!localMuted}
              aria-label={localMuted ? 'Unmute audio' : 'Mute audio'}
              title={localMuted ? 'Unmute stream audio' : 'Mute stream audio'}
              className={`inline-flex items-center justify-center rounded-full border p-1.5 shadow-lg backdrop-blur-md transition ${
                localMuted
                  ? 'border-zinc-700/70 bg-zinc-900/90 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
              }`}
            >
              {localMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>

            {viewTransform.zoom > 1.02 && (
              <button
                type="button"
                onClick={resetZoom}
                aria-label={`Reset zoom (${viewTransform.zoom.toFixed(1)}×)`}
                title="Reset zoom to 1×"
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 font-mono text-[11px] font-semibold tabular-nums text-emerald-300 shadow-lg backdrop-blur-md transition hover:bg-emerald-500/25"
              >
                <span>{viewTransform.zoom.toFixed(1)}×</span>
                <RotateCcw className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {autoplayBlocked && connectionState === 'streaming' && (
          <button
            type="button"
            onClick={handleToggleLocalMute}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 shadow-xl transition hover:bg-emerald-400"
          >
            <Volume2 className="h-3.5 w-3.5" />
            <span>Tap for Sound</span>
          </button>
        )}

        {!readOnly && toolbarExpanded && showQualityDial && (
          <div
            role="dialog"
            aria-label="Stream quality dial"
            className="animate-pop-in pointer-events-auto w-full max-w-sm rounded-3xl border border-zinc-700/70 bg-zinc-900/95 p-4 shadow-2xl backdrop-blur-md"
          >
            <QualityDial
              variant="compact"
              profiles={profiles}
              value={profile.id}
              switching={switchingProfile}
              onChange={handleSelectProfile}
            />
          </div>
        )}

        {!readOnly && toolbarExpanded && showPointerSettings && (
          <div
            role="group"
            aria-label="Display, zoom, and trackpad settings"
            className="animate-pop-in pointer-events-auto max-h-[75dvh] w-full max-w-sm overflow-y-auto rounded-2xl border border-zinc-700/70 bg-zinc-900/95 p-3.5 shadow-2xl backdrop-blur-md"
          >
            {/* Section 1: Host Screen Fit */}
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-100">Host Screen Fit</span>
                {displayInfo?.current_width && displayInfo?.current_height && (
                  <span className="font-mono text-[10px] tabular-nums text-zinc-400">
                    {displayInfo.current_width}×{displayInfo.current_height}
                  </span>
                )}
              </div>

              {displayInfo?.available && displayInfo.presets.length > 0 ? (
                <>
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    {displayInfo.presets.map((preset) => {
                      const isActive = displayInfo.active_preset === preset.id;
                      const isBusy = displayBusy === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={displayBusy !== null}
                          onClick={() => void handleSelectDisplayPreset(preset.id)}
                          aria-pressed={isActive}
                          className={`flex flex-col items-start rounded-xl border px-2.5 py-2 text-left transition disabled:opacity-60 ${
                            isActive
                              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                              : 'border-zinc-700/70 bg-zinc-950/60 text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800/80'
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1">
                            <span className="text-[11px] font-semibold">{preset.label}</span>
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
                            ) : (
                              <span
                                className={`font-mono text-[10px] ${
                                  isActive ? 'text-emerald-300' : 'text-zinc-500'
                                }`}
                              >
                                {preset.aspect_label}
                              </span>
                            )}
                          </div>
                          <span className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-400">
                            {preset.width}×{preset.height}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-2.5 flex items-center justify-between gap-3">
                    <span className="text-[11px] text-zinc-300">Restore on disconnect</span>
                    <button
                      type="button"
                      disabled={displayBusy !== null}
                      aria-pressed={displayInfo.auto_restore}
                      onClick={() => void handleToggleAutoRestore()}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-60 ${
                        displayInfo.auto_restore
                          ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30'
                          : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-700 hover:text-zinc-200'
                      }`}
                    >
                      {displayInfo.auto_restore ? 'On' : 'Off'}
                    </button>
                  </div>
                </>
              ) : (
                <p className="mt-1.5 text-[11px] text-zinc-500">
                  {displayInfo === null
                    ? 'Checking host display presets…'
                    : 'Host display presets unavailable on this session.'}
                </p>
              )}
            </div>

            {/* Section 2: Zoom */}
            <div className="mt-3 border-t border-zinc-800 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-100">Zoom</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Zoom out"
                    disabled={viewTransform.zoom <= ZOOM_MIN + 0.01}
                    onClick={() => adjustZoom(-0.5)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-zinc-700 bg-zinc-800 text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                  <span className="w-10 text-center font-mono text-xs font-semibold tabular-nums text-emerald-300">
                    {viewTransform.zoom.toFixed(1)}×
                  </span>
                  <button
                    type="button"
                    aria-label="Zoom in"
                    disabled={viewTransform.zoom >= ZOOM_MAX - 0.01}
                    onClick={() => adjustZoom(0.5)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-zinc-700 bg-zinc-800 text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                  {viewTransform.zoom > 1.02 && (
                    <button
                      type="button"
                      onClick={resetZoom}
                      className="rounded-full border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-700"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
              <p className="mt-1 text-[10px] text-zinc-500">Pinch with 2 fingers to zoom &amp; pan</p>
            </div>

            {/* Section 3: Trackpad Cursor */}
            <div className="mt-3 border-t border-zinc-800 pt-3">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="trackpad-sensitivity-slider"
                  className="text-xs font-semibold text-zinc-100"
                >
                  Trackpad Sensitivity
                </label>
                <span className="font-mono text-xs font-semibold tabular-nums text-emerald-300">
                  {trackpadPrefs.sensitivity.toFixed(1)}×
                </span>
              </div>
              <input
                id="trackpad-sensitivity-slider"
                type="range"
                min={TRACKPAD_SENSITIVITY_MIN}
                max={TRACKPAD_SENSITIVITY_MAX}
                step={0.1}
                value={trackpadPrefs.sensitivity}
                onChange={(event) => {
                  const next = clampSensitivity(Number(event.target.value));
                  setTrackpadPrefs((prev) => ({ ...prev, sensitivity: next }));
                }}
                className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-zinc-700 accent-emerald-400"
              />
              <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
                <span>{TRACKPAD_SENSITIVITY_MIN.toFixed(1)}×</span>
                <span>Default 1.5×</span>
                <span>{TRACKPAD_SENSITIVITY_MAX.toFixed(1)}×</span>
              </div>

              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-zinc-200">Cursor Acceleration</span>
                <button
                  type="button"
                  aria-pressed={trackpadPrefs.acceleration}
                  onClick={() =>
                    setTrackpadPrefs((prev) => ({ ...prev, acceleration: !prev.acceleration }))
                  }
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    trackpadPrefs.acceleration
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30'
                      : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  {trackpadPrefs.acceleration ? 'On' : 'Off'}
                </button>
              </div>

              {touchMode === 'direct' && (
                <p className="mt-2 text-[11px] leading-snug text-zinc-500">
                  Cursor settings apply in Trackpad mode.
                </p>
              )}
            </div>

            {/* Section 4: Audio */}
            <div className="mt-3 border-t border-zinc-800 pt-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-zinc-100">Mute host speakers</span>
                <button
                  type="button"
                  disabled={hostMuteBusy}
                  aria-pressed={hostMuted}
                  onClick={() => void handleToggleHostMute()}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition disabled:opacity-60 ${
                    hostMuted
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30'
                      : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700 hover:bg-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  {hostMuted ? 'On' : 'Off'}
                </button>
              </div>
              <p className="mt-1 text-[10px] text-zinc-500">
                {hasAudio
                  ? 'Audio passes through to this device while host speakers stay quiet.'
                  : 'Audio capture unavailable on this host.'}
              </p>
            </div>
          </div>
        )}

        {showStats && (
          <div
            aria-live="polite"
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-zinc-800/80 bg-zinc-950/80 px-3 py-1 font-mono text-[11px] text-zinc-300 shadow backdrop-blur-md"
          >
            <span>{liveStats.fps ?? profile.fps} fps</span>
            {liveStats.width && liveStats.height && (
              <>
                <span className="text-zinc-600">·</span>
                <span>
                  {liveStats.width}×{liveStats.height}
                </span>
              </>
            )}
            <span className="text-zinc-600">·</span>
            <span>{liveStats.mbps !== null ? `${liveStats.mbps} Mbps` : tierBitrateLabel}</span>
            <span className="text-zinc-600">·</span>
            <span>{liveStats.codec}</span>
            <span className="text-zinc-600">·</span>
            <span>{encoderLabel}</span>
            {liveStats.rttMs !== null && (
              <>
                <span className="text-zinc-600">·</span>
                <span>{liveStats.rttMs} ms</span>
              </>
            )}
          </div>
        )}

        {toast && (
          <div
            role="status"
            className={`animate-pop-in pointer-events-auto rounded-full border px-3 py-1 text-xs shadow-lg backdrop-blur-md ${
              toast.tone === 'error'
                ? 'border-red-500/40 bg-red-950/85 text-red-200'
                : 'border-zinc-700/70 bg-zinc-900/90 text-zinc-200'
            }`}
          >
            {toast.message}
          </div>
        )}
      </div>

      {/* Connecting / error overlay */}
      {connectionState !== 'streaming' && (
        <div
          role={connectionState === 'error' ? 'alert' : 'status'}
          className="fixed inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-zinc-950 px-6 text-center text-zinc-200"
        >
          {connectionState === 'connecting' ? (
            <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
          ) : (
            <PowerOff className="h-7 w-7 text-red-400" />
          )}
          <p className="max-w-md text-sm font-medium">{statusMessage}</p>
          <p className="text-xs text-zinc-500">
            {profile.label} · {tierFpsLabel} · {tierBitrateLabel}
          </p>
          {connectionState === 'error' && (
            <div className="mt-2 flex flex-col items-center gap-2.5">
              {errorCode === 'ws_error' &&
                typeof window !== 'undefined' &&
                window.location.protocol === 'https:' &&
                window.location.port === '8788' && (
                  <div className="flex flex-wrap justify-center gap-2">
                    <a
                      href="/api/v1/lan/ca.crt"
                      className="rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3.5 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
                    >
                      Download HTTPS Cert (.crt)
                    </a>
                    <a
                      href={`http://${window.location.hostname}:8789/`}
                      className="rounded-xl border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                    >
                      Switch to HTTP (:8789)
                    </a>
                  </div>
                )}

              {(errorCode === 'portal_error' || errorCode === 'capture_error') && (
                <p className="max-w-sm text-[11px] text-zinc-400">
                  Tip: if this keeps happening, open the <strong className="text-zinc-200">Host</strong> tab and click{' '}
                  <strong className="text-zinc-200">Approve Access</strong> to refresh KDE screen sharing permission.
                </p>
              )}

              {errorCode === 'webrtc_failed' && (
                <p className="max-w-sm text-[11px] text-zinc-400">
                  Tip: confirm Tailscale is turned on (or both devices are on the same Wi-Fi network) and retry.
                </p>
              )}

              <div className="flex flex-wrap justify-center gap-2">
                {errorCode !== 'lan_auth_required' && errorCode !== 'share_expired' && (
                  <button
                    type="button"
                    onClick={() => setConnectAttempt((n) => n + 1)}
                    className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                  >
                    Retry Connection
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  className="rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                >
                  Back to Dashboard
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Native WebRTC video surface — mouse, keyboard, trackpad & pinch-to-zoom */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden bg-zinc-950">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={localMuted}
          tabIndex={0}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onContextMenu={(event) => event.preventDefault()}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          style={{
            transform: `translate3d(${viewTransform.panX}px, ${viewTransform.panY}px, 0) scale(${viewTransform.zoom})`,
            transformOrigin: 'center center',
            willChange: 'transform',
          }}
          className="h-full w-full flex-1 bg-zinc-950 object-contain outline-none touch-none"
        />
      </div>
    </div>
  );
}
