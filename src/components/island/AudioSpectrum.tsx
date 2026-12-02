import { safeAccentColor } from '@/lib/format';

interface AudioSpectrumProps {
  isPlaying: boolean;
  accentHex?: string;
}

export function AudioSpectrum({ isPlaying, accentHex }: AudioSpectrumProps) {
  const barColor = safeAccentColor(accentHex, '#E4E4E7');

  return (
    <div
      className="flex h-[14px] items-end gap-[2px]"
      aria-label={isPlaying ? '正在播放' : '已暂停'}
    >
      <span
        className={`w-[2.5px] origin-bottom rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-1 h-full opacity-95' : 'h-[4px] opacity-40'
        }`}
        style={{ backgroundColor: barColor }}
      />
      <span
        className={`w-[2.5px] origin-bottom rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-2 h-full opacity-95' : 'h-[7px] opacity-45'
        }`}
        style={{ backgroundColor: barColor }}
      />
      <span
        className={`w-[2.5px] origin-bottom rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-3 h-full opacity-95' : 'h-[5px] opacity-40'
        }`}
        style={{ backgroundColor: barColor }}
      />
      <span
        className={`w-[2.5px] origin-bottom rounded-full transition-opacity duration-200 ${
          isPlaying ? 'eq-bar-4 h-full opacity-95' : 'h-[3px] opacity-35'
        }`}
        style={{ backgroundColor: barColor }}
      />
    </div>
  );
}
