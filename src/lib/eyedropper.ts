import { COMMANDS } from '@contracts/ipc';
import { copyToClipboard } from './format';
import { invokeCommand, isTauriRuntime } from './tauri-bridge';

interface EyeDropperResult {
  sRGBHex: string;
}

interface EyeDropperInstance {
  open: () => Promise<EyeDropperResult>;
}

type EyeDropperConstructor = new () => EyeDropperInstance;

export async function pickScreenColor(options?: {
  shouldKeepFocusable?: () => boolean;
}): Promise<
  { ok: true; hex: string } | { ok: false; cancelled?: boolean; reason?: string }
> {
  const ctor = (window as unknown as { EyeDropper?: EyeDropperConstructor }).EyeDropper;
  if (!ctor) {
    return { ok: false, reason: '当前运行环境不支持原生屏幕吸管 API' };
  }

  const inTauri = isTauriRuntime();
  if (inTauri) {
    await invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, { focusable: true }).catch(() => {});
  }

  try {
    const dropper = new ctor();
    const res = await dropper.open();
    const hex = res.sRGBHex.toUpperCase();
    await copyToClipboard(hex);
    return { ok: true, hex };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'AbortError') {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      reason: err instanceof Error ? err.message : '取色已取消',
    };
  } finally {
    if (inTauri && !options?.shouldKeepFocusable?.()) {
      await invokeCommand(COMMANDS.SET_ISLAND_FOCUSABLE, { focusable: false }).catch(
        () => {},
      );
    }
  }
}
