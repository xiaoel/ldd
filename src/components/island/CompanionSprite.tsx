import { useId } from 'react';
import { motion } from 'framer-motion';
import type { IslandLayoutSettings } from '@contracts/ipc';
import type { CompanionMood } from '@/stores/companion-store';

export type CompanionPreset = IslandLayoutSettings['companionPreset'];

interface CompanionSpriteProps {
  preset: CompanionPreset;
  mood: CompanionMood;
  size?: 'sm' | 'md' | 'lg';
  accentHex?: string;
}

const SIZE_MAP: Record<'sm' | 'md' | 'lg', number> = {
  sm: 24,
  md: 32,
  lg: 44,
};

function CyberCatSvg({ mood }: { mood: CompanionMood }) {
  const isAlert = mood === 'alert';
  const isWorking = mood === 'working';
  const isListening = mood === 'listening';
  const isFlow = mood === 'flow';
  const isHydrate = mood === 'hydrate';
  const isHappy = mood === 'happy';
  const isCasting = mood === 'casting';

  const bodyTransition = isListening
    ? { duration: 0.72, repeat: Infinity, ease: 'easeInOut' as const }
    : isWorking || isFlow
      ? { duration: 0.36, repeat: Infinity, ease: 'easeInOut' as const }
      : isAlert
        ? { duration: 0.24, repeat: Infinity, ease: 'easeInOut' as const }
        : isHydrate
          ? { duration: 1.4, repeat: Infinity, ease: 'easeInOut' as const }
          : { duration: 2.8, repeat: Infinity, ease: 'easeInOut' as const };

  const bodyAnimate = isListening
    ? { rotate: [-4, 4, -4], y: [0, -1, 0] }
    : isWorking
      ? { y: [0, -1.2, 0] }
      : isFlow
        ? { y: [0, -1.5, 0], scale: [1, 1.03, 1] }
        : isAlert
          ? { x: [-1.2, 1.2, -1.2] }
          : isHappy
            ? { y: [0, -2, 0], scale: [1, 1.06, 1] }
            : isHydrate
              ? { rotate: [-2.5, 2.5, -2.5] }
              : { y: [0, -0.8, 0] };

  return (
    <motion.svg
      viewBox="0 0 36 36"
      className="h-full w-full overflow-visible"
      animate={bodyAnimate}
      transition={bodyTransition}
    >
      {/* Casting subtle silver-blue aura */}
      {isCasting && (
        <motion.circle
          cx="18"
          cy="19"
          r="15"
          fill="none"
          stroke="#7DD3FC"
          strokeWidth="1.2"
          strokeDasharray="4 4"
          animate={{ rotate: 360, opacity: [0.35, 0.85, 0.35] }}
          transition={{ duration: 2.6, repeat: Infinity, ease: 'linear' }}
          style={{ transformOrigin: '18px 19px' }}
        />
      )}

      {/* Headphones band for listening */}
      {isListening && (
        <g>
          <path
            d="M7.5 18 C7.5 9.5, 28.5 9.5, 28.5 18"
            fill="none"
            stroke="#D4D4D8"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <rect x="4.8" y="16" width="3.6" height="7" rx="1.8" fill="#E4E4E7" />
          <rect x="27.6" y="16" width="3.6" height="7" rx="1.8" fill="#E4E4E7" />
        </g>
      )}

      {/* Cat Ears */}
      <motion.path
        d={isAlert ? 'M8 15 L6.5 6.5 L14.5 11.5 Z' : 'M8.5 15 L8.5 8 L15 12 Z'}
        fill="#27272A"
        stroke="#71717A"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <motion.path
        d={isAlert ? 'M28 15 L29.5 6.5 L21.5 11.5 Z' : 'M27.5 15 L27.5 8 L21 12 Z'}
        fill="#27272A"
        stroke="#71717A"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      {/* Inner ear warm graphite */}
      <path d="M10 13.8 L10.2 10.2 L13.4 12.4 Z" fill="#52525B" />
      <path d="M26 13.8 L25.8 10.2 L22.6 12.4 Z" fill="#52525B" />

      {/* Main Round Obsidian-Silver Cat Head */}
      <ellipse
        cx="18"
        cy="20.5"
        rx="11"
        ry="9.6"
        fill="#1F2024"
        stroke={isAlert ? '#F87171' : isCasting ? '#93C5FD' : '#A1A1AA'}
        strokeWidth="1.2"
      />

      {/* Safety Helmet when Agent Working */}
      {isWorking && (
        <g>
          <path
            d="M8.5 14.5 C9.5 8.2, 26.5 8.2, 27.5 14.5 Z"
            fill="#F59E0B"
            stroke="#FDE68A"
            strokeWidth="0.9"
          />
          <rect x="7" y="13.8" width="22" height="2.4" rx="1.2" fill="#D97706" />
          <rect x="16.4" y="9.2" width="3.2" height="4.8" rx="1" fill="#FEF3C7" />
        </g>
      )}

      {/* Focus Headband during Flow */}
      {isFlow && (
        <g>
          <path
            d="M8.5 15.5 Q18 13.5 27.5 15.5"
            fill="none"
            stroke="#E4E4E7"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <circle cx="18" cy="14.5" r="1.4" fill="#38BDF8" />
          {/* Sweat drop */}
          <motion.path
            d="M29.8 14.5 Q31.6 17.4 29.8 18.6 Q28 17.4 29.8 14.5 Z"
            fill="#7DD3FC"
            animate={{ y: [0, 2, 0], opacity: [0.6, 1, 0.6] }}
            transition={{ duration: 0.9, repeat: Infinity }}
          />
        </g>
      )}

      {/* Alert Red Beacon */}
      {isAlert && (
        <motion.g
          animate={{ opacity: [0.35, 1, 0.35] }}
          transition={{ duration: 0.5, repeat: Infinity }}
        >
          <circle cx="18" cy="7" r="3" fill="#EF4444" />
          <circle cx="18" cy="7" r="5.2" fill="#EF4444" fillOpacity="0.28" />
        </motion.g>
      )}

      {/* Eyes by Mood */}
      {isHappy ? (
        <g fill="none" stroke="#F4F4F5" strokeWidth="1.7" strokeLinecap="round">
          <path d="M11.6 20.4 Q13.8 18 16 20.4" />
          <path d="M20 20.4 Q22.2 18 24.4 20.4" />
        </g>
      ) : isAlert ? (
        <g>
          <circle cx="13.8" cy="20" r="2.3" fill="#FEF2F2" />
          <circle cx="22.2" cy="20" r="2.3" fill="#FEF2F2" />
          <circle cx="13.8" cy="20" r="1" fill="#DC2626" />
          <circle cx="22.2" cy="20" r="1" fill="#DC2626" />
        </g>
      ) : (
        <motion.g
          animate={
            isIdleBlinkNeeded(mood)
              ? { scaleY: [1, 1, 1, 0.12, 1] }
              : { scaleY: 1 }
          }
          transition={{ duration: 3.8, repeat: Infinity, times: [0, 0.88, 0.92, 0.96, 1] }}
          style={{ transformOrigin: '18px 20px' }}
        >
          <circle cx="13.8" cy="20" r="1.75" fill={isCasting ? '#93C5FD' : '#F4F4F5'} />
          <circle cx="22.2" cy="20" r="1.75" fill={isCasting ? '#93C5FD' : '#F4F4F5'} />
          <circle cx="14.3" cy="19.4" r="0.55" fill="#18181B" />
          <circle cx="22.7" cy="19.4" r="0.55" fill="#18181B" />
        </motion.g>
      )}

      {/* Nose & Mouth */}
      <path d="M17.2 22.4 L18.8 22.4 L18 23.4 Z" fill="#A1A1AA" />
      <path
        d={isAlert ? 'M16.2 25.5 Q18 23.8 19.8 25.5' : 'M15.8 24.1 Q18 25.6 20.2 24.1'}
        fill="none"
        stroke="#D4D4D8"
        strokeWidth="1.15"
        strokeLinecap="round"
      />

      {/* Tiny Typing Keyboard when Working */}
      {isWorking && (
        <g>
          <rect x="10.5" y="27.8" width="15" height="4.2" rx="1.4" fill="#3F3F46" stroke="#71717A" strokeWidth="0.8" />
          <motion.circle
            cx="14"
            cy="29.9"
            r="0.9"
            fill="#FBBF24"
            animate={{ opacity: [0.3, 1, 0.3] }}
            transition={{ duration: 0.35, repeat: Infinity }}
          />
          <motion.circle
            cx="18"
            cy="29.9"
            r="0.9"
            fill="#38BDF8"
            animate={{ opacity: [1, 0.3, 1] }}
            transition={{ duration: 0.35, repeat: Infinity }}
          />
          <motion.circle
            cx="22"
            cy="29.9"
            r="0.9"
            fill="#34D399"
            animate={{ opacity: [0.3, 1, 0.3] }}
            transition={{ duration: 0.45, repeat: Infinity }}
          />
        </g>
      )}

      {/* Water Cup when Hydrate Suggested */}
      {isHydrate && (
        <motion.g
          animate={{ y: [0, -1.6, 0], rotate: [-4, 5, -4] }}
          transition={{ duration: 1.1, repeat: Infinity }}
          style={{ transformOrigin: '29px 26px' }}
        >
          <path
            d="M25.5 22.5 L32 22.5 L31 30.2 Q28.8 31.2 26.5 30.2 Z"
            fill="#38BDF8"
            fillOpacity="0.9"
            stroke="#E0F2FE"
            strokeWidth="1"
          />
          <path d="M27.6 19.6 Q28.6 18.2 27.8 17" fill="none" stroke="#BAE6FD" strokeWidth="1" strokeLinecap="round" />
          <path d="M30.1 19.8 Q31 18.4 30.2 17.2" fill="none" stroke="#BAE6FD" strokeWidth="1" strokeLinecap="round" />
        </motion.g>
      )}

      {/* Floating Sparkle Heart when Petted (Happy) */}
      {isHappy && (
        <motion.path
          d="M28.5 11.2 C28.5 9.8, 30.5 9.6, 30.8 11 C31.1 9.6, 33.1 9.8, 33.1 11.2 C33.1 12.8, 30.8 14.2, 30.8 14.2 C30.8 14.2, 28.5 12.8, 28.5 11.2 Z"
          fill="#FCA5A5"
          animate={{ y: [1, -3, -5], opacity: [0.2, 1, 0] }}
          transition={{ duration: 1.3, repeat: Infinity }}
        />
      )}
    </motion.svg>
  );
}

function isIdleBlinkNeeded(mood: CompanionMood): boolean {
  return mood === 'idle' || mood === 'listening' || mood === 'working' || mood === 'hydrate' || mood === 'flow';
}

function LiquidOrbSvg({ mood, accentHex }: { mood: CompanionMood; accentHex?: string }) {
  const gradId = useId();
  const coreColor =
    mood === 'alert'
      ? '#EF4444'
      : mood === 'working'
        ? '#F59E0B'
        : mood === 'casting'
          ? '#7DD3FC'
          : mood === 'hydrate'
            ? '#38BDF8'
            : mood === 'happy'
              ? '#34D399'
              : mood === 'flow'
                ? '#E4E4E7'
                : mood === 'listening'
                  ? accentHex || '#38BDF8'
                  : '#D4D4D8';

  const orbitDuration =
    mood === 'working' || mood === 'flow'
      ? 1.4
      : mood === 'casting'
        ? 1.8
        : mood === 'alert'
          ? 0.9
          : 4.8;

  return (
    <svg viewBox="0 0 36 36" className="h-full w-full overflow-visible">
      <defs>
        <radialGradient id={gradId} cx="38%" cy="32%" r="68%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
          <stop offset="45%" stopColor={coreColor} stopOpacity="0.88" />
          <stop offset="100%" stopColor="#09090B" stopOpacity="0.95" />
        </radialGradient>
      </defs>

      {/* Outer precision orbital ring */}
      <motion.circle
        cx="18"
        cy="18"
        r="14.5"
        fill="none"
        stroke={coreColor}
        strokeOpacity={mood === 'idle' ? 0.28 : 0.65}
        strokeWidth="1.2"
        strokeDasharray={mood === 'flow' || mood === 'working' ? '14 8' : '22 14'}
        animate={{ rotate: 360 }}
        transition={{ duration: orbitDuration, repeat: Infinity, ease: 'linear' }}
        style={{ transformOrigin: '18px 18px' }}
      />

      {/* Secondary counter ring during active states */}
      {(mood === 'working' || mood === 'casting' || mood === 'alert') && (
        <motion.circle
          cx="18"
          cy="18"
          r="11.5"
          fill="none"
          stroke={coreColor}
          strokeOpacity="0.45"
          strokeWidth="1"
          strokeDasharray="6 6"
          animate={{ rotate: -360 }}
          transition={{ duration: orbitDuration * 1.4, repeat: Infinity, ease: 'linear' }}
          style={{ transformOrigin: '18px 18px' }}
        />
      )}

      {/* Liquid Core Sphere */}
      <motion.circle
        cx="18"
        cy="18"
        r="8.2"
        fill={`url(#${gradId})`}
        animate={
          mood === 'happy'
            ? { scale: [1, 1.18, 0.96, 1.1, 1] }
            : mood === 'listening'
              ? { scale: [0.92, 1.12, 0.96, 1.08, 0.92] }
              : mood === 'alert'
                ? { scale: [0.95, 1.16, 0.95] }
                : { scale: [0.96, 1.05, 0.96] }
        }
        transition={{
          duration: mood === 'alert' ? 0.55 : mood === 'listening' ? 0.9 : 2.6,
          repeat: Infinity,
          ease: 'easeInOut',
        }}
        style={{ transformOrigin: '18px 18px' }}
      />

      {/* Specular highlight dot */}
      <circle cx="15.4" cy="15.2" r="1.8" fill="#FFFFFF" fillOpacity="0.65" />
    </svg>
  );
}

function PixelBotSvg({ mood }: { mood: CompanionMood }) {
  const ledColor =
    mood === 'alert'
      ? '#F87171'
      : mood === 'working'
        ? '#FBBF24'
        : mood === 'casting'
          ? '#93C5FD'
          : mood === 'hydrate'
            ? '#38BDF8'
            : mood === 'happy'
              ? '#34D399'
              : mood === 'flow'
                ? '#F4F4F5'
                : mood === 'listening'
                  ? '#7DD3FC'
                  : '#E4E4E7';

  return (
    <motion.svg
      viewBox="0 0 36 36"
      className="h-full w-full overflow-visible"
      animate={
        mood === 'alert'
          ? { x: [-1.2, 1.2, -1.2] }
          : mood === 'listening'
            ? { y: [0, -1.5, 0] }
            : mood === 'happy'
              ? { y: [0, -2.2, 0] }
              : { y: [0, -0.6, 0] }
      }
      transition={{
        duration: mood === 'alert' ? 0.25 : mood === 'listening' ? 0.65 : 2.4,
        repeat: Infinity,
        ease: 'easeInOut',
      }}
    >
      {/* Antenna */}
      <line x1="18" y1="5.5" x2="18" y2="10" stroke="#71717A" strokeWidth="1.5" strokeLinecap="round" />
      <motion.circle
        cx="18"
        cy="4.8"
        r="2"
        fill={ledColor}
        animate={{ opacity: [0.45, 1, 0.45] }}
        transition={{ duration: mood === 'alert' ? 0.4 : 1.6, repeat: Infinity }}
      />

      {/* Titanium Chassis */}
      <rect
        x="6"
        y="10"
        width="24"
        height="19"
        rx="6"
        fill="#1C1D22"
        stroke="#71717A"
        strokeWidth="1.3"
      />
      {/* Side ear bolts */}
      <rect x="3.5" y="16.5" width="2.5" height="6" rx="1.2" fill="#52525B" />
      <rect x="30" y="16.5" width="2.5" height="6" rx="1.2" fill="#52525B" />

      {/* Dark Glass Visor */}
      <rect x="9" y="13" width="18" height="12.5" rx="3.5" fill="#09090B" stroke="#27272A" strokeWidth="1" />

      {/* LED Matrix Face */}
      {mood === 'happy' ? (
        <g fill="none" stroke={ledColor} strokeWidth="1.8" strokeLinecap="round">
          <path d="M12 20 L14 17.5 L16 20" />
          <path d="M20 20 L22 17.5 L24 20" />
        </g>
      ) : mood === 'alert' ? (
        <g fill={ledColor}>
          <rect x="17" y="15.2" width="2" height="5" rx="0.8" />
          <circle cx="18" cy="22.3" r="1.2" />
        </g>
      ) : mood === 'working' ? (
        <g>
          <motion.rect
            x="11.5"
            y="16.2"
            width="6"
            height="1.6"
            rx="0.8"
            fill={ledColor}
            animate={{ width: [4, 9, 5] }}
            transition={{ duration: 0.7, repeat: Infinity }}
          />
          <motion.rect
            x="11.5"
            y="19.2"
            width="10"
            height="1.6"
            rx="0.8"
            fill="#7DD3FC"
            animate={{ width: [11, 6, 12] }}
            transition={{ duration: 0.85, repeat: Infinity }}
          />
          <rect x="11.5" y="22.2" width="7" height="1.4" rx="0.7" fill="#52525B" />
        </g>
      ) : mood === 'hydrate' ? (
        <path
          d="M18 15.2 Q21.5 19.6 18 22.8 Q14.5 19.6 18 15.2 Z"
          fill={ledColor}
        />
      ) : mood === 'listening' ? (
        <g fill={ledColor}>
          <motion.rect
            x="12"
            y="17"
            width="2.2"
            height="5.5"
            rx="1"
            animate={{ scaleY: [0.5, 1.1, 0.5] }}
            transition={{ duration: 0.55, repeat: Infinity }}
            style={{ transformOrigin: '13.1px 22.5px' }}
          />
          <motion.rect
            x="16.9"
            y="15.5"
            width="2.2"
            height="7"
            rx="1"
            animate={{ scaleY: [1, 0.45, 1] }}
            transition={{ duration: 0.48, repeat: Infinity }}
            style={{ transformOrigin: '18px 22.5px' }}
          />
          <motion.rect
            x="21.8"
            y="17.5"
            width="2.2"
            height="5"
            rx="1"
            animate={{ scaleY: [0.6, 1.15, 0.6] }}
            transition={{ duration: 0.62, repeat: Infinity }}
            style={{ transformOrigin: '22.9px 22.5px' }}
          />
        </g>
      ) : mood === 'flow' ? (
        <g fill={ledColor}>
          <rect x="11.5" y="18" width="5.2" height="2.4" rx="1" />
          <rect x="19.3" y="18" width="5.2" height="2.4" rx="1" />
        </g>
      ) : (
        <motion.g
          animate={{ scaleY: [1, 1, 0.12, 1] }}
          transition={{ duration: 3.4, repeat: Infinity, times: [0, 0.9, 0.95, 1] }}
          style={{ transformOrigin: '18px 19.2px' }}
        >
          <rect x="12.5" y="17.3" width="3.2" height="3.8" rx="1.4" fill={ledColor} />
          <rect x="20.3" y="17.3" width="3.2" height="3.8" rx="1.4" fill={ledColor} />
        </motion.g>
      )}
    </motion.svg>
  );
}

export function CompanionSprite({
  preset,
  mood,
  size = 'sm',
  accentHex,
}: CompanionSpriteProps) {
  if (preset === 'none') return null;

  const px = SIZE_MAP[size];

  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: px, height: px }}
      aria-label={`赛博打工搭子 ${preset} · ${mood}`}
    >
      {preset === 'cat' && <CyberCatSvg mood={mood} />}
      {preset === 'orb' && <LiquidOrbSvg mood={mood} accentHex={accentHex} />}
      {preset === 'bot' && <PixelBotSvg mood={mood} />}
    </span>
  );
}
