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

// Use the actual render width. The live preview may be smaller than the export.
function visitBorder(count: number, width: number, visit: (pixel: number) => void) {
  for (let x = 0; x < width; x++) {
    visit(x);
    if (count > width) visit(count - width + x);
  }
  for (let row = width; row < count - width; row += width) {
    visit(row);
    if (width > 1) visit(row + width - 1);
  }
}

function edgeColor(pixels: Uint8ClampedArray, width: number) {
  // Group nearby shades so compression noise doesn't outweigh a flat background.
  const bins = new Map<number, number[]>();
  let dominant = [0, 0, 0, 0];
  let transparent = 0;
  visitBorder(pixels.length / 4, width, (pixel) => {
    const i = pixel * 4;
    if (pixels[i + 3] < 128) {
      transparent++;
      return;
    }
    const r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    let bin = bins.get(key);
    if (!bin) {
      bin = [0, 0, 0, 0];
      bins.set(key, bin);
    }
    bin[0] += r;
    bin[1] += g;
    bin[2] += b;
    bin[3]++;
    if (bin[3] > dominant[3]) dominant = bin;
  });
  // Don't infer a key from a subject that touches an otherwise transparent edge.
  if (transparent >= dominant[3]) return null;
  return dominant.slice(0, 3).map((sum) => Math.round(sum / dominant[3]));
}

function removeOuterBackground(
  pixels: Uint8ClampedArray,
  width: number,
  settings: ExportSettings,
) {
  const key = settings.autoEdgeColor ? edgeColor(pixels, width) : rgb(settings.keyColor);
  const threshold = settings.tolerance ** 2;
  const count = pixels.length / 4;
  const mask = new Uint8Array(count);
  let matches = 0;
  for (let p = 0; p < count; p++) {
    const i = p * 4;
    if (
      pixels[i + 3] < 128 ||
      (key &&
        (pixels[i] - key[0]) ** 2 +
          (pixels[i + 1] - key[1]) ** 2 +
          (pixels[i + 2] - key[2]) ** 2 <=
          threshold)
    ) {
      mask[p] = 1;
      matches++;
    }
  }

  // Only matching pixels reached from the perimeter are exterior. Four neighbors
  // keep diagonally touching outlines sealed. Mark on enqueue to bound the queue.
  const queue = new Uint32Array(matches);
  let end = 0;
  function visit(p: number) {
    if (mask[p] !== 1) return;
    mask[p] = 2;
    pixels[p * 4 + 3] = 0;
    queue[end++] = p;
  }
  visitBorder(count, width, visit);
  for (let j = 0; j < end; j++) {
    const p = queue[j];
    if (p >= width) visit(p - width);
    if (p + width < count) visit(p + width);
    if (p % width > 0) visit(p - 1);
    if (p % width < width - 1) visit(p + 1);
  }
  if (settings.innerColor) {
    const color = [...rgb(settings.innerColor), 255];
    for (let p = 0; p < count; p++) if (mask[p] === 1) pixels.set(color, p * 4);
  }
}

export function canPickColor(settings: ExportSettings) {
  return (
    settings.removal === 'all' ||
    (settings.removal === 'outer' && !settings.autoEdgeColor)
  );
}

export function applyBackground(
  pixels: Uint8ClampedArray,
  width: number,
  settings: ExportSettings,
) {
  if (settings.removal === 'outer') removeOuterBackground(pixels, width, settings);
  const background =
    settings.background === 'custom' ? settings.customColor : settings.background;
  const fill = background !== 'transparent' ? rgb(background) : null;
  const removeAll = settings.removal === 'all';
  if (!removeAll && !fill) return;
  const [r, g, b] = rgb(settings.keyColor);
  const threshold = settings.tolerance ** 2;
  for (let i = 0; i < pixels.length; i += 4) {
    if (
      removeAll &&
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
