import { canPickColor } from '../lib/media.ts';
import { useEffect, useRef, useState } from 'react';
import { canvasContext, openFrames, renderFrame } from '../lib/media-frames.ts';
import type { ExportSettings, MediaSource } from '../lib/types.ts';
import { errorMessage } from '../lib/errors.ts';

export default function MediaPreview({
  source,
  settings,
  busy,
  pick,
}: {
  source: MediaSource;
  settings: ExportSettings;
  busy: boolean;
  pick: (color: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const position = useRef(0);
  const start = Number(settings.start);
  const length = Number(settings.duration);

  useEffect(() => {
    position.current = 0;
  }, [source, start, length]);

  useEffect(() => {
    if (
      busy ||
      !canvas.current ||
      !(length > 0 && start >= 0 && start < source.meta.duration)
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let reader: Awaited<ReturnType<typeof openFrames>> | undefined;
    setError('');
    async function run() {
      const width = Number(settings.width) || 16;
      const height = Number(settings.height) || 16;
      const scale = Math.min(1, 960 / Math.max(width, height));
      const ctx = canvasContext(
        canvas.current!,
        Math.max(1, Math.round(width * scale)),
        Math.max(1, Math.round(height * scale)),
      );
      const frames = await openFrames(source, signal);
      if (signal.aborted) return frames.close();
      reader = frames;
      const duration = Math.min(length, source.meta.duration - start);
      const origin = performance.now() - (position.current * 1000) / settings.speed;
      async function tick() {
        if (signal.aborted) return;
        const before = performance.now();
        position.current = paused
          ? position.current % duration
          : (((before - origin) * settings.speed) / 1000) % duration;
        const frame = await frames.frame(start + position.current);
        if (signal.aborted) return;
        const image = renderFrame(ctx, frame, settings);
        ctx.putImageData(image, 0, 0);
        if (!paused && source.meta.animations) {
          timer = setTimeout(
            () => tick().catch(fail),
            Math.max(0, 40 - (performance.now() - before)),
          );
        }
      }
      await tick();
    }
    function fail(error: unknown) {
      if (!signal.aborted) setError(errorMessage(error));
    }
    run().catch(fail);
    return () => {
      controller.abort();
      clearTimeout(timer);
      reader?.close();
    };
  }, [source, settings, busy, paused, start, length]);

  return (
    <>
      <canvas
        ref={canvas}
        aria-label="Clip preview"
        className={`max-h-full max-w-full ${canPickColor(settings) && !busy ? 'cursor-crosshair' : ''}`}
        onClick={(event) => {
          if (!canPickColor(settings) || busy) return;
          const element = event.currentTarget;
          const box = element.getBoundingClientRect();
          const pixel = element
            .getContext('2d')!
            .getImageData(
              Math.floor(((event.clientX - box.left) * element.width) / box.width),
              Math.floor(((event.clientY - box.top) * element.height) / box.height),
              1,
              1,
            ).data;
          if (pixel[3])
            pick(
              '#' +
                Array.from(pixel.slice(0, 3), (n) =>
                  n.toString(16).padStart(2, '0'),
                ).join(''),
            );
        }}
      />
      {error && (
        <p role="alert" className="absolute rounded-lg bg-panel p-4 text-sm text-red-200">
          {error}
        </p>
      )}
      {!error && !busy && !!source.meta.animations && (
        <button
          type="button"
          className="absolute bottom-3 left-3 rounded-lg bg-black/80 px-3 py-2 text-xs text-white"
          onClick={() => setPaused(!paused)}
        >
          {paused ? 'Play preview' : 'Pause preview'}
        </button>
      )}
    </>
  );
}
