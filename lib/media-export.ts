import { canvasContext, openFrames, renderFrame } from './media-frames.ts';
import { mediaTimeline } from './media.ts';
import type { ConversionProgress, ExportSettings, MediaSource } from './types.ts';

export async function exportMedia(
  source: MediaSource,
  settings: ExportSettings,
  signal: AbortSignal,
  progress: (update: ConversionProgress) => void,
) {
  const width = Number(settings.width);
  const height = Number(settings.height);
  const timeline = mediaTimeline(source, settings);
  const count = timeline.length;
  if (
    !count ||
    count > 1800 ||
    width * height * count > 800_000_000 ||
    ![width, height].every((n) => Number.isInteger(n) && n >= 16 && n <= 4096)
  )
    throw new Error('Check the clip range and output size.');
  const ctx = canvasContext(document.createElement('canvas'), width, height);
  const reader = await openFrames(source, signal);
  let worker: Worker | undefined;
  try {
    const parts: BlobPart[] = [];
    let duration = 0;
    let bytes = 1; // Include the GIF trailer.
    for (const [i, { time, delay }] of timeline.entries()) {
      signal.throwIfAborted();
      const frame = await reader.frame(time);
      const image = renderFrame(ctx, frame, settings);
      const pixels = new Uint8Array(image.data.buffer);
      // Wait for each encoded frame before decoding another to bound working memory.
      const encoded = await new Promise<{
        header: Uint8Array<ArrayBuffer> | null;
        frame: Uint8Array<ArrayBuffer>;
      }>((resolve, reject) => {
        worker ??= new Worker(new URL('./media-worker.ts', import.meta.url));
        const cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        worker.onmessage = (event) => {
          signal.removeEventListener('abort', cancel);
          resolve(event.data);
        };
        worker.onerror = () => {
          signal.removeEventListener('abort', cancel);
          reject(new Error('Could not encode this frame. Try smaller dimensions.'));
        };
        worker.postMessage({ pixels, settings, delay, first: i === 0 }, [pixels.buffer]);
      });
      if (encoded.header) parts.push(encoded.header);
      bytes += (encoded.header?.length ?? 0) + encoded.frame.length;
      if (bytes > 256 * 1024 ** 2)
        throw new Error('Output exceeds 256 MB. Reduce the duration or resolution.');
      parts.push(encoded.frame);
      duration += delay;
      progress({
        progress: (i + 1) / count,
        message: `Encoding frame ${i + 1} of ${count}`,
      });
    }
    const blob = new Blob([...parts, new Uint8Array([0x3b])], { type: 'image/gif' });
    return {
      blob,
      result: {
        width,
        height,
        frames: count,
        duration: duration / 100,
        bytes: blob.size,
      },
    };
  } finally {
    reader.close();
    worker?.terminate();
  }
}
