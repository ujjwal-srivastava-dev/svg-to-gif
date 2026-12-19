import { gifFrame, gifHeader, indexFrame, framePalette } from './gif.ts';
import type { ExportSettings } from './types.ts';

interface FrameRequest {
  pixels: Uint8Array;
  settings: ExportSettings;
  delay: number;
  first: boolean;
}

self.onmessage = ({ data }: MessageEvent<FrameRequest>) => {
  const { pixels, settings, delay, first } = data;
  const { colors, dither, background, loop } = settings;
  const width = Number(settings.width);
  const height = Number(settings.height);
  // Each frame gets its own palette so scene changes retain their colors.
  const palette = framePalette(pixels, Number(colors));
  const indices = indexFrame(pixels, width, palette, dither);
  const frame = gifFrame(
    indices,
    width,
    height,
    palette,
    delay,
    background === 'transparent',
    !first,
  );
  const header = first ? gifHeader(width, height, palette, Number(loop)) : null;
  self.postMessage({ header, frame }, { transfer: [frame.buffer] });
};
