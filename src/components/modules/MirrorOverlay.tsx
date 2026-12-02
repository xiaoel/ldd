import { useEffect, useRef, useState } from 'react';
import { CameraOff, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { useSystemStore } from '@/stores/system-store';

/**
 * In-island rounded front-camera mirror preview (mirrored horizontally, zero audio, zero recording).
 * Strictly stops all MediaStream tracks immediately on close, island collapse, or unmount.
 */
export function MirrorOverlay() {
  const setMirrorOpen = useSystemStore((s) => s.setMirrorOpen);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let activeStream: MediaStream | null = null;

    const releaseCamera = () => {
      if (activeStream) {
        activeStream.getTracks().forEach((track) => track.stop());
        activeStream = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };

    const startCamera = async () => {
      setStatus('loading');
      setErrorMsg(null);
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('当前环境不支持摄像头预览 API');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 360 },
            facingMode: 'user',
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        activeStream = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        if (cancelled) {
          releaseCamera();
          return;
        }
        setStatus('ready');
      } catch (err) {
        releaseCamera();
        if (!cancelled) {
          setStatus('error');
          setErrorMsg(
            err instanceof Error
              ? err.message
              : '未检测到可用前置摄像头或权限被拒绝',
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      releaseCamera();
    };
  }, [retryKey]);

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-[#08090B]/96 p-2.5 backdrop-blur-md">
      <div className="relative flex-1 overflow-hidden rounded-[18px] bg-black ring-1 ring-white/14">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover transition-opacity duration-200 ${
            status === 'ready' ? 'opacity-100' : 'opacity-0'
          }`}
          style={{ transform: 'scaleX(-1)' }}
        />

        {/* Top floating privacy badge + close button */}
        <div className="pointer-events-none absolute inset-x-2.5 top-2 flex items-center justify-between">
          <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[10px] font-medium text-zinc-200 ring-1 ring-white/12 backdrop-blur-md">
            <ShieldCheck className="h-3 w-3 text-emerald-400" />
            <span>本地照镜子 · 不录音不落盘 · 移开即关灯</span>
          </span>

          <button
            type="button"
            onClick={() => setMirrorOpen(false)}
            title="关闭照镜子并释放摄像头"
            className="pointer-events-auto flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/70 text-zinc-200 ring-1 ring-white/15 transition hover:bg-white/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Loading state */}
        {status === 'loading' && (
          <div className="absolute inset-0 flex items-center justify-center text-[11.5px] text-zinc-400">
            正在开启前置摄像头...
          </div>
        )}

        {/* Error / No Camera fallback */}
        {status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <CameraOff className="h-6 w-6 text-zinc-500" />
            <p className="text-[12px] font-medium text-zinc-200">无法启动摄像头预览</p>
            <p className="line-clamp-2 text-[11px] text-zinc-400">{errorMsg}</p>
            <button
              type="button"
              onClick={() => setRetryKey((k) => k + 1)}
              className="mt-1 flex cursor-pointer items-center gap-1 rounded-lg bg-white/[0.1] px-3 py-1 text-[11px] font-medium text-zinc-100 ring-1 ring-white/12 hover:bg-white/[0.16]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重试</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
