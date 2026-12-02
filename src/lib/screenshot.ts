import { COMMANDS, type ShelfItem } from '@contracts/ipc';
import { invokeCommand, isTauriRuntime } from './tauri-bridge';

const POLL_INTERVAL_MS = 300;
const POLL_TIMEOUT_MS = 30_000;

interface ClipboardImageSample {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function readClipboardImage(): Promise<ClipboardImageSample | null> {
  try {
    const { readImage } = await import('@tauri-apps/plugin-clipboard-manager');
    const image = await readImage();
    const { width, height } = await image.size();
    const rgba = await image.rgba();
    if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
      return null;
    }
    return { width, height, rgba };
  } catch {
    // No image in the clipboard (or the clipboard is momentarily locked).
    return null;
  }
}

function renderScreenshot(sample: ClipboardImageSample): {
  pngBase64: string;
  thumbDataUrl: string;
} {
  const canvas = document.createElement('canvas');
  canvas.width = sample.width;
  canvas.height = sample.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法创建截图画布');
  }
  ctx.putImageData(
    new ImageData(
      new Uint8ClampedArray(
        sample.rgba.subarray(0, sample.width * sample.height * 4),
      ),
      sample.width,
      sample.height,
    ),
    0,
    0,
  );
  const pngDataUrl = canvas.toDataURL('image/png');

  const scale = Math.min(1, 256 / Math.max(sample.width, sample.height));
  const thumbWidth = Math.max(1, Math.round(sample.width * scale));
  const thumbHeight = Math.max(1, Math.round(sample.height * scale));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = thumbWidth;
  thumbCanvas.height = thumbHeight;
  const thumbCtx = thumbCanvas.getContext('2d');
  if (!thumbCtx) {
    throw new Error('无法创建缩略图画布');
  }
  thumbCtx.drawImage(canvas, 0, 0, thumbWidth, thumbHeight);
  const thumbDataUrl = thumbCanvas.toDataURL('image/png');

  return {
    pngBase64: pngDataUrl.slice(pngDataUrl.indexOf(',') + 1),
    thumbDataUrl,
  };
}

/**
 * Capture a region via the Windows snipping overlay, then persist it to AirShelf.
 * Uses the clipboard change sequence so a second identical screenshot is still
 * detected. Resolves to `null` when cancelled or after a 30s poll timeout.
 */
export async function captureRegionScreenshot(): Promise<ShelfItem | null> {
  if (!isTauriRuntime()) {
    return invokeCommand(COMMANDS.SCREENSHOT_SAVE_IMAGE, {
      pngBase64: '',
      name: '区域截图',
    });
  }

  const baseline = await invokeCommand(COMMANDS.CLIPBOARD_GET_SEQUENCE);
  if (baseline === null) {
    throw new Error('无法读取剪贴板状态');
  }

  await invokeCommand(COMMANDS.SYSTEM_OPEN_URL, { url: 'ms-screenclip:' });

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const sequence = await invokeCommand(COMMANDS.CLIPBOARD_GET_SEQUENCE);
    if (sequence === null || sequence === baseline) continue;

    const sample = await readClipboardImage();
    if (!sample) continue;

    const { pngBase64, thumbDataUrl } = renderScreenshot(sample);
    return invokeCommand(COMMANDS.SCREENSHOT_SAVE_IMAGE, {
      pngBase64,
      thumbDataUrl,
      name: '区域截图',
    });
  }

  return null;
}
