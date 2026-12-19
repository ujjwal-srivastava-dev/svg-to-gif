import { decompressFrame, parseGIF } from 'gifuct-js';
import type { ExportSettings, GifSource, MediaSource } from './types.ts';

export function readGif(data: ArrayBuffer, name: string): GifSource {
  const invalid = new Error('This GIF is damaged or unsupported. Try another file.');
  const bytes = new Uint8Array(data);
  if (!/^GIF8[79]a$/.test(new TextDecoder().decode(bytes.subarray(0, 6)))) throw invalid;
  const gif = parseGIF(data);
  const { width, height } = gif.lsd;
  if (!width || !height) throw invalid;
  if (width * height > 4096 ** 2 || Math.max(width, height) > 8192)
    throw new Error('The source GIF canvas is too large. Choose a smaller GIF.');
  const frames: GifSource['frames'] = [];
  const ends: number[] = [];
  let elapsed = 0;
  let loop = -1;
  let pixels = 0;
  for (const block of gif.frames) {
    if (
      'application' in block &&
      /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(block.application.id)
    ) {
      const { blocks } = block.application;
      if (blocks[0] === 1 && blocks.length >= 3) loop = blocks[1] | (blocks[2] << 8);
    }
    if (!('image' in block)) continue;
    const d = block.image.descriptor;
    const { minCodeSize, blocks } = block.image.data;
    if (
      !d.width ||
      !d.height ||
      d.left + d.width > width ||
      d.top + d.height > height ||
      (!gif.gct && !d.lct.exists) ||
      !blocks.length ||
      !(minCodeSize >= 2 && minCodeSize <= 8)
    )
      throw invalid;
    pixels += d.width * d.height;
    if (frames.length >= 10000 || pixels > 800_000_000)
      throw new Error(
        'This GIF is too large to decode. Try a shorter or smaller animation.',
      );
    frames.push(block);
    // GIF stores delays in hundredths of a second. Browsers commonly play 0/1 as 100 ms.
    const delay = block.gce?.delay;
    elapsed += delay >= 2 ? delay : 10;
    ends.push(elapsed / 100);
  }
  if (!frames.length) throw invalid;
  return {
    kind: 'gif',
    name,
    size: data.byteLength,
    table: gif.gct,
    frames,
    ends,
    loop,
    meta: {
      width,
      height,
      duration: elapsed / 100,
      animations: frames.length > 1 ? 1 : 0,
    },
  };
}

// Only keep the current composite and the optional restore-to-previous snapshot.
export function gifReader(source: GifSource) {
  const { width, height } = source.meta;
  const pixels = new Uint8ClampedArray(width * height * 4);
  let saved: Uint8ClampedArray | undefined;
  let index = -1;
  return async (time: number, signal?: AbortSignal) => {
    let lastYield = performance.now();
    const target = source.ends.findIndex((end) => end > time + 1e-8);
    const last = target === -1 ? source.frames.length - 1 : target;
    if (last < index) {
      index = -1;
      saved = undefined;
      pixels.fill(0);
    }
    while (index < last) {
      // Seeking into a long GIF may require replaying earlier delta frames.
      if (performance.now() - lastYield > 16) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        signal?.throwIfAborted();
        lastYield = performance.now();
      }
      const previous = source.frames[index];
      const disposal = previous?.gce?.extras.disposal;
      if (disposal === 2) {
        const d = previous.image.descriptor;
        for (let y = d.top; y < d.top + d.height; y++) {
          const offset = (y * width + d.left) * 4;
          pixels.fill(0, offset, offset + d.width * 4);
        }
      } else if (disposal === 3 && saved) pixels.set(saved);
      const frame = decompressFrame(source.frames[++index], source.table, true);
      saved = frame.disposalType === 3 ? pixels.slice() : undefined;
      const { dims, patch } = frame;
      for (let y = 0; y < dims.height; y++) {
        let offset = ((y + dims.top) * width + dims.left) * 4;
        for (let x = 0; x < dims.width; x++, offset += 4) {
          const p = (y * dims.width + x) * 4;
          if (!patch[p + 3]) continue;
          pixels[offset] = patch[p];
          pixels[offset + 1] = patch[p + 1];
          pixels[offset + 2] = patch[p + 2];
          pixels[offset + 3] = 255;
        }
      }
    }
    return pixels;
  };
}

export function mediaTimeline(source: MediaSource, settings: ExportSettings) {
  const start = Number(settings.start);
  const duration = Number(settings.duration);
  const { speed } = settings;
  const total = Math.round((duration / speed) * 100);
  const result: { time: number; delay: number }[] = [];
  if (!(
    start >= 0 &&
    duration >= 0.02 &&
    duration <= 120 &&
    start + duration <= source.meta.duration + 1e-6 &&
    total >= 2 &&
    total <= 12000
  ))
    return result;
  if (!source.meta.animations) return [{ time: start, delay: total }];
  if (source.kind === 'gif' && settings.fps === 'original') {
    let cursor = 0;
    let time = start;
    for (const end of source.ends) {
      if (end <= start) continue;
      const until = Math.min(total, Math.round(((end - start) / speed) * 100));
      // Merge very short intervals to stay within GIF's reliable 50 fps limit.
      if (until - cursor >= 2) {
        result.push({ time, delay: until - cursor });
        cursor = until;
        time = end;
      }
      if (until >= total) break;
    }
    if (result.length) result[result.length - 1].delay += total - cursor;
  } else {
    const fps = Number(settings.fps);
    if (!(fps >= 1 && fps <= 50)) return result;
    const count = Math.max(
      1,
      Math.min(Math.floor(total / 2), Math.round((duration / speed) * fps)),
    );
    for (let i = 0; i < count; i++) {
      result.push({
        time: start + (i * duration) / count,
        delay: Math.round(((i + 1) * total) / count) - Math.round((i * total) / count),
      });
    }
  }
  return result;
}

function rgb(color: string) {
  const n = parseInt(color.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

export function applyBackground(pixels: Uint8ClampedArray, settings: ExportSettings) {
  const background =
    settings.background === 'custom' ? settings.customColor : settings.background;
  const fill = background !== 'transparent' ? rgb(background) : null;
  if (!settings.removeColor && !fill) return;
  const [r, g, b] = rgb(settings.keyColor);
  const threshold = settings.tolerance ** 2;
  for (let i = 0; i < pixels.length; i += 4) {
    if (
      settings.removeColor &&
      (pixels[i] - r) ** 2 + (pixels[i + 1] - g) ** 2 + (pixels[i + 2] - b) ** 2 <=
        threshold
    )
      pixels[i + 3] = 0;
    if (fill && pixels[i + 3] < 255) {
      const alpha = pixels[i + 3] / 255;
      for (let c = 0; c < 3; c++)
        pixels[i + c] = pixels[i + c] * alpha + fill[c] * (1 - alpha);
      pixels[i + 3] = 255;
    }
  }
}
