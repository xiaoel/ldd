import { AnimatePresence, motion } from 'framer-motion';

interface LyricStripProps {
  lyricLine?: string;
  visible: boolean;
}

/**
 * Ultra-lightweight floating single-line lyrics right below the compact capsule.
 * Strictly pointer-events-none and excluded from HitRects so it never intercepts clicks.
 */
export function LyricStrip({ lyricLine, visible }: LyricStripProps) {
  const show = visible && Boolean(lyricLine && lyricLine.trim().length > 0);

  return (
    <div className="pointer-events-none mt-1.5 flex h-[20px] w-full items-center justify-center">
      <AnimatePresence mode="wait">
        {show && (
          <motion.p
            key={lyricLine}
            initial={{ opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 3 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
            className="max-w-[460px] truncate px-2 text-center text-[11.5px] font-medium tracking-[0.01em] text-white/90"
            style={{
              textShadow:
                '0 1px 4px rgba(0, 0, 0, 0.92), 0 0 12px rgba(0, 0, 0, 0.72)',
            }}
          >
            {lyricLine}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
