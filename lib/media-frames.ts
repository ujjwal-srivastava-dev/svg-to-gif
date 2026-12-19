import { applyBackground, gifReader, readGif } from './media.ts';
import type { ExportSettings, MediaSource } from './types.ts';

const videoError =
  'Cannot decode this video. Try an MP4 or WebM supported by your browser.';

function waitForVideo(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const done = () => finish();
    const fail = () => finish(new Error(videoError));
    const abort = () => finish(signal.reason);
    const timer = setTimeout(fail, 20000);
    function finish(error?: unknown) {
      clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    signal.addEventListener('abort', abort);
    video.addEventListener(event, done);
    video.addEventListener('error', fail);
  });
}

async function openVideo(file: File, signal: AbortSignal) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(file);
  function close() {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
  try {
    const ready = waitForVideo(video, 'loadeddata', signal);
    video.src = url;
    await ready;
    if (!video.videoWidth || !video.videoHeight) throw new Error(videoError);
    // Some locally recorded WebM files omit the duration until the first seek.
    if (video.duration === Infinity) {
      const seek = waitForVideo(video, 'seeked', signal);
      video.currentTime = 1e9;
      await seek;
    }
    if (!Number.isFinite(video.duration) || video.duration < 0.02)
      throw new Error(videoError);
    return { video, close };
  } catch (error) {
    close();
    throw error;
  }
}

export async function inspectMedia(
  file: File,
  signal: AbortSignal,
): Promise<MediaSource> {
  if (/\.gif$/i.test(file.name)) {
    if (file.size > 64 * 1024 * 1024) throw new Error('Choose a GIF up to 64 MB.');
    const data = await file.arrayBuffer();
    signal.throwIfAborted();
    return readGif(data, file.name);
  }
  const { video, close } = await openVideo(file, signal);
  try {
    return {
      kind: 'video',
      file,
      name: file.name,
      size: file.size,
      meta: {
        width: video.videoWidth,
        height: video.videoHeight,
        duration: video.duration,
        animations: 1,
      },
    };
  } finally {
    close();
  }
}

export function canvasContext(canvas: HTMLCanvasElement, width: number, height: number) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not create the canvas. Try a smaller size.');
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

export async function openFrames(source: MediaSource, signal: AbortSignal) {
  if (source.kind === 'gif') {
    const { width, height } = source.meta;
    const ctx = canvasContext(document.createElement('canvas'), width, height);
    const read = gifReader(source);
    return {
      async frame(time: number) {
        signal.throwIfAborted();
        ctx.putImageData(new ImageData(await read(time, signal), width, height), 0, 0);
        return ctx.canvas;
      },
      close() {
        ctx.canvas.width = 0;
      },
    };
  }
  const { video, close } = await openVideo(source.file, signal);
  return {
    async frame(time: number) {
      signal.throwIfAborted();
      if (time !== video.currentTime) {
        const ready = waitForVideo(video, 'seeked', signal);
        video.currentTime = time;
        await ready;
      }
      return video;
    },
    close,
  };
}

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  frame: CanvasImageSource,
  settings: ExportSettings,
) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(frame, 0, 0, width, height);
  const image = ctx.getImageData(0, 0, width, height);
  applyBackground(image.data, width, settings);
  return image;
}
