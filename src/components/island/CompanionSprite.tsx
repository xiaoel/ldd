import { useId } from 'react';
import { motion } from 'framer-motion';
import type {
  BuiltinCompanionPreset,
  CustomCompanionItem,
  IslandLayoutSettings,
} from '@contracts/ipc';
import { useCompanionStore, type CompanionMood } from '@/stores/companion-store';

export type CompanionPreset = IslandLayoutSettings['companionPreset'];

export interface CompanionSpriteProps {
  preset: CompanionPreset;
  mood: CompanionMood;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  accentHex?: string;
  mouthOpen?: boolean;
  singEnergy?: number; // 0..1
  customCompanions?: CustomCompanionItem[];
}

export const BUILTIN_COMPANION_ITEMS: Array<{
  id: BuiltinCompanionPreset;
  label: string;
  desc: string;
}> = [
  { id: 'cat', label: '赛博打工猫', desc: '戴耳机听歌 / 安全帽搬砖 / 唱歌对口型' },
  { id: 'shiba', label: '元气软萌柴犬', desc: '橘白毛绒脸颊 / 粉嫩腮红 / 捧麦跟着唱' },
  { id: 'panda', label: '国宝小熊猫', desc: '圆耳黑眼圈 / 呆萌护眼 / 欢快麦霸领唱' },
  { id: 'orb', label: '极简液态光球', desc: '苹果级精密轨道 / 声纹律动光核呼吸' },
  { id: 'bot', label: '像素机甲助手', desc: '暗钛面罩 / 动态 LED 音符与声波矩阵' },
  { id: 'none', label: '关闭搭子', desc: '保留纯极简呼吸微光点' },
];

export function resolveCompanionDisplayName(
  preset: CompanionPreset,
  customCompanions?: CustomCompanionItem[],
): string {
  if (preset.startsWith('custom:')) {
    const customId = preset.slice('custom:'.length);
    const pool = customCompanions ?? useCompanionStore.getState().customCompanions;
    const matched = pool.find((item) => item.id === customId);
    if (matched?.name?.trim()) {
      return matched.name.trim();
    }
    return '自定义搭子';
  }
  const builtin = BUILTIN_COMPANION_ITEMS.find((item) => item.id === preset);
  return builtin?.label ?? '赛博打工猫';
}

const SIZE_MAP: Record<'sm' | 'md' | 'lg' | 'xl', number> = {
  sm: 24,
  md: 32,
  lg: 44,
  xl: 72,
};

function clampEnergy(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function isIdleBlinkNeeded(mood: CompanionMood): boolean {
  return (
    mood === 'idle' ||
    mood === 'listening' ||
    mood === 'working' ||
    mood === 'hydrate' ||
    mood === 'flow'
  );
}

function getCharacterMotion(mood: CompanionMood) {
  if (mood === 'singing') {
    return {
      animate: {
        y: [0, -1.4, 0],
        rotate: [-3.5, 3.5, -3.5],
      },
      transition: {
        duration: 0.72,
        repeat: Infinity,
        ease: 'easeInOut' as const,
      },
    };
  }
  if (mood === 'listening') {
    return {
      animate: { rotate: [-4, 4, -4], y: [0, -1, 0] },
      transition: { duration: 0.72, repeat: Infinity, ease: 'easeInOut' as const },
    };
  }
  if (mood === 'working') {
    return {
      animate: { y: [0, -1.2, 0] },
      transition: { duration: 0.36, repeat: Infinity, ease: 'easeInOut' as const },
    };
  }
  if (mood === 'flow') {
    return {
      animate: { y: [0, -1.5, 0], scale: [1, 1.03, 1] },
      transition: { duration: 0.36, repeat: Infinity, ease: 'easeInOut' as const },
    };
  }
  if (mood === 'alert') {
    return {
      animate: { x: [-1.2, 1.2, -1.2] },
      transition: { duration: 0.24, repeat: Infinity, ease: 'easeInOut' as const },
    };
  }
  if (mood === 'happy') {
    return {
      animate: { y: [0, -2, 0], scale: [1, 1.06, 1] },
      transition: { duration: 2.8, repeat: Infinity, ease: 'easeInOut' as const },
    };
  }
  if (mood === 'hydrate') {
    return {
      animate: { rotate: [-2.5, 2.5, -2.5] },
      transition: { duration: 1.4, repeat: Infinity, ease: 'easeInOut' as const },
    };
  }
  return {
    animate: { y: [0, -0.8, 0] },
    transition: { duration: 2.8, repeat: Infinity, ease: 'easeInOut' as const },
  };
}

function CastingAura() {
  return (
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
  );
}

function ListeningHeadphones() {
  return (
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
  );
}

function WorkingHelmet() {
  return (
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
  );
}

function WorkingKeyboard() {
  return (
    <g>
      <rect
        x="10.5"
        y="27.8"
        width="15"
        height="4.2"
        rx="1.4"
        fill="#3F3F46"
        stroke="#71717A"
        strokeWidth="0.8"
      />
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
  );
}

function FlowHeadband() {
  return (
    <g>
      <path
        d="M8.5 15.5 Q18 13.5 27.5 15.5"
        fill="none"
        stroke="#E4E4E7"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="18" cy="14.5" r="1.4" fill="#38BDF8" />
      <motion.path
        d="M29.8 14.5 Q31.6 17.4 29.8 18.6 Q28 17.4 29.8 14.5 Z"
        fill="#7DD3FC"
        animate={{ y: [0, 2, 0], opacity: [0.6, 1, 0.6] }}
        transition={{ duration: 0.9, repeat: Infinity }}
      />
    </g>
  );
}

function AlertBeacon() {
  return (
    <motion.g
      animate={{ opacity: [0.35, 1, 0.35] }}
      transition={{ duration: 0.5, repeat: Infinity }}
    >
      <circle cx="18" cy="7" r="3" fill="#EF4444" />
      <circle cx="18" cy="7" r="5.2" fill="#EF4444" fillOpacity="0.28" />
    </motion.g>
  );
}

function HydrateCup() {
  return (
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
      <path
        d="M27.6 19.6 Q28.6 18.2 27.8 17"
        fill="none"
        stroke="#BAE6FD"
        strokeWidth="1"
        strokeLinecap="round"
      />
      <path
        d="M30.1 19.8 Q31 18.4 30.2 17.2"
        fill="none"
        stroke="#BAE6FD"
        strokeWidth="1"
        strokeLinecap="round"
      />
    </motion.g>
  );
}

function HappyHeart() {
  return (
    <motion.path
      d="M28.5 11.2 C28.5 9.8, 30.5 9.6, 30.8 11 C31.1 9.6, 33.1 9.8, 33.1 11.2 C33.1 12.8, 30.8 14.2, 30.8 14.2 C30.8 14.2, 28.5 12.8, 28.5 11.2 Z"
      fill="#FCA5A5"
      animate={{ y: [1, -3, -5], opacity: [0.2, 1, 0] }}
      transition={{ duration: 1.3, repeat: Infinity }}
    />
  );
}

function SingingNotesSvg({
  accentHex,
  detailed,
}: {
  accentHex?: string;
  detailed: boolean;
}) {
  const noteColorA = accentHex || '#F472B6';
  const noteColorB = '#38BDF8';
  const rise = 3.6;

  return (
    <g className="pointer-events-none">
      {/* Primary eighth note on top-right */}
      <motion.g
        animate={{
          y: [1, -rise, -rise - 1.5],
          opacity: [0.35, 1, 0],
          rotate: [-8, 8, -4],
        }}
        transition={{ duration: 1.35, repeat: Infinity, ease: 'easeOut' }}
        style={{ transformOrigin: '30px 10px' }}
      >
        <ellipse cx="29.4" cy="11.2" rx="1.45" ry="1.05" fill={noteColorA} transform="rotate(-18 29.4 11.2)" />
        <path
          d="M30.6 10.9 L30.6 6.2 L33.1 7.2"
          fill="none"
          stroke={noteColorA}
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </motion.g>

      {/* Secondary note on top-left */}
      <motion.g
        animate={{
          y: [1.5, -rise * 0.9, -rise - 1.2],
          opacity: [0.2, 0.95, 0],
          rotate: [6, -6, 4],
        }}
        transition={{ duration: 1.65, delay: 0.45, repeat: Infinity, ease: 'easeOut' }}
        style={{ transformOrigin: '6px 11px' }}
      >
        <circle cx="4.8" cy="12" r="1.15" fill={noteColorB} />
        <path
          d="M5.7 11.8 L5.7 7.6 L7.8 8.4"
          fill="none"
          stroke={noteColorB}
          strokeWidth="1.15"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </motion.g>

      {/* Extra beamed double note + sparkle for lg/xl */}
      {detailed && (
        <motion.g
          animate={{
            y: [0.5, -rise - 1, -rise - 2.6],
            opacity: [0, 0.9, 0],
            scale: [0.85, 1.08, 0.9],
          }}
          transition={{ duration: 1.9, delay: 0.85, repeat: Infinity, ease: 'easeOut' }}
          style={{ transformOrigin: '26px 6px' }}
        >
          <path
            d="M23.2 5.4 L23.2 2.4 L26.4 1.8 L26.4 4.8"
            fill="none"
            stroke="#FBBF24"
            strokeWidth="1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="22.4" cy="5.6" r="0.9" fill="#FBBF24" />
          <circle cx="25.6" cy="5.0" r="0.9" fill="#FBBF24" />
        </motion.g>
      )}
    </g>
  );
}

function HandheldMicSvg({
  mouthOpen,
  detailed,
  energy,
}: {
  mouthOpen: boolean;
  detailed: boolean;
  energy: number;
}) {
  return (
    <motion.g
      animate={{ rotate: [-23, -17, -23] }}
      transition={{ duration: 0.72, repeat: Infinity, ease: 'easeInOut' }}
      style={{ transformOrigin: '26.5px 27.5px' }}
    >
      <motion.g
        animate={{ scale: mouthOpen ? 1.04 + energy * 0.06 : 1 }}
        transition={{ type: 'spring', stiffness: 440, damping: 18 }}
        style={{ transformOrigin: '26.5px 26.5px' }}
      >
        {/* Mic stem */}
        <rect x="25.6" y="25.6" width="2.1" height="5.6" rx="1.05" fill="#52525B" stroke="#A1A1AA" strokeWidth="0.55" />
        {/* Mic head */}
        <circle cx="26.6" cy="24.2" r="2.5" fill="#E4E4E7" stroke="#71717A" strokeWidth="0.7" />
        {detailed && (
          <>
            <line x1="24.5" y1="24.2" x2="28.7" y2="24.2" stroke="#71717A" strokeWidth="0.65" />
            <circle cx="25.8" cy="23.3" r="0.55" fill="#FFFFFF" fillOpacity="0.85" />
          </>
        )}
      </motion.g>
    </motion.g>
  );
}

function CyberCatSvg({
  mood,
  mouthOpen = false,
  singEnergy = 0,
  accentHex,
  detailed,
}: {
  mood: CompanionMood;
  mouthOpen?: boolean;
  singEnergy?: number;
  accentHex?: string;
  detailed: boolean;
}) {
  const isAlert = mood === 'alert';
  const isWorking = mood === 'working';
  const isListening = mood === 'listening';
  const isFlow = mood === 'flow';
  const isHydrate = mood === 'hydrate';
  const isHappy = mood === 'happy';
  const isCasting = mood === 'casting';
  const isSinging = mood === 'singing';

  const energy = clampEnergy(singEnergy);
  const bodyMotion = getCharacterMotion(mood);

  return (
    <motion.svg
      viewBox="0 0 36 36"
      className="h-full w-full overflow-visible"
      animate={bodyMotion.animate}
      transition={bodyMotion.transition}
    >
      {isCasting && <CastingAura />}
      {isListening && <ListeningHeadphones />}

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
      <path d="M10 13.8 L10.2 10.2 L13.4 12.4 Z" fill="#52525B" />
      <path d="M26 13.8 L25.8 10.2 L22.6 12.4 Z" fill="#52525B" />

      {/* Main Round Obsidian-Silver Cat Head */}
      <motion.g
        animate={
          isSinging
            ? {
                scaleY: mouthOpen ? 1 + 0.04 + energy * 0.05 : 1,
                scaleX: mouthOpen ? 1 - 0.015 : 1,
                y: mouthOpen ? -(0.4 + energy * 1.1) : 0,
              }
            : { scaleX: 1, scaleY: 1, y: 0 }
        }
        transition={{ type: 'spring', stiffness: 460, damping: 20 }}
        style={{ transformOrigin: '18px 23px' }}
      >
        <ellipse
          cx="18"
          cy="20.5"
          rx="11"
          ry="9.6"
          fill="#1F2024"
          stroke={
            isAlert
              ? '#F87171'
              : isCasting
                ? '#93C5FD'
                : isSinging
                  ? accentHex || '#F472B6'
                  : '#A1A1AA'
          }
          strokeWidth="1.2"
        />

        {isWorking && <WorkingHelmet />}
        {isFlow && <FlowHeadband />}
        {isAlert && <AlertBeacon />}

        {/* Rosy Blush in happy / singing */}
        {(isHappy || isSinging) && (
          <g fill="#FDA4AF" fillOpacity={isSinging ? 0.55 : 0.42}>
            <ellipse cx="11.2" cy="22.8" rx="1.7" ry="0.95" />
            <ellipse cx="24.8" cy="22.8" rx="1.7" ry="0.95" />
          </g>
        )}

        {/* Eyes by Mood */}
        {isHappy || (isSinging && mouthOpen) ? (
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
        <path d="M17.2 22.3 L18.8 22.3 L18 23.3 Z" fill={isSinging ? '#FDA4AF' : '#A1A1AA'} />
        {isSinging ? (
          mouthOpen ? (
            <g>
              <ellipse
                cx="18"
                cy="25.4"
                rx={1.85 + energy * 0.45}
                ry={1.7 + energy * 0.75}
                fill="#BE123C"
                stroke="#FDA4AF"
                strokeWidth="0.7"
              />
              <ellipse cx="18" cy="26.2" rx="1.15" ry="0.7" fill="#FB7185" />
            </g>
          ) : (
            <path
              d="M15.3 24.3 Q16.65 25.5 18 24.15 Q19.35 25.5 20.7 24.3"
              fill="none"
              stroke="#E4E4E7"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          )
        ) : (
          <path
            d={isAlert ? 'M16.2 25.5 Q18 23.8 19.8 25.5' : 'M15.8 24.1 Q18 25.6 20.2 24.1'}
            fill="none"
            stroke="#D4D4D8"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        )}
      </motion.g>

      {isWorking && <WorkingKeyboard />}
      {isHydrate && <HydrateCup />}
      {isHappy && <HappyHeart />}
      {isSinging && (
        <>
          <HandheldMicSvg mouthOpen={mouthOpen} detailed={detailed} energy={energy} />
          <SingingNotesSvg accentHex={accentHex} detailed={detailed} />
        </>
      )}
    </motion.svg>
  );
}

function ShibaSvg({
  mood,
  mouthOpen = false,
  singEnergy = 0,
  accentHex,
  detailed,
}: {
  mood: CompanionMood;
  mouthOpen?: boolean;
  singEnergy?: number;
  accentHex?: string;
  detailed: boolean;
}) {
  const isAlert = mood === 'alert';
  const isWorking = mood === 'working';
  const isListening = mood === 'listening';
  const isFlow = mood === 'flow';
  const isHydrate = mood === 'hydrate';
  const isHappy = mood === 'happy';
  const isCasting = mood === 'casting';
  const isSinging = mood === 'singing';

  const energy = clampEnergy(singEnergy);
  const bodyMotion = getCharacterMotion(mood);

  return (
    <motion.svg
      viewBox="0 0 36 36"
      className="h-full w-full overflow-visible"
      animate={bodyMotion.animate}
      transition={bodyMotion.transition}
    >
      {isCasting && <CastingAura />}
      {isListening && <ListeningHeadphones />}

      {/* Shiba Triangular Ears */}
      <path
        d={isAlert ? 'M8.2 15.2 L6.2 6.2 L14.6 11.4 Z' : 'M8.6 15.2 L7.6 7.4 L14.8 11.8 Z'}
        fill="#EA8C38"
        stroke="#C26A22"
        strokeWidth="1"
        strokeLinejoin="round"
      />
      <path
        d={isAlert ? 'M27.8 15.2 L29.8 6.2 L21.4 11.4 Z' : 'M27.4 15.2 L28.4 7.4 L21.2 11.8 Z'}
        fill="#EA8C38"
        stroke="#C26A22"
        strokeWidth="1"
        strokeLinejoin="round"
      />
      {/* Warm Inner Ears */}
      <path d="M9.7 13.8 L9.3 9.7 L13.1 12.1 Z" fill="#FED7AA" />
      <path d="M26.3 13.8 L26.7 9.7 L22.9 12.1 Z" fill="#FED7AA" />

      <motion.g
        animate={
          isSinging
            ? {
                scaleY: mouthOpen ? 1 + 0.045 + energy * 0.05 : 1,
                scaleX: mouthOpen ? 1 - 0.015 : 1,
                y: mouthOpen ? -(0.4 + energy * 1.1) : 0,
              }
            : { scaleX: 1, scaleY: 1, y: 0 }
        }
        transition={{ type: 'spring', stiffness: 460, damping: 20 }}
        style={{ transformOrigin: '18px 23px' }}
      >
        {/* Shiba Chubby Orange Head */}
        <ellipse
          cx="18"
          cy="20.6"
          rx="11.2"
          ry="9.6"
          fill="#EA8C38"
          stroke={isAlert ? '#F87171' : isCasting ? '#93C5FD' : '#FDBA74'}
          strokeWidth="1.05"
        />

        {/* Classic Cream-White Urajiro Face Mask */}
        <path
          d="M7.3 20.6 C7.6 26.8, 12.2 30.1, 18 30.1 C23.8 30.1, 28.4 26.8, 28.7 20.6 C26.2 19.7, 23.2 20.6, 21.3 22 C19.5 20.1, 16.5 20.1, 14.7 22 C12.8 20.6, 9.8 19.7, 7.3 20.6 Z"
          fill="#FFFBEB"
        />

        {/* Iconic Shiba Cream Eyebrow Dots */}
        <ellipse cx="13.6" cy="16.4" rx="1.45" ry="0.85" fill="#FEF3C7" />
        <ellipse cx="22.4" cy="16.4" rx="1.45" ry="0.85" fill="#FEF3C7" />

        {isWorking && <WorkingHelmet />}
        {isFlow && <FlowHeadband />}
        {isAlert && <AlertBeacon />}

        {/* Soft Coral Cheek Blush */}
        <g fill="#FB7185" fillOpacity={isHappy || isSinging ? 0.58 : 0.34}>
          <ellipse cx="10.8" cy="23.1" rx="1.8" ry="1.05" />
          <ellipse cx="25.2" cy="23.1" rx="1.8" ry="1.05" />
        </g>

        {/* Eyes */}
        {isHappy || (isSinging && mouthOpen) ? (
          <g fill="none" stroke="#291D18" strokeWidth="1.65" strokeLinecap="round">
            <path d="M11.6 20.1 Q13.6 17.8 15.6 20.1" />
            <path d="M20.4 20.1 Q22.4 17.8 24.4 20.1" />
          </g>
        ) : isAlert ? (
          <g>
            <circle cx="13.6" cy="19.7" r="2.2" fill="#FFFFFF" stroke="#291D18" strokeWidth="0.6" />
            <circle cx="22.4" cy="19.7" r="2.2" fill="#FFFFFF" stroke="#291D18" strokeWidth="0.6" />
            <circle cx="13.6" cy="19.7" r="0.95" fill="#DC2626" />
            <circle cx="22.4" cy="19.7" r="0.95" fill="#DC2626" />
          </g>
        ) : (
          <motion.g
            animate={
              isIdleBlinkNeeded(mood)
                ? { scaleY: [1, 1, 1, 0.12, 1] }
                : { scaleY: 1 }
            }
            transition={{ duration: 3.8, repeat: Infinity, times: [0, 0.88, 0.92, 0.96, 1] }}
            style={{ transformOrigin: '18px 19.8px' }}
          >
            <circle cx="13.6" cy="19.8" r="1.7" fill="#291D18" />
            <circle cx="22.4" cy="19.8" r="1.7" fill="#291D18" />
            <circle cx="14.15" cy="19.2" r="0.55" fill="#FFFFFF" />
            <circle cx="22.95" cy="19.2" r="0.55" fill="#FFFFFF" />
          </motion.g>
        )}

        {/* Nose */}
        <ellipse cx="18" cy="22.4" rx="1.45" ry="1.0" fill="#291D18" />
        {detailed && <ellipse cx="17.6" cy="22.1" rx="0.45" ry="0.25" fill="#78716C" />}

        {/* Mouth */}
        {isSinging ? (
          mouthOpen ? (
            <g>
              <ellipse
                cx="18"
                cy="25.5"
                rx={1.9 + energy * 0.45}
                ry={1.75 + energy * 0.75}
                fill="#9F1239"
                stroke="#291D18"
                strokeWidth="0.65"
              />
              <ellipse cx="18" cy="26.3" rx="1.2" ry="0.7" fill="#FB7185" />
            </g>
          ) : (
            <path
              d="M15.4 24.4 Q16.7 25.6 18 24.2 Q19.3 25.6 20.6 24.4"
              fill="none"
              stroke="#451A03"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          )
        ) : (
          <path
            d={
              isAlert
                ? 'M16 25.8 Q18 24.2 20 25.8'
                : 'M15.6 24.3 Q16.8 25.4 18 24.1 Q19.2 25.4 20.4 24.3'
            }
            fill="none"
            stroke="#451A03"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        )}
      </motion.g>

      {isWorking && <WorkingKeyboard />}
      {isHydrate && <HydrateCup />}
      {isHappy && <HappyHeart />}
      {isSinging && (
        <>
          <HandheldMicSvg mouthOpen={mouthOpen} detailed={detailed} energy={energy} />
          <SingingNotesSvg accentHex={accentHex} detailed={detailed} />
        </>
      )}
    </motion.svg>
  );
}

function PandaSvg({
  mood,
  mouthOpen = false,
  singEnergy = 0,
  accentHex,
  detailed,
}: {
  mood: CompanionMood;
  mouthOpen?: boolean;
  singEnergy?: number;
  accentHex?: string;
  detailed: boolean;
}) {
  const isAlert = mood === 'alert';
  const isWorking = mood === 'working';
  const isListening = mood === 'listening';
  const isFlow = mood === 'flow';
  const isHydrate = mood === 'hydrate';
  const isHappy = mood === 'happy';
  const isCasting = mood === 'casting';
  const isSinging = mood === 'singing';

  const energy = clampEnergy(singEnergy);
  const bodyMotion = getCharacterMotion(mood);

  return (
    <motion.svg
      viewBox="0 0 36 36"
      className="h-full w-full overflow-visible"
      animate={bodyMotion.animate}
      transition={bodyMotion.transition}
    >
      {isCasting && <CastingAura />}
      {isListening && <ListeningHeadphones />}

      {/* Fluffy Round Black Panda Ears */}
      <circle cx="9.6" cy="10.4" r="4.0" fill="#18181B" stroke="#3F3F46" strokeWidth="0.7" />
      <circle cx="26.4" cy="10.4" r="4.0" fill="#18181B" stroke="#3F3F46" strokeWidth="0.7" />
      {detailed && (
        <>
          <circle cx="9.8" cy="10.7" r="1.7" fill="#27272A" />
          <circle cx="26.2" cy="10.7" r="1.7" fill="#27272A" />
        </>
      )}

      <motion.g
        animate={
          isSinging
            ? {
                scaleY: mouthOpen ? 1 + 0.045 + energy * 0.05 : 1,
                scaleX: mouthOpen ? 1 - 0.015 : 1,
                y: mouthOpen ? -(0.4 + energy * 1.1) : 0,
              }
            : { scaleX: 1, scaleY: 1, y: 0 }
        }
        transition={{ type: 'spring', stiffness: 460, damping: 20 }}
        style={{ transformOrigin: '18px 23px' }}
      >
        {/* Snow-White Plump Panda Face */}
        <ellipse
          cx="18"
          cy="20.6"
          rx="11.2"
          ry="9.6"
          fill="#FAFAFA"
          stroke={isAlert ? '#F87171' : isCasting ? '#93C5FD' : '#D4D4D8'}
          strokeWidth="1.05"
        />

        {isWorking && <WorkingHelmet />}
        {isFlow && <FlowHeadband />}
        {isAlert && <AlertBeacon />}

        {/* Iconic Tilted Black Eye Patches */}
        <ellipse
          cx="13.2"
          cy="19.8"
          rx="3.05"
          ry="3.65"
          fill="#18181B"
          transform="rotate(-16 13.2 19.8)"
        />
        <ellipse
          cx="22.8"
          cy="19.8"
          rx="3.05"
          ry="3.65"
          fill="#18181B"
          transform="rotate(16 22.8 19.8)"
        />

        {/* Rosy Cheek Blushes */}
        <g fill="#FDA4AF" fillOpacity={isHappy || isSinging ? 0.72 : 0.45}>
          <ellipse cx="9.8" cy="23.5" rx="1.75" ry="1.0" />
          <ellipse cx="26.2" cy="23.5" rx="1.75" ry="1.0" />
        </g>

        {/* Expressive Eyes inside Black Patches */}
        {isHappy || (isSinging && mouthOpen) ? (
          <g fill="none" stroke="#FAFAFA" strokeWidth="1.5" strokeLinecap="round">
            <path d="M11.6 20 Q13.2 18.2 14.8 20" />
            <path d="M21.2 20 Q22.8 18.2 24.4 20" />
          </g>
        ) : isAlert ? (
          <g>
            <circle cx="13.3" cy="19.7" r="1.9" fill="#FEF2F2" />
            <circle cx="22.7" cy="19.7" r="1.9" fill="#FEF2F2" />
            <circle cx="13.3" cy="19.7" r="0.85" fill="#DC2626" />
            <circle cx="22.7" cy="19.7" r="0.85" fill="#DC2626" />
          </g>
        ) : (
          <motion.g
            animate={
              isIdleBlinkNeeded(mood)
                ? { scaleY: [1, 1, 1, 0.12, 1] }
                : { scaleY: 1 }
            }
            transition={{ duration: 3.8, repeat: Infinity, times: [0, 0.88, 0.92, 0.96, 1] }}
            style={{ transformOrigin: '18px 19.7px' }}
          >
            <circle cx="13.4" cy="19.6" r="1.45" fill="#FAFAFA" />
            <circle cx="22.6" cy="19.6" r="1.45" fill="#FAFAFA" />
            <circle cx="13.8" cy="19.2" r="0.55" fill="#18181B" />
            <circle cx="23.0" cy="19.2" r="0.55" fill="#18181B" />
          </motion.g>
        )}

        {/* Panda Nose */}
        <ellipse cx="18" cy="22.4" rx="1.45" ry="0.95" fill="#18181B" />

        {/* Mouth */}
        {isSinging ? (
          mouthOpen ? (
            <g>
              <ellipse
                cx="18"
                cy="25.4"
                rx={1.85 + energy * 0.45}
                ry={1.7 + energy * 0.75}
                fill="#BE123C"
                stroke="#18181B"
                strokeWidth="0.6"
              />
              <ellipse cx="18" cy="26.2" rx="1.15" ry="0.65" fill="#FB7185" />
            </g>
          ) : (
            <path
              d="M15.4 24.3 Q16.7 25.5 18 24.1 Q19.3 25.5 20.6 24.3"
              fill="none"
              stroke="#27272A"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          )
        ) : (
          <path
            d={
              isAlert
                ? 'M16 25.8 Q18 24.2 20 25.8'
                : 'M15.7 24.2 Q16.85 25.3 18 24.1 Q19.15 25.3 20.3 24.2'
            }
            fill="none"
            stroke="#27272A"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        )}
      </motion.g>

      {isWorking && <WorkingKeyboard />}
      {isHydrate && <HydrateCup />}
      {isHappy && <HappyHeart />}
      {isSinging && (
        <>
          <HandheldMicSvg mouthOpen={mouthOpen} detailed={detailed} energy={energy} />
          <SingingNotesSvg accentHex={accentHex} detailed={detailed} />
        </>
      )}
    </motion.svg>
  );
}

function LiquidOrbSvg({
  mood,
  accentHex,
  mouthOpen = false,
  singEnergy = 0,
  detailed,
}: {
  mood: CompanionMood;
  accentHex?: string;
  mouthOpen?: boolean;
  singEnergy?: number;
  detailed: boolean;
}) {
  const gradId = useId();
  const isSinging = mood === 'singing';
  const energy = clampEnergy(singEnergy);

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
                : mood === 'singing'
                  ? accentHex || '#F472B6'
                  : mood === 'listening'
                    ? accentHex || '#38BDF8'
                    : '#D4D4D8';

  const orbitDuration =
    mood === 'working' || mood === 'flow'
      ? 1.4
      : mood === 'singing'
        ? 1.6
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

      {/* Voiceprint pulse ring during singing */}
      {isSinging && (
        <motion.circle
          cx="18"
          cy="18"
          r={10.8}
          fill="none"
          stroke={coreColor}
          strokeWidth={mouthOpen ? 1.35 : 0.9}
          animate={{
            scale: mouthOpen ? 1.1 + energy * 0.16 : 0.98 + energy * 0.04,
            opacity: mouthOpen ? 0.78 : 0.35,
          }}
          transition={{ type: 'spring', stiffness: 380, damping: 20 }}
          style={{ transformOrigin: '18px 18px' }}
        />
      )}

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
          isSinging
            ? {
                scale: mouthOpen ? 1.05 + energy * 0.14 : 0.97 + energy * 0.05,
                y: mouthOpen ? -(0.5 + energy * 0.9) : 0,
              }
            : mood === 'happy'
              ? { scale: [1, 1.18, 0.96, 1.1, 1] }
              : mood === 'listening'
                ? { scale: [0.92, 1.12, 0.96, 1.08, 0.92] }
                : mood === 'alert'
                  ? { scale: [0.95, 1.16, 0.95] }
                  : { scale: [0.96, 1.05, 0.96] }
        }
        transition={
          isSinging
            ? { type: 'spring', stiffness: 420, damping: 18 }
            : {
                duration: mood === 'alert' ? 0.55 : mood === 'listening' ? 0.9 : 2.6,
                repeat: Infinity,
                ease: 'easeInOut',
              }
        }
        style={{ transformOrigin: '18px 18px' }}
      />

      {/* Singing voice waveform / mouth arc inside orb */}
      {isSinging ? (
        mouthOpen ? (
          <g>
            <path
              d="M14.2 19 Q18 22.8 21.8 19"
              fill="#FFFFFF"
              fillOpacity="0.88"
            />
            {detailed && (
              <>
                <circle cx="15.4" cy="16.4" r="0.85" fill="#FFFFFF" fillOpacity="0.9" />
                <circle cx="20.6" cy="16.4" r="0.85" fill="#FFFFFF" fillOpacity="0.9" />
              </>
            )}
          </g>
        ) : (
          <path
            d="M14.8 19.3 Q18 20.9 21.2 19.3"
            fill="none"
            stroke="#FFFFFF"
            strokeOpacity="0.88"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        )
      ) : (
        <circle cx="15.4" cy="15.2" r="1.8" fill="#FFFFFF" fillOpacity="0.65" />
      )}

      {isSinging && (
        <SingingNotesSvg accentHex={accentHex || '#F472B6'} detailed={detailed} />
      )}
    </svg>
  );
}

function PixelBotSvg({
  mood,
  mouthOpen = false,
  singEnergy = 0,
  accentHex,
  detailed,
}: {
  mood: CompanionMood;
  mouthOpen?: boolean;
  singEnergy?: number;
  accentHex?: string;
  detailed: boolean;
}) {
  const isSinging = mood === 'singing';
  const energy = clampEnergy(singEnergy);
  const bodyMotion = getCharacterMotion(mood);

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
                : mood === 'singing'
                  ? '#F472B6'
                  : mood === 'listening'
                    ? '#7DD3FC'
                    : '#E4E4E7';

  return (
    <motion.svg
      viewBox="0 0 36 36"
      className="h-full w-full overflow-visible"
      animate={bodyMotion.animate}
      transition={bodyMotion.transition}
    >
      <motion.g
        animate={
          isSinging
            ? {
                scale: mouthOpen ? 1 + 0.03 + energy * 0.05 : 1 + energy * 0.015,
                y: mouthOpen ? -(0.5 + energy * 1.1) : 0,
              }
            : { scale: 1, y: 0 }
        }
        transition={{ type: 'spring', stiffness: 460, damping: 20 }}
        style={{ transformOrigin: '18px 22px' }}
      >
        {/* Antenna */}
      <line x1="18" y1="5.5" x2="18" y2="10" stroke="#71717A" strokeWidth="1.5" strokeLinecap="round" />
      <motion.circle
        cx="18"
        cy="4.8"
        r="2"
        fill={ledColor}
        animate={{ opacity: [0.45, 1, 0.45] }}
        transition={{ duration: isSinging || mood === 'alert' ? 0.4 : 1.6, repeat: Infinity }}
      />

      {/* Titanium Chassis */}
      <rect
        x="6"
        y="10"
        width="24"
        height="19"
        rx="6"
        fill="#1C1D22"
        stroke={isSinging ? '#F472B6' : '#71717A'}
        strokeWidth="1.3"
      />
      {/* Side ear bolts */}
      <rect x="3.5" y="16.5" width="2.5" height="6" rx="1.2" fill="#52525B" />
      <rect x="30" y="16.5" width="2.5" height="6" rx="1.2" fill="#52525B" />

      {/* Dark Glass Visor */}
      <rect x="9" y="13" width="18" height="12.5" rx="3.5" fill="#09090B" stroke="#27272A" strokeWidth="1" />

      {/* LED Matrix Face */}
      {isSinging ? (
        <g>
          {/* Joyful singing eyes */}
          <path
            d="M11.8 17.5 L13.5 15.6 L15.2 17.5"
            fill="none"
            stroke="#7DD3FC"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M20.8 17.5 L22.5 15.6 L24.2 17.5"
            fill="none"
            stroke="#7DD3FC"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Singing LED mouth / voice bars */}
          {mouthOpen ? (
            <g fill={ledColor}>
              <rect x="13" y="20.4" width="1.8" height={2.4 + energy * 1.2} rx="0.8" />
              <rect x="15.9" y="19.6" width="4.2" height={3.2 + energy * 1.4} rx="1.2" />
              <rect x="21.2" y="20.4" width="1.8" height={2.4 + energy * 1.2} rx="0.8" />
            </g>
          ) : (
            <rect x="13.8" y="21" width="8.4" height="1.5" rx="0.75" fill={ledColor} />
          )}
        </g>
      ) : mood === 'happy' ? (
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
        <path d="M18 15.2 Q21.5 19.6 18 22.8 Q14.5 19.6 18 15.2 Z" fill={ledColor} />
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
      </motion.g>

      {isSinging && (
        <SingingNotesSvg accentHex={accentHex || '#F472B6'} detailed={detailed} />
      )}
    </motion.svg>
  );
}

function CustomCompanionSprite({
  item,
  mood,
  px,
  accentHex,
  mouthOpen = false,
  singEnergy = 0,
  detailed,
}: {
  item: CustomCompanionItem;
  mood: CompanionMood;
  px: number;
  accentHex?: string;
  mouthOpen?: boolean;
  singEnergy?: number;
  detailed: boolean;
}) {
  const isSinging = mood === 'singing';
  const energy = clampEnergy(singEnergy);
  const showOpenFrame = isSinging && mouthOpen && Boolean(item.singOpenImageDataUrl);
  const bodyMotion = getCharacterMotion(mood);

  const ringClass =
    mood === 'alert'
      ? 'ring-red-400/80'
      : mood === 'working'
        ? 'ring-amber-400/65'
        : mood === 'casting'
          ? 'ring-sky-400/75'
          : mood === 'happy'
            ? 'ring-emerald-300/70'
            : isSinging
              ? 'ring-pink-400/75'
              : 'ring-white/20';

  return (
    <motion.div
      className="relative flex h-full w-full items-center justify-center overflow-visible"
      animate={bodyMotion.animate}
      transition={bodyMotion.transition}
    >
      {/* Rhythmic squash-and-stretch image capsule */}
      <motion.div
        className={`relative h-full w-full overflow-hidden rounded-full bg-zinc-900/80 ring-1 ${ringClass}`}
        animate={
          isSinging
            ? {
                scaleX: mouthOpen ? 1 + 0.03 + energy * 0.06 : 1 + energy * 0.015,
                scaleY: mouthOpen ? 1 + 0.05 + energy * 0.08 : 1 - energy * 0.015,
                y: mouthOpen ? -(0.8 + energy * 1.8) : 0,
              }
            : { scaleX: 1, scaleY: 1, y: 0 }
        }
        transition={{ type: 'spring', stiffness: 460, damping: 17 }}
        style={{
          transformOrigin: '50% 82%',
          boxShadow: isSinging
            ? `0 0 ${detailed ? 14 : 8}px ${accentHex || 'rgba(244,114,182,0.45)'}`
            : undefined,
        }}
      >
        <img
          src={item.idleImageDataUrl}
          alt={item.name}
          draggable={false}
          className="h-full w-full select-none object-cover"
          style={{ opacity: showOpenFrame ? 0 : 1 }}
        />
        {item.singOpenImageDataUrl && (
          <img
            src={item.singOpenImageDataUrl}
            alt={`${item.name} 唱歌张嘴`}
            draggable={false}
            className="absolute inset-0 h-full w-full select-none object-cover"
            style={{ opacity: showOpenFrame ? 1 : 0 }}
          />
        )}
      </motion.div>

      {/* Floating colorful music note particles (pointer-events-none) */}
      {isSinging && (
        <svg
          viewBox="0 0 36 36"
          width={px}
          height={px}
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          aria-hidden="true"
        >
          <SingingNotesSvg accentHex={accentHex} detailed={detailed} />
        </svg>
      )}
    </motion.div>
  );
}

export function CompanionSprite({
  preset,
  mood,
  size = 'sm',
  accentHex,
  mouthOpen = false,
  singEnergy = 0,
  customCompanions,
}: CompanionSpriteProps) {
  if (preset === 'none') return null;

  const storeCustomCompanions = useCompanionStore((s) => s.customCompanions);
  const resolvedCustomCompanions = customCompanions ?? storeCustomCompanions;

  const px = SIZE_MAP[size];
  const detailed = size === 'lg' || size === 'xl';
  const energy = clampEnergy(singEnergy);

  const customItem = preset.startsWith('custom:')
    ? resolvedCustomCompanions.find((item) => item.id === preset.slice('custom:'.length))
    : undefined;

  const displayName = resolveCompanionDisplayName(preset, resolvedCustomCompanions);

  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: px, height: px }}
      aria-label={`赛博打工搭子 ${displayName} · ${mood}`}
    >
      {preset === 'cat' && (
        <CyberCatSvg
          mood={mood}
          mouthOpen={mouthOpen}
          singEnergy={energy}
          accentHex={accentHex}
          detailed={detailed}
        />
      )}
      {preset === 'shiba' && (
        <ShibaSvg
          mood={mood}
          mouthOpen={mouthOpen}
          singEnergy={energy}
          accentHex={accentHex}
          detailed={detailed}
        />
      )}
      {preset === 'panda' && (
        <PandaSvg
          mood={mood}
          mouthOpen={mouthOpen}
          singEnergy={energy}
          accentHex={accentHex}
          detailed={detailed}
        />
      )}
      {preset === 'orb' && (
        <LiquidOrbSvg
          mood={mood}
          accentHex={accentHex}
          mouthOpen={mouthOpen}
          singEnergy={energy}
          detailed={detailed}
        />
      )}
      {preset === 'bot' && (
        <PixelBotSvg
          mood={mood}
          mouthOpen={mouthOpen}
          singEnergy={energy}
          accentHex={accentHex}
          detailed={detailed}
        />
      )}
      {preset.startsWith('custom:') &&
        (customItem && customItem.idleImageDataUrl ? (
          <CustomCompanionSprite
            item={customItem}
            mood={mood}
            px={px}
            accentHex={accentHex}
            mouthOpen={mouthOpen}
            singEnergy={energy}
            detailed={detailed}
          />
        ) : (
          <CyberCatSvg
            mood={mood}
            mouthOpen={mouthOpen}
            singEnergy={energy}
            accentHex={accentHex}
            detailed={detailed}
          />
        ))}
    </span>
  );
}
