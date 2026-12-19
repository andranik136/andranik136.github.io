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
  Gamepad2,
  Hand,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  PowerOff,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { ApiError, switchSession } from '../api';
import type { SessionMode, StreamProfile, StreamProfileId } from '../types';

interface StreamViewerProps {
  profile: StreamProfile;
  profiles: StreamProfile[];
  encoder: string;
  activeSession: SessionMode;
  onProfileChange: (profileId: StreamProfileId) => void;
  onSessionSwitched: (session: SessionMode) => void;
  onDisconnect: () => void;
}

interface LiveStats {
  fps: number | null;
  mbps: number | null;
  rttMs: number | null;
  codec: string;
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

type TouchInteractionMode = 'trackpad' | 'direct';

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
  onProfileChange,
  onSessionSwitched,
  onDisconnect,
}: StreamViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const keyboardInputRef = useRef<HTMLInputElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const prevBytesRef = useRef<{ bytes: number; ts: number } | null>(null);

  const [connectionState, setConnectionState] = useState<'connecting' | 'streaming' | 'error'>(
    'connecting',
  );
  const [statusMessage, setStatusMessage] = useState('Connecting to Bazzite host…');
  const [activeEncoder, setActiveEncoder] = useState(encoder);
  const [liveStats, setLiveStats] = useState<LiveStats>({
    fps: null,
    mbps: null,
    rttMs: null,
    codec: 'H.264',
  });

  const [toolbarExpanded, setToolbarExpanded] = useState(true);
  const [toolbarPinned, setToolbarPinned] = useState(false);
  const [touchMode, setTouchMode] = useState<TouchInteractionMode>('trackpad');
  const [trackpadPrefs, setTrackpadPrefs] = useState<TrackpadPrefs>(loadTrackpadPrefs);
  const [showPointerSettings, setShowPointerSettings] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [switchingSession, setSwitchingSession] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'error' } | null>(null);

  const activeTouchesRef = useRef<
    Map<number, { x: number; y: number; startX: number; startY: number; time: number }>
  >(new Map());
  const gestureRef = useRef<TrackpadGestureState>({
    maxFingers: 0,
    moved: false,
    startTime: 0,
    lastTapTime: 0,
    dragLockActive: false,
  });

  const isGamingProfile = profile.id === 'gaming';

  const sendInput = useCallback((payload: Record<string, unknown>) => {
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
  }, []);

  // Connect WebSocket signaling + native RTCPeerConnection once per viewer mount.
  useEffect(() => {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${window.location.host}/api/v1/stream/ws?profile=${encodeURIComponent(
      profile.id,
    )}`;

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    pcRef.current = pc;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    pc.ontrack = (event) => {
      const video = videoRef.current;
      if (!video) return;
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      video.srcObject = stream;
      void video.play().catch(() => {
        // Ignore autoplay rejection if triggered before gesture.
      });
      setConnectionState('streaming');
      setStatusMessage('');
      video.focus();
    };

    pc.ondatachannel = (event) => {
      dcRef.current = event.channel;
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
      } else if (pc.connectionState === 'failed') {
        setConnectionState('error');
        setStatusMessage('WebRTC connection failed.');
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
      } else if (msg.type === 'error' && typeof msg.message === 'string') {
        setConnectionState('error');
        setStatusMessage(msg.message);
      } else if (msg.type === 'offer' && typeof msg.sdp === 'string') {
        if (typeof msg.encoder === 'string') {
          setActiveEncoder(msg.encoder);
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
      setStatusMessage('Signaling WebSocket error.');
    };

    ws.onclose = () => {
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
    // Intentionally connect once on mount; profile switches send live WS updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

        setLiveStats({ fps, mbps, rttMs, codec });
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
    if (toolbarPinned || showPointerSettings) return;
    hideTimerRef.current = window.setTimeout(() => {
      setToolbarExpanded(false);
      setShowPointerSettings(false);
    }, AUTO_COLLAPSE_MS);
  }, [clearHideTimer, toolbarPinned, showPointerSettings]);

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
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      if (event.clientY <= 110 && event.pointerType !== 'touch') {
        revealToolbar();
      }
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, [revealToolbar]);

  // Input event handlers: Trackpad gestures (default) or Direct Touch on touch screens;
  // desktop mouse/pen always uses direct normalized coordinates (zero virtual gamepads).
  const handlePointerMove = (event: ReactPointerEvent<HTMLVideoElement>) => {
    const video = videoRef.current;
    if (!video) return;

    if (event.pointerType === 'touch' && touchMode === 'trackpad') {
      const touches = activeTouchesRef.current;
      const prev = touches.get(event.pointerId);
      if (!prev) return;

      const now = performance.now();
      const dx = event.clientX - prev.x;
      const dy = event.clientY - prev.y;
      const dt = Math.max(4, Math.min(80, now - prev.time));
      const next = { ...prev, x: event.clientX, y: event.clientY, time: now };
      touches.set(event.pointerId, next);

      const gesture = gestureRef.current;
      if (touches.size === 1) {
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
      } else if (touches.size === 2) {
        gesture.moved = true;
        if (dx !== 0 || dy !== 0) {
          // Divide by 2 so both pointers' move events average to natural 2-finger scroll.
          sendInput({
            kind: 'wheel',
            dx: -dx * TRACKPAD_SCROLL_SENSITIVITY * 0.5,
            dy: -dy * TRACKPAD_SCROLL_SENSITIVITY * 0.5,
          });
        }
      }
      return;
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

    if (event.pointerType === 'touch' && touchMode === 'trackpad') {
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
        if (now - gesture.lastTapTime <= TAP_DRAG_WINDOW_MS) {
          gesture.dragLockActive = true;
          sendInput({ kind: 'button', button: 0, pressed: true });
        } else {
          gesture.dragLockActive = false;
        }
      } else {
        gesture.maxFingers = Math.max(gesture.maxFingers, touches.size + 1);
        if (gesture.dragLockActive) {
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
      return;
    }

    const coords = getNormalizedVideoCoords(video, event.clientX, event.clientY);
    if (coords) {
      sendInput({ kind: 'move', x: coords.x, y: coords.y });
    }
    sendInput({ kind: 'button', button: event.button, pressed: true });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLVideoElement>) => {
    if (event.pointerType === 'touch' && touchMode === 'trackpad') {
      const touches = activeTouchesRef.current;
      const gesture = gestureRef.current;
      touches.delete(event.pointerId);

      if (touches.size === 0) {
        const elapsed = performance.now() - gesture.startTime;
        if (gesture.dragLockActive) {
          gesture.dragLockActive = false;
          gesture.lastTapTime = 0;
          sendInput({ kind: 'button', button: 0, pressed: false });
        } else if (!gesture.moved && gesture.maxFingers === 1 && elapsed < SINGLE_TAP_MAX_MS) {
          gesture.lastTapTime = performance.now();
          sendInput({ kind: 'button', button: 0, pressed: true });
          sendInput({ kind: 'button', button: 0, pressed: false });
        } else if (!gesture.moved && gesture.maxFingers === 2 && elapsed < TWO_FINGER_TAP_MAX_MS) {
          gesture.lastTapTime = 0;
          sendInput({ kind: 'button', button: 2, pressed: true });
          sendInput({ kind: 'button', button: 2, pressed: false });
        }
        gesture.maxFingers = 0;
        gesture.moved = false;
      }
      return;
    }

    sendInput({ kind: 'button', button: event.button, pressed: false });
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLVideoElement>) => {
    if (event.pointerType === 'touch') {
      activeTouchesRef.current.delete(event.pointerId);
      if (activeTouchesRef.current.size === 0) {
        const gesture = gestureRef.current;
        if (gesture.dragLockActive) {
          gesture.dragLockActive = false;
          sendInput({ kind: 'button', button: 0, pressed: false });
        }
        gesture.maxFingers = 0;
        gesture.moved = false;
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
    sendInput({ kind: 'key', key: event.key, code: event.code, pressed: true });
  };

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLVideoElement>) => {
    if (event.key === 'F11') return;
    event.preventDefault();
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
      sendInput({ kind: 'key', key: event.key, code: event.code, pressed: true });
      sendInput({ kind: 'key', key: event.key, code: event.code, pressed: false });
    }
  };

  const handleMobileBeforeInput = (event: FormEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as InputEvent;
    if (native.inputType === 'deleteContentBackward' && event.currentTarget.value === '') {
      sendInput({ kind: 'key', key: 'Backspace', code: 'Backspace', pressed: true });
      sendInput({ kind: 'key', key: 'Backspace', code: 'Backspace', pressed: false });
    } else if (native.inputType === 'insertLineBreak') {
      sendInput({ kind: 'key', key: 'Enter', code: 'Enter', pressed: true });
      sendInput({ kind: 'key', key: 'Enter', code: 'Enter', pressed: false });
    }
  };

  const handleMobileInput = (event: FormEvent<HTMLInputElement>) => {
    const text = event.currentTarget.value;
    if (!text) return;
    for (const ch of text) {
      if (ch === '\n' || ch === '\r') {
        sendInput({ kind: 'key', key: 'Enter', code: 'Enter', pressed: true });
        sendInput({ kind: 'key', key: 'Enter', code: 'Enter', pressed: false });
      } else {
        sendInput({ kind: 'key', key: ch, code: '', pressed: true });
        sendInput({ kind: 'key', key: ch, code: '', pressed: false });
      }
    }
    event.currentTarget.value = '';
  };

  const handleToggleProfile = () => {
    const targetId: StreamProfileId = isGamingProfile ? 'desktop' : 'gaming';
    const nextProfile = profiles.find((item) => item.id === targetId);
    onProfileChange(targetId);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'profile', profile: targetId }));
    }
    revealToolbar();
    if (nextProfile) {
      showToast(`${nextProfile.label} (${nextProfile.fps} FPS · ${nextProfile.bitrate_mbps} Mbps)`);
    }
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
          setToolbarPinned(true);
          clearHideTimer();
          setToolbarExpanded(true);
        }}
        onMouseLeave={() => {
          setToolbarPinned(false);
          scheduleCollapse();
        }}
        onFocus={() => {
          setToolbarPinned(true);
          clearHideTimer();
          setToolbarExpanded(true);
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
            className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-zinc-700/70 bg-zinc-900/95 px-2 py-1.5 shadow-2xl backdrop-blur-md sm:rounded-full"
          >
            <button
              type="button"
              onClick={handleToggleProfile}
              title="Toggle between Desktop (30 FPS / 6 Mbps) and Gaming (60 FPS+ / 25 Mbps)"
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                isGamingProfile
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30'
                  : 'bg-zinc-800 text-zinc-100 ring-1 ring-zinc-700 hover:bg-zinc-700'
              }`}
            >
              {isGamingProfile ? (
                <>
                  <Gamepad2 className="h-3.5 w-3.5" />
                  <span>60 FPS+</span>
                </>
              ) : (
                <>
                  <Monitor className="h-3.5 w-3.5" />
                  <span>30 FPS</span>
                </>
              )}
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

            <span className="mx-0.5 h-4 w-px bg-zinc-700/70" aria-hidden="true" />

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
                    clearHideTimer();
                    setToolbarExpanded(true);
                  }
                  return next;
                });
              }}
              aria-pressed={showPointerSettings}
              aria-label="Cursor speed and acceleration"
              title="Cursor speed & acceleration"
              className={`inline-flex items-center justify-center rounded-full p-1.5 text-xs font-medium transition ${
                showPointerSettings
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                  : 'text-zinc-300 hover:bg-zinc-800/80 hover:text-zinc-100'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>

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
              title="Disconnect stream"
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-500/20 hover:text-red-200"
            >
              <PowerOff className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Disconnect</span>
            </button>

            <button
              type="button"
              onClick={() => {
                clearHideTimer();
                setToolbarPinned(false);
                setShowPointerSettings(false);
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
          <div className="pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onClick={revealToolbar}
              aria-label="Show stream controls"
              className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700/70 bg-zinc-900/90 px-3.5 py-1.5 text-xs font-medium text-zinc-200 shadow-lg backdrop-blur-md transition hover:bg-zinc-800 hover:text-zinc-50"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isGamingProfile ? 'bg-emerald-400' : 'bg-zinc-400'
                }`}
                aria-hidden="true"
              />
              <span>{liveStats.fps ?? profile.fps} FPS</span>
              <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
            </button>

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
          </div>
        )}

        {toolbarExpanded && showPointerSettings && (
          <div
            role="group"
            aria-label="Trackpad cursor settings"
            className="pointer-events-auto w-full max-w-xs rounded-2xl border border-zinc-700/70 bg-zinc-900/95 p-3.5 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="trackpad-sensitivity-slider"
                className="text-xs font-medium text-zinc-200"
              >
                Sensitivity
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

            <div className="mt-3 flex items-center justify-between gap-3 border-t border-zinc-800 pt-3">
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
              <p className="mt-2.5 text-[11px] leading-snug text-zinc-500">
                Applies in Trackpad mode.
              </p>
            )}
          </div>
        )}

        {showStats && (
          <div
            aria-live="polite"
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-zinc-800/80 bg-zinc-950/80 px-3 py-1 font-mono text-[11px] text-zinc-300 shadow backdrop-blur-md"
          >
            <span>{liveStats.fps ?? profile.fps} fps</span>
            <span className="text-zinc-600">·</span>
            <span>{liveStats.mbps !== null ? `${liveStats.mbps} Mbps` : `${profile.bitrate_mbps} Mbps`}</span>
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
            className={`pointer-events-auto rounded-full border px-3 py-1 text-xs shadow-lg backdrop-blur-md ${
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
            {profile.label} · {profile.fps} FPS · {profile.bitrate_mbps} Mbps
          </p>
          {connectionState === 'error' && (
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              className="mt-2 rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
            >
              Back to Dashboard
            </button>
          )}
        </div>
      )}

      {/* Native WebRTC video surface — mouse, keyboard & touch only */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        tabIndex={0}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={(event) => event.preventDefault()}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        className="h-full w-full flex-1 bg-zinc-950 object-contain outline-none touch-none"
      />
    </div>
  );
}
