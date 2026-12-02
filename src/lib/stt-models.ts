export type OfflineSttModelId = 'whisper-tiny' | 'whisper-base' | 'whisper-small';

export interface OfflineSttModelMeta {
  id: OfflineSttModelId;
  label: string;
  shortLabel: string;
  sizeMb: number;
  badge: string;
  summary: string;
  mockFullName: string;
}

export const OFFLINE_STT_MODELS: readonly OfflineSttModelMeta[] = [
  {
    id: 'whisper-tiny',
    label: 'Whisper Tiny',
    shortLabel: 'Tiny',
    sizeMb: 151,
    badge: '极速轻量',
    summary: '适合英文/草稿，中文同音字易出错',
    mockFullName: 'Whisper Tiny（极速轻量 · ~151MB）',
  },
  {
    id: 'whisper-base',
    label: 'Whisper Base',
    shortLabel: 'Base',
    sizeMb: 290,
    badge: '均衡推荐',
    summary: '日常中文够用，速度与准确率均衡',
    mockFullName: 'Whisper Base（均衡推荐 · ~290MB）',
  },
  {
    id: 'whisper-small',
    label: 'Whisper Small',
    shortLabel: 'Small',
    sizeMb: 967,
    badge: '中文高精度推荐',
    summary: '同音字准确率高，适合正式中文会议',
    mockFullName: 'Whisper Small（中文高精度推荐 · ~967MB）',
  },
];

export function getOfflineSttModelMeta(modelId?: string): OfflineSttModelMeta {
  return (
    OFFLINE_STT_MODELS.find((item) => item.id === modelId) ??
    OFFLINE_STT_MODELS[0]
  );
}
