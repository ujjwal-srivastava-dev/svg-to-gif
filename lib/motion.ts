import { ConversionError } from './document.ts';

export interface MotionSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  startLen: number;
  endLen: number;
  angle: number;
}

export interface MotionPath {
  segments: MotionSegment[];
  stopLengths: number[];
  totalLength: number;
  startPoint: { x: number; y: number; angle: number };
  endPoint: { x: number; y: number; angle: number };
}

const CURVE_STEPS = 64;

class PathReader {
  private readonly input: string;
  private pos = 0;

  constructor(input: string) {
    this.input = input;
  }

  private skipSeparators(): void {
    while (this.pos < this.input.length && /[\s,]/.test(this.input[this.pos])) {
      this.pos++;
    }
  }

  hasMore(): boolean {
    this.skipSeparators();
    return this.pos < this.input.length;
  }

  peekCommand(): string | null {
    this.skipSeparators();
    if (this.pos >= this.input.length) return null;
    const ch = this.input[this.pos];
    return /[a-zA-Z]/.test(ch) ? ch : null;
  }

  readCommand(): string {
    this.skipSeparators();
    const ch = this.input[this.pos];
    if (!ch || !/[a-zA-Z]/.test(ch)) {
      throw new ConversionError(`Invalid SVG motion path near index ${this.pos}.`);
    }
    this.pos++;
    return ch;
  }

  readNumber(): number {
    this.skipSeparators();
    const slice = this.input.slice(this.pos);
    const match = /^[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/.exec(slice);
    if (!match) {
      throw new ConversionError(
        `Invalid number in SVG motion path near index ${this.pos}.`,
      );
    }
    this.pos += match[0].length;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) {
      throw new ConversionError('Non-finite number in SVG motion path.');
    }
    return value;
  }

  readFlag(): number {
    this.skipSeparators();
    const ch = this.input[this.pos];
    if (ch !== '0' && ch !== '1') {
      throw new ConversionError(
        `Invalid arc flag in SVG motion path near index ${this.pos}.`,
      );
    }
    this.pos++;
    return Number(ch);
  }
}

function cubicPoint(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt ** 3 * p0 + 3 * mt ** 2 * t * p1 + 3 * mt * t ** 2 * p2 + t ** 3 * p3;
}

function quadPoint(p0: number, p1: number, p2: number, t: number): number {
  const mt = 1 - t;
  return mt ** 2 * p0 + 2 * mt * t * p1 + t ** 2 * p2;
}

function arcPoints(
  x0: number,
  y0: number,
  rxInput: number,
  ryInput: number,
  angleDeg: number,
  largeArc: number,
  sweep: number,
  x1: number,
  y1: number,
): [number, number][] {
  if (x0 === x1 && y0 === y1) return [];
  let rx = Math.abs(rxInput);
  let ry = Math.abs(ryInput);
  if (rx === 0 || ry === 0) return [[x1, y1]];

  const phi = (angleDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x0 - x1) / 2;
  const dy2 = (y0 - y1) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const factor = den === 0 ? 0 : Math.sqrt(num / den) * (largeArc === sweep ? -1 : 1);

  const cxp = factor * ((rx * y1p) / ry);
  const cyp = factor * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x0 + x1) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y0 + y1) / 2;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const ratio = len === 0 ? 1 : Math.max(-1, Math.min(1, dot / len));
    return (ux * vy - uy * vx < 0 ? -1 : 1) * Math.acos(ratio);
  };

  const theta1 = vecAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let deltaTheta = vecAngle(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry,
  );
  if (!sweep && deltaTheta > 0) deltaTheta -= 2 * Math.PI;
  if (sweep && deltaTheta < 0) deltaTheta += 2 * Math.PI;

  const points: [number, number][] = [];
  for (let i = 1; i <= CURVE_STEPS; i++) {
    const theta = theta1 + (deltaTheta * i) / CURVE_STEPS;
    const px = rx * Math.cos(theta);
    const py = ry * Math.sin(theta);
    points.push([cosPhi * px - sinPhi * py + cx, sinPhi * px + cosPhi * py + cy]);
  }
  return points;
}

class MotionPathBuilder {
  private readonly segments: MotionSegment[] = [];
  private readonly stopLengths: number[] = [];
  private totalLength = 0;
  private startPoint: { x: number; y: number; angle: number } | null = null;
  private lastAngle = 0;

  recordStart(x: number, y: number): void {
    if (!this.startPoint) this.startPoint = { x, y, angle: 0 };
    if (!this.stopLengths.length) this.stopLengths.push(0);
  }

  addLine(x0: number, y0: number, x1: number, y1: number, recordStop = true): void {
    this.recordStart(x0, y0);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len > 0) {
      const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (this.segments.length === 0) this.startPoint = { x: x0, y: y0, angle };
      this.segments.push({
        x0,
        y0,
        x1,
        y1,
        startLen: this.totalLength,
        endLen: this.totalLength + len,
        angle,
      });
      this.totalLength += len;
      this.lastAngle = angle;
    }
    if (recordStop) this.stopLengths.push(this.totalLength);
  }

  addPolyline(startX: number, startY: number, points: [number, number][]): void {
    this.recordStart(startX, startY);
    let px = startX;
    let py = startY;
    for (const [nx, ny] of points) {
      this.addLine(px, py, nx, ny, false);
      px = nx;
      py = ny;
    }
    this.stopLengths.push(this.totalLength);
  }

  build(endX: number, endY: number): MotionPath {
    const start = this.startPoint ?? { x: endX, y: endY, angle: 0 };
    const end = this.segments.length
      ? {
          x: this.segments.at(-1)!.x1,
          y: this.segments.at(-1)!.y1,
          angle: this.lastAngle,
        }
      : { x: endX, y: endY, angle: 0 };
    return {
      segments: this.segments,
      stopLengths: this.stopLengths.length ? this.stopLengths : [0],
      totalLength: this.totalLength,
      startPoint: start,
      endPoint: end,
    };
  }
}

export function parseMotionPath(d: string): MotionPath {
  const reader = new PathReader(d);
  const builder = new MotionPathBuilder();
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let prevCmd = '';
  let prevCtrlX = 0;
  let prevCtrlY = 0;
  let command = '';

  while (reader.hasMore()) {
    if (reader.peekCommand()) {
      command = reader.readCommand();
    } else if (!command) {
      throw new ConversionError('Motion path must start with a path command.');
    }

    const upper = command.toUpperCase();
    const rel = command !== upper;

    if (upper === 'Z') {
      builder.addLine(cx, cy, sx, sy);
      cx = sx;
      cy = sy;
      prevCmd = 'Z';
      command = '';
      continue;
    }

    if (upper === 'M') {
      const nx = reader.readNumber() + (rel ? cx : 0);
      const ny = reader.readNumber() + (rel ? cy : 0);
      cx = nx;
      cy = ny;
      sx = nx;
      sy = ny;
      builder.recordStart(cx, cy);
      prevCmd = 'M';
      command = rel ? 'l' : 'L';
      continue;
    }

    if (upper === 'L') {
      const nx = reader.readNumber() + (rel ? cx : 0);
      const ny = reader.readNumber() + (rel ? cy : 0);
      builder.addLine(cx, cy, nx, ny);
      cx = nx;
      cy = ny;
      prevCmd = 'L';
      continue;
    }

    if (upper === 'H') {
      const nx = reader.readNumber() + (rel ? cx : 0);
      builder.addLine(cx, cy, nx, cy);
      cx = nx;
      prevCmd = 'H';
      continue;
    }

    if (upper === 'V') {
      const ny = reader.readNumber() + (rel ? cy : 0);
      builder.addLine(cx, cy, cx, ny);
      cy = ny;
      prevCmd = 'V';
      continue;
    }

    if (upper === 'C') {
      const x1 = reader.readNumber() + (rel ? cx : 0);
      const y1 = reader.readNumber() + (rel ? cy : 0);
      const x2 = reader.readNumber() + (rel ? cx : 0);
      const y2 = reader.readNumber() + (rel ? cy : 0);
      const nx = reader.readNumber() + (rel ? cx : 0);
      const ny = reader.readNumber() + (rel ? cy : 0);
      const pts: [number, number][] = [];
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS;
        pts.push([cubicPoint(cx, x1, x2, nx, t), cubicPoint(cy, y1, y2, ny, t)]);
      }
      builder.addPolyline(cx, cy, pts);
      prevCtrlX = x2;
      prevCtrlY = y2;
      cx = nx;
      cy = ny;
      prevCmd = 'C';
      continue;
    }

    if (upper === 'S') {
      const x1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cx - prevCtrlX : cx;
      const y1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cy - prevCtrlY : cy;
      const x2 = reader.readNumber() + (rel ? cx : 0);
      const y2 = reader.readNumber() + (rel ? cy : 0);
      const nx = reader.readNumber() + (rel ? cx : 0);
      const ny = reader.readNumber() + (rel ? cy : 0);
      const pts: [number, number][] = [];
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS;
        pts.push([cubicPoint(cx, x1, x2, nx, t), cubicPoint(cy, y1, y2, ny, t)]);
      }
      builder.addPolyline(cx, cy, pts);
      prevCtrlX = x2;
      prevCtrlY = y2;
      cx = nx;
      cy = ny;
      prevCmd = 'S';
      continue;
    }

    if (upper === 'Q') {
      const x1 = reader.readNumber() + (rel ? cx : 0);
      const y1 = reader.readNumber() + (rel ? cy : 0);
      const nx = reader.readNumber() + (rel ? cx : 0);
      const ny = reader.readNumber() + (rel ? cy : 0);
      const pts: [number, number][] = [];
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS;
        pts.push([quadPoint(cx, x1, nx, t), quadPoint(cy, y1, ny, t)]);
      }
      builder.addPolyline(cx, cy, pts);
      prevCtrlX = x1;
      prevCtrlY = y1;
      cx = nx;
      cy = ny;
      prevCmd = 'Q';
      continue;
    }

    if (upper === 'T') {
      const x1 = prevCmd === 'Q' || prevCmd === 'T' ? 2 * cx - prevCtrlX : cx;
      const y1 = prevCmd === 'Q' || prevCmd === 'T' ? 2 * cy - prevCtrlY : cy;
      const nx = reader.readNumber() + (rel ? cx : 0);
      const ny = reader.readNumber() + (rel ? cy : 0);
      const pts: [number, number][] = [];
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS;
        pts.push([quadPoint(cx, x1, nx, t), quadPoint(cy, y1, ny, t)]);
      }
      builder.addPolyline(cx, cy, pts);
      prevCtrlX = x1;
      prevCtrlY = y1;
      cx = nx;
      cy = ny;
      prevCmd = 'T';
      continue;
    }

    if (upper === 'A') {
      const rx = reader.readNumber();
      const ry = reader.readNumber();
      const rot = reader.readNumber();
      const largeArc = reader.readFlag();
      const sweep = reader.readFlag();
      const nx = reader.readNumber() + (rel ? cx : 0);
      const ny = reader.readNumber() + (rel ? cy : 0);
      const pts = arcPoints(cx, cy, rx, ry, rot, largeArc, sweep, nx, ny);
      builder.addPolyline(cx, cy, pts);
      cx = nx;
      cy = ny;
      prevCmd = 'A';
      continue;
    }

    throw new ConversionError(`Unsupported SVG path command: ${command}.`);
  }

  return builder.build(cx, cy);
}

export function motionFromPoints(points: [number, number][]): MotionPath {
  if (points.length === 0) {
    throw new ConversionError('Motion animation requires at least one coordinate.');
  }
  const builder = new MotionPathBuilder();
  builder.recordStart(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    builder.addLine(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
  }
  const last = points.at(-1)!;
  return builder.build(last[0], last[1]);
}

export function parsePointPair(value: string): [number, number] {
  const parts = value
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    throw new ConversionError(`Invalid motion coordinate pair: ${value}`);
  }
  return [parts[0], parts[1]];
}

export function sampleMotionPath(
  path: MotionPath,
  progress: number,
): { x: number; y: number; angle: number } {
  if (path.totalLength === 0 || path.segments.length === 0) {
    return path.startPoint;
  }
  const clamped = Math.max(0, Math.min(1, progress));
  if (clamped === 0) return path.startPoint;
  if (clamped === 1) return path.endPoint;

  const target = clamped * path.totalLength;
  let lo = 0;
  let hi = path.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (path.segments[mid].endLen < target) lo = mid + 1;
    else hi = mid;
  }
  const seg = path.segments[lo];
  const span = seg.endLen - seg.startLen;
  const t = span > 0 ? (target - seg.startLen) / span : 0;
  return {
    x: seg.x0 + (seg.x1 - seg.x0) * t,
    y: seg.y0 + (seg.y1 - seg.y0) * t,
    angle: seg.angle,
  };
}
