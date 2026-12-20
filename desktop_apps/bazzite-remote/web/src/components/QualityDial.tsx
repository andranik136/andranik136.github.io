import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Gauge, Loader2, Monitor, Sparkles } from 'lucide-react';
import type { StreamProfile, StreamProfileId } from '../types';

interface QualityDialProps {
  profiles: StreamProfile[];
  value: StreamProfileId;
  onChange: (next: StreamProfileId) => void;
  variant?: 'hero' | 'compact';
  switching?: boolean;
}

const TIER_ORDER: StreamProfileId[] = ['performance', 'standard', 'quality'];
const DETENT_ANGLES: Record<StreamProfileId, number> = {
  performance: -58,
  standard: 0,
  quality: 58,
};

const TIER_STYLE: Record<
  StreamProfileId,
  {
    color: string;
    glow: string;
    ringBg: string;
    text: string;
    thumbBorder: string;
    thumbBg: string;
    label: string;
    progress: number;
  }
> = {
  performance: {
    color: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.38)',
    ringBg: 'rgba(245, 158, 11, 0.14)',
    text: 'text-amber-300',
    thumbBorder: 'rgba(245, 158, 11, 0.45)',
    thumbBg: 'rgba(245, 158, 11, 0.14)',
    label: 'Performance',
    progress: 0.1,
  },
  standard: {
    color: '#10b981',
    glow: 'rgba(16, 185, 129, 0.42)',
    ringBg: 'rgba(16, 185, 129, 0.14)',
    text: 'text-emerald-300',
    thumbBorder: 'rgba(16, 185, 129, 0.48)',
    thumbBg: 'rgba(16, 185, 129, 0.14)',
    label: 'Standard',
    progress: 0.5,
  },
  quality: {
    color: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.45)',
    ringBg: 'rgba(56, 189, 248, 0.15)',
    text: 'text-sky-300',
    thumbBorder: 'rgba(56, 189, 248, 0.48)',
    thumbBg: 'rgba(56, 189, 248, 0.15)',
    label: 'Quality',
    progress: 0.94,
  },
};

function TierIcon({ id, className }: { id: StreamProfileId; className?: string }) {
  if (id === 'quality') return <Sparkles className={className} />;
  if (id === 'standard') return <Monitor className={className} />;
  return <Gauge className={className} />;
}

function formatFps(profile: StreamProfile): string {
  if (profile.id === 'quality') {
    return profile.fps > 60 ? `${profile.fps} FPS` : '60+ FPS';
  }
  return `${profile.fps} FPS`;
}

function formatBitrate(profile: StreamProfile): string {
  return profile.id === 'quality' ? 'Max Mbps' : `${profile.bitrate_mbps} Mbps`;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

// Compute tick positions around the dial arc
const ARC_START = -68;
const ARC_END = 68;
const TICK_COUNT = 15;
const TICKS = Array.from({ length: TICK_COUNT }, (_, idx) => {
  const frac = idx / (TICK_COUNT - 1);
  const angle = ARC_START + frac * (ARC_END - ARC_START);
  const isMajor = idx === 1 || idx === 7 || idx === 13;
  return { idx, frac, angle, isMajor };
});

export function QualityDial({
  profiles,
  value,
  onChange,
  variant = 'hero',
  switching = false,
}: QualityDialProps) {
  const knobRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [draggingAngle, setDraggingAngle] = useState<number | null>(null);
  const [rippleKey, setRippleKey] = useState(0);
  const [iconKey, setIconKey] = useState(0);
  const prevValueRef = useRef<StreamProfileId>(value);

  useEffect(() => {
    if (prevValueRef.current !== value) {
      prevValueRef.current = value;
      setRippleKey((k) => k + 1);
      setIconKey((k) => k + 1);
    }
  }, [value]);

  const orderedProfiles = TIER_ORDER.map(
    (id) => profiles.find((p) => p.id === id) ?? profiles[0],
  ).filter((p): p is StreamProfile => Boolean(p));

  const activeIdx = Math.max(0, TIER_ORDER.indexOf(value));
  const activeProfile =
    orderedProfiles.find((p) => p.id === value) ?? orderedProfiles[1] ?? orderedProfiles[0];
  const style = TIER_STYLE[value];
  const targetAngle = draggingAngle ?? DETENT_ANGLES[value];

  const isHero = variant === 'hero';
  // ~25% larger machined dial geometry with full bottom clearance for knob shadow
  const svgSize = isHero ? 288 : 234;
  const svgHeight = isHero ? 220 : 178;
  const cx = svgSize / 2;
  const cy = isHero ? 142 : 114;
  const arcR = isHero ? 110 : 90;
  const tickInnerR = isHero ? 92 : 75;
  const tickOuterR = isHero ? 101 : 82;
  const knobPx = isHero ? 130 : 105;

  const arcPath = describeArc(cx, cy, arcR, ARC_START, ARC_END);
  const arcLength = ((ARC_END - ARC_START) * Math.PI * arcR) / 180;
  const activeFrac =
    draggingAngle !== null
      ? Math.max(0.06, Math.min(1, (draggingAngle - ARC_START) / (ARC_END - ARC_START)))
      : style.progress;
  const dashOffset = arcLength * (1 - activeFrac);

  const angleToTier = useCallback((angleDeg: number): StreamProfileId => {
    if (angleDeg < -24) return 'performance';
    if (angleDeg > 24) return 'quality';
    return 'standard';
  }, []);

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = knobRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const px = clientX - (rect.left + rect.width / 2);
      const py = clientY - (rect.top + rect.height / 2);
      let deg = (Math.atan2(px, -py) * 180) / Math.PI;
      deg = Math.max(-68, Math.min(68, deg));
      setDraggingAngle(deg);
      const next = angleToTier(deg);
      if (next !== value) {
        onChange(next);
      }
    },
    [angleToTier, onChange, value],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateFromPointer(event.clientX, event.clientY);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromPointer(event.clientX, event.clientY);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDraggingAngle(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = TIER_ORDER.indexOf(value);
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      onChange(TIER_ORDER[Math.min(TIER_ORDER.length - 1, idx + 1)]);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      onChange(TIER_ORDER[Math.max(0, idx - 1)]);
    } else if (event.key === 'Home') {
      event.preventDefault();
      onChange('performance');
    } else if (event.key === 'End') {
      event.preventDefault();
      onChange('quality');
    }
  };

  return (
    <div
      className={
        isHero
          ? 'relative mx-auto flex w-full flex-col items-center rounded-3xl border border-zinc-800/90 bg-zinc-900/70 px-3 pb-5 pt-2 shadow-xl backdrop-blur-xl sm:px-6'
          : 'flex w-full flex-col items-center'
      }
    >
      {switching && (
        <div className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-800/90 px-2.5 py-0.5 text-[10px] font-medium text-zinc-300">
          <Loader2 className="h-2.5 w-2.5 animate-spin text-emerald-400" />
          Applying…
        </div>
      )}

      {/* Rotary SVG Gauge + Machined Knob */}
      <div
        className="relative flex max-w-full items-center justify-center select-none"
        style={{ width: svgSize, height: svgHeight }}
      >
        {/* Expanding halo ripple triggered on detent snap */}
        {rippleKey > 0 && (
          <span
            key={rippleKey}
            aria-hidden="true"
            className="dial-ripple absolute rounded-full border-2"
            style={{
              width: knobPx + 22,
              height: knobPx + 22,
              top: cy - (knobPx + 22) / 2,
              left: cx - (knobPx + 22) / 2,
              borderColor: style.color,
              boxShadow: `0 0 32px ${style.glow}`,
            }}
          />
        )}

        {/* Ambient glow directly behind knob */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-full transition-colors duration-300"
          style={{
            width: knobPx + 44,
            height: knobPx + 44,
            top: cy - (knobPx + 44) / 2,
            left: cx - (knobPx + 44) / 2,
            background: `radial-gradient(circle, ${style.glow} 0%, transparent 70%)`,
          }}
        />

        <svg
          width={svgSize}
          height={svgHeight}
          viewBox={`0 0 ${svgSize} ${svgHeight}`}
          className="pointer-events-none absolute inset-0 overflow-visible"
          aria-hidden="true"
        >
          {/* Base arc track */}
          <path
            d={arcPath}
            fill="none"
            stroke="rgba(63,63,70,0.65)"
            strokeWidth={isHero ? 8.5 : 7}
            strokeLinecap="round"
          />

          {/* Glowing progress arc */}
          <path
            d={arcPath}
            fill="none"
            stroke={style.color}
            strokeWidth={isHero ? 8.5 : 7}
            strokeLinecap="round"
            strokeDasharray={arcLength}
            strokeDashoffset={dashOffset}
            className="dial-arc-transition"
            style={{
              filter: `drop-shadow(0 0 10px ${style.glow})`,
            }}
          />

          {/* Radial ticks */}
          {TICKS.map((tick) => {
            const p1 = polarToCartesian(
              cx,
              cy,
              tick.isMajor ? tickInnerR - 4 : tickInnerR,
              tick.angle,
            );
            const p2 = polarToCartesian(cx, cy, tickOuterR, tick.angle);
            const lit = tick.frac <= activeFrac + 0.04;
            return (
              <line
                key={tick.idx}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={lit ? style.color : 'rgba(113,113,122,0.55)'}
                strokeWidth={tick.isMajor ? 2.8 : 1.75}
                strokeLinecap="round"
                className="transition-colors duration-200"
              />
            );
          })}
        </svg>

        {/* Interactive Draggable Knob */}
        <div
          ref={knobRef}
          role="slider"
          aria-label="Stream quality"
          aria-valuemin={0}
          aria-valuemax={2}
          aria-valuenow={activeIdx}
          aria-valuetext={`${activeProfile.label} ${activeProfile.resolution_label} ${formatFps(activeProfile)} ${formatBitrate(activeProfile)}`}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="dial-knob absolute cursor-grab touch-none rounded-full border border-zinc-700/80 active:cursor-grabbing"
          style={{
            width: knobPx,
            height: knobPx,
            top: cy - knobPx / 2,
            left: cx - knobPx / 2,
          }}
        >
          {/* Rotating indicator ring & glowing LED notch */}
          <div
            className={`${draggingAngle !== null ? '' : 'dial-needle-spring'} pointer-events-none absolute inset-0 rounded-full`}
            style={{ transform: `rotate(${targetAngle}deg)` }}
          >
            <span
              className="absolute left-1/2 -translate-x-1/2 rounded-full transition-colors duration-200"
              style={{
                top: isHero ? 11 : 9,
                width: isHero ? 7 : 6,
                height: isHero ? 18 : 14,
                backgroundColor: style.color,
                boxShadow: `0 0 14px ${style.glow}, 0 0 4px ${style.color}`,
              }}
            />
          </div>

          {/* Enlarged centered icon badge (no text label inside knob) */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div
              className={`flex items-center justify-center rounded-full border border-zinc-700/70 bg-zinc-950/75 transition-colors duration-200 ${
                isHero ? 'h-14 w-14' : 'h-11 w-11'
              }`}
              style={{
                boxShadow: `inset 0 1px 0 rgba(255,255,255,0.08), 0 0 18px ${style.ringBg}`,
              }}
            >
              {switching ? (
                <Loader2 className={`${isHero ? 'h-7 w-7' : 'h-5 w-5'} animate-spin ${style.text}`} />
              ) : (
                <span key={`icon-${iconKey}`} className="animate-badge-bump flex items-center justify-center">
                  <TierIcon
                    id={value}
                    className={`${isHero ? 'h-7 w-7' : 'h-5 w-5'} transition-colors duration-200 ${style.text}`}
                  />
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 3-way animated sliding toggle with Mbps */}
      <div
        role="radiogroup"
        aria-label="Quality tier stops"
        onKeyDown={handleKeyDown}
        className={`relative mt-2 grid w-full grid-cols-3 rounded-2xl border border-zinc-800/90 bg-zinc-950/80 p-1 ${
          isHero ? 'max-w-md' : ''
        }`}
      >
        <span
          aria-hidden="true"
          className="segmented-thumb pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-8px)/3)] rounded-xl border shadow-sm transition-colors duration-200"
          style={{
            transform: `translateX(${activeIdx * 100}%)`,
            backgroundColor: style.thumbBg,
            borderColor: style.thumbBorder,
            boxShadow: `0 0 18px ${style.ringBg}`,
          }}
        />
        {orderedProfiles.map((tier) => {
          const selected = tier.id === value;
          const tStyle = TIER_STYLE[tier.id];
          return (
            <button
              key={tier.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(tier.id)}
              className={`btn-tactile relative z-10 flex flex-col items-center justify-center rounded-xl px-1.5 py-2.5 text-center transition-colors ${
                selected ? tStyle.text : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span className="flex items-center gap-1 text-[11px] font-semibold sm:text-xs">
                <TierIcon id={tier.id} className="h-3 w-3 shrink-0" />
                <span>{tier.label}</span>
              </span>
              <span className="mt-0.5 font-mono text-[10px] tabular-nums opacity-90">
                {tier.resolution_label} · {formatFps(tier)}
              </span>
              <span className="font-mono text-[10px] tabular-nums opacity-75">
                {formatBitrate(tier)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
