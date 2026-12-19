import Color from '@img/colour';
import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom';
import { inspect, ConversionError, seconds } from './document.ts';
import {
  motionFromPoints,
  parseMotionPath,
  parsePointPair,
  sampleMotionPath,
  type MotionPath,
} from './motion.ts';
import { clearSvgBackground } from './svg-background.ts';
import type { SvgMetadata } from './types.ts';

interface BaseAnimation {
  target: Element;
  begin: number;
  duration: number;
  repeat: number;
  times: number[];
  splines: number[][];
  mode: string;
  freeze: boolean;
  accumulate: boolean;
}

interface AttributeAnimation extends BaseAnimation {
  kind: 'attribute';
  attribute: string;
  values: string[];
  transform: string | null;
  additive: 'replace' | 'sum';
}

interface MotionAnimation extends BaseAnimation {
  kind: 'motion';
  motion: MotionPath;
  keyPoints: number[] | null;
  rotateMode: 'none' | 'auto' | 'auto-reverse' | number;
}

type Animation = AttributeAnimation | MotionAnimation;

const NUMBER = /[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g;
const COLOR_ATTRIBUTES = new Set([
  'fill',
  'stroke',
  'stop-color',
  'flood-color',
  'lighting-color',
  'color',
]);
const DISCRETE_ATTRIBUTES = new Set([
  'display',
  'visibility',
  'stroke-linecap',
  'stroke-linejoin',
  'fill-rule',
  'clip-rule',
  'text-anchor',
  'font-family',
  'font-weight',
  'font-style',
  'overflow',
  'pointer-events',
  'orient',
]);
const ATTRIBUTES = new Set(
  'transform gradientTransform patternTransform opacity fill-opacity stroke-opacity flood-opacity stroke-width stroke-miterlimit stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin fill-rule clip-rule x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy width height d points viewBox fill stroke color stop-color stop-opacity flood-color lighting-color offset display visibility stdDeviation scale baseFrequency numOctaves azimuth elevation pathLength markerWidth markerHeight refX refY orient startOffset textLength font-size font-family font-weight font-style letter-spacing word-spacing text-anchor overflow pointer-events'.split(
    ' ',
  ),
);
const DEFAULT_ATTR_VALUES: Record<string, string> = {
  opacity: '1',
  'fill-opacity': '1',
  'stroke-opacity': '1',
  'stop-opacity': '1',
  'flood-opacity': '1',
  'stroke-width': '1',
  'stroke-miterlimit': '4',
  'stroke-dashoffset': '0',
  x: '0',
  y: '0',
  x1: '0',
  y1: '0',
  x2: '0',
  y2: '0',
  cx: '0',
  cy: '0',
  r: '0',
  rx: '0',
  ry: '0',
  dx: '0',
  dy: '0',
  offset: '0',
  fill: '#000000',
  stroke: 'none',
  color: '#000000',
  'stop-color': '#000000',
  'flood-color': '#000000',
  'lighting-color': '#ffffff',
};

function fmt(n: number): string {
  return String(Number(n.toPrecision(10)));
}

function splitList(raw: string): string[] {
  return raw
    .trim()
    .replace(/;\s*$/, '')
    .split(';')
    .map((v) => v.trim());
}

function ease(x: number, [x1, y1, x2, y2]: number[]): number {
  const bez = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 35; i++) {
    const mid = (lo + hi) / 2;
    if (bez(mid, x1, x2) < x) lo = mid;
    else hi = mid;
  }
  return bez((lo + hi) / 2, y1, y2);
}

function parseColor(raw: string): [number, number, number, number] {
  const text = raw.trim();
  if (text.toLowerCase() === 'transparent') return [0, 0, 0, 0];
  const color = Color(text);
  const [r, g, b] = color.rgb().array();
  return [r, g, b, color.alpha()];
}

function formatColor(r: number, g: number, b: number, a: number): string {
  const rr = Math.max(0, Math.min(255, Math.round(r)));
  const gg = Math.max(0, Math.min(255, Math.round(g)));
  const bb = Math.max(0, Math.min(255, Math.round(b)));
  if (a >= 0.9995) {
    return '#' + [rr, gg, bb].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  const aa = Math.max(0, Math.min(1, Number(a.toFixed(4))));
  return `rgba(${rr},${gg},${bb},${aa})`;
}

function normalizeLengthPair(left: string, right: string): [string, string] | null {
  const pxPattern = /^([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)(px)?$/i;
  const ml = pxPattern.exec(left.trim());
  const mr = pxPattern.exec(right.trim());
  if (!ml || !mr) return null;
  if ((ml[2] || mr[2]) && ml[2]?.toLowerCase() !== mr[2]?.toLowerCase()) {
    return [ml[1], mr[1]];
  }
  return null;
}

export function interpolate(
  left: string,
  right: string,
  amount: number,
  attribute: string,
): string {
  if (amount <= 0 || left === right) return left;
  if (amount >= 1) return right;
  if (COLOR_ATTRIBUTES.has(attribute)) {
    try {
      const a = parseColor(left);
      const b = parseColor(right);
      return formatColor(
        a[0] + (b[0] - a[0]) * amount,
        a[1] + (b[1] - a[1]) * amount,
        a[2] + (b[2] - a[2]) * amount,
        a[3] + (b[3] - a[3]) * amount,
      );
    } catch {
      throw new ConversionError('Animated colors must be valid CSS colors.');
    }
  }
  const normalized = normalizeLengthPair(left, right);
  const l = normalized ? normalized[0] : left;
  const r = normalized ? normalized[1] : right;
  const skeleton = (s: string) => s.replace(NUMBER, '#').replace(/[\s,]+/g, '');
  const a = l.match(NUMBER);
  const b = r.match(NUMBER);
  if (!a || !b || a.length !== b.length || skeleton(l) !== skeleton(r))
    throw new ConversionError(
      `Cannot interpolate ${attribute}: use matching numeric values or calcMode="discrete".`,
    );
  let i = 0;
  return l.replace(NUMBER, () => {
    const n = Number(a[i]) + (Number(b[i]) - Number(a[i])) * amount;
    i++;
    return fmt(n);
  });
}

function addValues(left: string, right: string, attribute: string, factor = 1): string {
  if (factor === 0) return left;
  if (COLOR_ATTRIBUTES.has(attribute)) {
    try {
      const a = parseColor(left);
      const b = parseColor(right);
      return formatColor(
        a[0] + b[0] * factor,
        a[1] + b[1] * factor,
        a[2] + b[2] * factor,
        Math.min(1, a[3] + b[3] * factor),
      );
    } catch {
      return left;
    }
  }
  const normalized = normalizeLengthPair(left, right);
  const l = normalized ? normalized[0] : left;
  const r = normalized ? normalized[1] : right;
  const a = l.match(NUMBER);
  const b = r.match(NUMBER);
  if (!a || !b || a.length !== b.length) return left;
  let i = 0;
  return l.replace(NUMBER, () => {
    const n = Number(a[i]) + Number(b[i]) * factor;
    i++;
    return fmt(n);
  });
}

function valueDistance(left: string, right: string, attribute: string): number {
  if (COLOR_ATTRIBUTES.has(attribute)) {
    const a = parseColor(left);
    const b = parseColor(right);
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2], (a[3] - b[3]) * 255);
  }
  const a = left.match(NUMBER)?.map(Number) ?? [];
  const b = right.match(NUMBER)?.map(Number) ?? [];
  if (a.length !== b.length || a.length === 0) return 1;
  return Math.hypot(...a.map((v, i) => b[i] - v));
}

function pacedTimes(values: string[], attribute: string): number[] {
  if (values.length <= 1) return [0];
  const distances = [0];
  let total = 0;
  for (let i = 0; i < values.length - 1; i++) {
    total += valueDistance(values[i], values[i + 1], attribute);
    distances.push(total);
  }
  if (total === 0) return values.map((_, i) => i / (values.length - 1));
  return distances.map((d) => d / total);
}

function normalizeTransformValues(values: string[], type: string): string[] {
  const parsed = values.map((v) => v.match(NUMBER)?.map(Number) ?? []);
  if (parsed.some((nums) => nums.length === 0)) return values;

  if (type === 'translate') {
    const two = parsed.some((nums) => nums.length >= 2);
    return parsed.map((nums) => (two ? `${nums[0]} ${nums[1] ?? 0}` : `${nums[0]}`));
  }
  if (type === 'scale') {
    const two = parsed.some((nums) => nums.length >= 2);
    return parsed.map((nums) =>
      two ? `${nums[0]} ${nums[1] ?? nums[0]}` : `${nums[0]}`,
    );
  }
  if (type === 'rotate') {
    const three = parsed.some((nums) => nums.length >= 3);
    return parsed.map((nums) =>
      three ? `${nums[0]} ${nums[1] ?? 0} ${nums[2] ?? 0}` : `${nums[0]}`,
    );
  }
  return values;
}

function defaultTransformFrom(target: Element, type: string): string {
  const raw = target.getAttribute('transform') || '';
  const match = new RegExp(`${type}\\s*\\(([^)]*)\\)`, 'i').exec(raw);
  if (match && match[1].trim()) return match[1].trim();
  if (type === 'translate') return '0 0';
  if (type === 'scale') return '1 1';
  return '0';
}

function validateTimes(times: number[], count: number, mode: string): void {
  if (
    times.length !== count ||
    times[0] !== 0 ||
    times.some(
      (v, i) => !Number.isFinite(v) || v < 0 || v > 1 || (i > 0 && v < times[i - 1]),
    ) ||
    (mode !== 'discrete' && count > 1 && times.at(-1) !== 1)
  ) {
    throw new ConversionError('Invalid animation keyTimes.');
  }
}

function parseSplines(raw: string, expected: number): number[][] {
  const splines = splitList(raw).map((v) =>
    v
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number),
  );
  if (
    splines.length !== expected ||
    splines.some(
      (v) =>
        v.length !== 4 ||
        v.some((n) => !Number.isFinite(n)) ||
        v[0] < 0 ||
        v[0] > 1 ||
        v[2] < 0 ||
        v[2] > 1,
    )
  ) {
    throw new ConversionError('Invalid animation keySplines.');
  }
  return splines;
}

function computeCycleState(
  anim: BaseAnimation,
  time: number,
): { phase: number; iteration: number } | null {
  const elapsed = time - anim.begin;
  const end = anim.duration * anim.repeat;
  if (elapsed < 0 || (elapsed >= end && !anim.freeze)) return null;
  if (elapsed >= end) {
    const phase = anim.repeat % 1 || 1;
    const iteration = Number.isFinite(anim.repeat)
      ? Math.max(0, Math.ceil(anim.repeat) - 1)
      : 0;
    return { phase, iteration };
  }
  const phase = Number.isFinite(anim.duration)
    ? (elapsed % anim.duration) / anim.duration
    : 0;
  const iteration = Number.isFinite(anim.duration)
    ? Math.floor(elapsed / anim.duration)
    : 0;
  return { phase, iteration };
}

export class Document {
  readonly meta: SvgMetadata;
  readonly root: Element;
  readonly animations: Animation[];
  private readonly originals = new Map<Element, Map<string, string | null>>();

  constructor(svg: string) {
    this.meta = inspect(svg);
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (!doc.documentElement) throw new ConversionError('The SVG root is missing.');
    this.root = doc.documentElement;
    if (!this.root.hasAttribute('viewBox'))
      this.root.setAttribute('viewBox', `0 0 ${this.meta.width} ${this.meta.height}`);
    clearSvgBackground(this.root);

    const allElements = Array.from(this.root.getElementsByTagName('*'));
    const ids = new Map(
      allElements
        .filter((e) => e.hasAttribute('id'))
        .map((e) => [e.getAttribute('id'), e]),
    );
    const attrAnimations: AttributeAnimation[] = [];
    const motionAnimations: MotionAnimation[] = [];

    const recordOriginal = (target: Element, attribute: string) => {
      let map = this.originals.get(target);
      if (!map) {
        map = new Map();
        this.originals.set(target, map);
      }
      if (!map.has(attribute)) {
        map.set(
          attribute,
          target.hasAttribute(attribute) ? target.getAttribute(attribute) : null,
        );
      }
    };

    for (const node of allElements) {
      const tag = node.localName ?? '';
      if (
        !['animate', 'animateTransform', 'animateColor', 'animateMotion', 'set'].includes(
          tag,
        )
      )
        continue;

      const get = (name: string, fallback = ''): string =>
        node.getAttribute(name) ?? fallback;
      const href = get('href', get('xlink:href'));
      const target = href
        ? ids.get(href.startsWith('#') ? href.slice(1) : href)
        : (node.parentNode as Element | null);
      if (!target) throw new ConversionError(`Animation target ${href} does not exist.`);

      const begin = seconds(get('begin', '0s'));
      const durText = get('dur').trim();
      const duration =
        tag === 'set' && (!durText || durText === 'indefinite')
          ? Infinity
          : seconds(durText);
      const repeat =
        get('repeatCount', '1').trim() === 'indefinite'
          ? Infinity
          : Number(get('repeatCount', '1').trim());
      const freeze = get('fill') === 'freeze';
      const accumulate = get('accumulate', 'none') === 'sum';

      if (tag === 'animateMotion') {
        const mpath = Array.from(node.childNodes).find(
          (child) => (child as Element).localName === 'mpath',
        ) as Element | undefined;
        let motion: MotionPath | null = null;
        if (mpath) {
          const mpathHref =
            mpath.getAttribute('href') ?? mpath.getAttribute('xlink:href') ?? '';
          const pathTarget = mpathHref.startsWith('#')
            ? ids.get(mpathHref.slice(1))
            : undefined;
          const d = pathTarget?.getAttribute('d');
          if (!d)
            throw new ConversionError(
              `Motion mpath target ${mpathHref || '(missing)'} does not exist or has no path data.`,
            );
          motion = parseMotionPath(d);
        } else if (node.hasAttribute('path')) {
          motion = parseMotionPath(get('path'));
        } else if (node.hasAttribute('values')) {
          motion = motionFromPoints(splitList(get('values')).map(parsePointPair));
        } else if (node.hasAttribute('to') || node.hasAttribute('by')) {
          const fromPt = node.hasAttribute('from') ? parsePointPair(get('from')) : [0, 0];
          const toPt = node.hasAttribute('to')
            ? parsePointPair(get('to'))
            : (() => {
                const byPt = parsePointPair(get('by'));
                return [fromPt[0] + byPt[0], fromPt[1] + byPt[1]] as [number, number];
              })();
          motion = motionFromPoints([
            [fromPt[0], fromPt[1]],
            [toPt[0], toPt[1]],
          ]);
        }
        if (!motion) {
          throw new ConversionError(
            '<animateMotion> requires path, mpath, values, or from/to.',
          );
        }

        const defaultMode =
          node.hasAttribute('keyTimes') || node.hasAttribute('keyPoints')
            ? 'linear'
            : 'paced';
        const mode = get('calcMode', defaultMode);
        if (!['linear', 'spline', 'discrete', 'paced'].includes(mode)) {
          throw new ConversionError(`Unsupported calcMode: ${mode}.`);
        }

        let keyPoints: number[] | null = null;
        if (node.hasAttribute('keyPoints')) {
          keyPoints = splitList(get('keyPoints')).map(Number);
          if (
            keyPoints.length === 0 ||
            keyPoints.some((v) => !Number.isFinite(v) || v < 0 || v > 1)
          ) {
            throw new ConversionError('Invalid animation keyPoints.');
          }
        }

        let times: number[];
        if (mode === 'paced') {
          times = [0, 1];
        } else if (node.hasAttribute('keyTimes')) {
          times = splitList(get('keyTimes')).map(Number);
          if (keyPoints && times.length !== keyPoints.length) {
            throw new ConversionError('Invalid animation keyTimes.');
          }
          validateTimes(times, times.length, mode);
          if (
            !keyPoints &&
            times.length !== motion.stopLengths.length &&
            times.length > 1
          ) {
            keyPoints = times.map((_, i) => i / (times.length - 1));
          }
        } else {
          const count = keyPoints
            ? keyPoints.length
            : Math.max(2, motion.stopLengths.length);
          times = Array.from(
            { length: count },
            (_, i) => i / (mode === 'discrete' ? count : Math.max(1, count - 1)),
          );
        }

        const splines =
          mode === 'spline' && times.length > 1
            ? parseSplines(get('keySplines'), times.length - 1)
            : [];

        const rotateRaw = get('rotate', '0').trim();
        let rotateMode: MotionAnimation['rotateMode'] = 'none';
        if (rotateRaw === 'auto' || rotateRaw === 'auto-reverse') {
          rotateMode = rotateRaw;
        } else if (rotateRaw !== '' && rotateRaw !== '0') {
          const angle = Number(rotateRaw);
          if (!Number.isFinite(angle)) {
            throw new ConversionError(`Invalid animateMotion rotate: ${rotateRaw}.`);
          }
          rotateMode = angle;
        }

        recordOriginal(target, 'transform');
        motionAnimations.push({
          kind: 'motion',
          target,
          begin,
          duration,
          repeat,
          times,
          splines,
          mode,
          freeze,
          accumulate,
          motion,
          keyPoints,
          rotateMode,
        });
        node.parentNode?.removeChild(node);
        continue;
      }

      const attribute = get('attributeName');
      if (!ATTRIBUTES.has(attribute))
        throw new ConversionError(`Animation of ${attribute} is unsupported.`);

      const transform = tag === 'animateTransform' ? get('type') : null;
      if (
        tag === 'animateTransform' &&
        (!['transform', 'gradientTransform', 'patternTransform'].includes(attribute) ||
          !['translate', 'scale', 'rotate', 'skewX', 'skewY'].includes(transform ?? ''))
      )
        throw new ConversionError('Unsupported animateTransform type or target.');

      let additive = get('additive', 'replace');
      if (!['replace', 'sum'].includes(additive)) {
        throw new ConversionError(`Unsupported additive mode: ${additive}.`);
      }

      const defaultMode =
        tag === 'set'
          ? 'discrete'
          : !node.hasAttribute('calcMode') && DISCRETE_ATTRIBUTES.has(attribute)
            ? 'discrete'
            : 'linear';
      const mode = tag === 'set' ? 'discrete' : get('calcMode', defaultMode);
      if (!['linear', 'spline', 'discrete', 'paced'].includes(mode))
        throw new ConversionError(`Unsupported calcMode: ${mode}.`);

      let values: string[];
      if (tag === 'set') {
        values = [get('to')];
      } else if (node.hasAttribute('values')) {
        values = splitList(get('values'));
      } else if (node.hasAttribute('by')) {
        const byVal = get('by').trim();
        if (node.hasAttribute('from')) {
          const fromVal = get('from').trim();
          values = [fromVal, addValues(fromVal, byVal, attribute)];
        } else {
          if (!node.hasAttribute('additive')) additive = 'sum';
          const zeroVal =
            transform === 'scale'
              ? '1 1'
              : transform === 'translate'
                ? '0 0'
                : transform
                  ? '0'
                  : '0';
          values = [zeroVal, byVal];
        }
      } else {
        const fromFallback = transform
          ? defaultTransformFrom(target, transform)
          : target.getAttribute(attribute) || DEFAULT_ATTR_VALUES[attribute] || '';
        values = [get('from', fromFallback).trim(), get('to').trim()];
      }

      if (values.some((v) => !v))
        throw new ConversionError('Animations need values or explicit from/to values.');

      if (transform) values = normalizeTransformValues(values, transform);

      const times =
        mode === 'paced'
          ? pacedTimes(values, attribute)
          : node.hasAttribute('keyTimes')
            ? splitList(get('keyTimes')).map(Number)
            : values.map(
                (_, i) =>
                  i /
                  (mode === 'discrete' ? values.length : Math.max(1, values.length - 1)),
              );
      validateTimes(times, values.length, mode);

      const splines =
        mode === 'spline' && values.length > 1
          ? parseSplines(get('keySplines'), values.length - 1)
          : [];

      if (mode !== 'discrete') {
        for (let i = 0; i < values.length - 1; i++) {
          interpolate(values[i], values[i + 1], 0.5, attribute);
        }
      }

      recordOriginal(target, attribute);
      attrAnimations.push({
        kind: 'attribute',
        target,
        attribute,
        begin,
        duration,
        repeat,
        values,
        times,
        splines,
        mode,
        transform,
        additive: additive as 'replace' | 'sum',
        freeze,
        accumulate,
      });
      node.parentNode?.removeChild(node);
    }

    // Remove <metadata> elements so snapshots are compact and clean
    for (const metaNode of Array.from(this.root.getElementsByTagName('metadata'))) {
      metaNode.parentNode?.removeChild(metaNode);
    }

    // Apply attribute animations first, then motion animations (post-multiplied per SMIL spec)
    this.animations = [...attrAnimations, ...motionAnimations];
  }

  metadata() {
    return { ...this.meta };
  }

  snapshot(time: number, width: number, height: number): string {
    for (const [target, attrs] of this.originals) {
      for (const [attribute, original] of attrs) {
        if (original === null) target.removeAttribute(attribute);
        else target.setAttribute(attribute, original);
      }
    }

    for (const anim of this.animations) {
      const state = computeCycleState(anim, time);
      if (!state) continue;
      const { phase, iteration } = state;

      if (anim.kind === 'motion') {
        let u = phase;
        if (anim.mode !== 'paced') {
          let i = 0;
          while (i + 1 < anim.times.length && anim.times[i + 1] <= phase) i++;
          if (anim.mode === 'discrete') {
            if (anim.keyPoints) u = anim.keyPoints[i];
            else
              u = anim.motion.totalLength
                ? (anim.motion.stopLengths[i] ?? anim.motion.totalLength) /
                  anim.motion.totalLength
                : 0;
          } else if (i >= anim.times.length - 1) {
            u = anim.keyPoints ? anim.keyPoints.at(-1)! : 1;
          } else {
            const span = anim.times[i + 1] - anim.times[i];
            let fraction = span ? (phase - anim.times[i]) / span : 1;
            if (anim.mode === 'spline') fraction = ease(fraction, anim.splines[i]);
            if (anim.keyPoints) {
              u =
                anim.keyPoints[i] +
                (anim.keyPoints[i + 1] - anim.keyPoints[i]) * fraction;
            } else if (
              anim.motion.totalLength > 0 &&
              anim.motion.stopLengths.length === anim.times.length
            ) {
              const s0 = anim.motion.stopLengths[i] / anim.motion.totalLength;
              const s1 = anim.motion.stopLengths[i + 1] / anim.motion.totalLength;
              u = s0 + (s1 - s0) * fraction;
            } else {
              u = anim.times[i] + (anim.times[i + 1] - anim.times[i]) * fraction;
            }
          }
        }
        const pos = sampleMotionPath(anim.motion, u);
        let x = pos.x;
        let y = pos.y;
        if (anim.accumulate && iteration > 0) {
          x += iteration * (anim.motion.endPoint.x - anim.motion.startPoint.x);
          y += iteration * (anim.motion.endPoint.y - anim.motion.startPoint.y);
        }
        let motionTransform = `translate(${fmt(x)},${fmt(y)})`;
        if (anim.rotateMode === 'auto') motionTransform += ` rotate(${fmt(pos.angle)})`;
        else if (anim.rotateMode === 'auto-reverse')
          motionTransform += ` rotate(${fmt(pos.angle + 180)})`;
        else if (typeof anim.rotateMode === 'number')
          motionTransform += ` rotate(${fmt(anim.rotateMode)})`;

        const prev = anim.target.getAttribute('transform') || '';
        anim.target.setAttribute(
          'transform',
          prev ? `${prev} ${motionTransform}` : motionTransform,
        );
        continue;
      }

      let i = 0;
      while (i + 1 < anim.times.length && anim.times[i + 1] <= phase) i++;
      let value = anim.values[i];
      if (anim.mode !== 'discrete' && i < anim.values.length - 1) {
        const span = anim.times[i + 1] - anim.times[i];
        let fraction = span ? (phase - anim.times[i]) / span : 1;
        if (anim.mode === 'spline') fraction = ease(fraction, anim.splines[i]);
        value = interpolate(value, anim.values[i + 1], fraction, anim.attribute);
      }
      if (anim.accumulate && iteration > 0 && anim.mode !== 'discrete') {
        value = addValues(value, anim.values.at(-1)!, anim.attribute, iteration);
      }

      if (anim.transform) {
        const piece = `${anim.transform}(${value})`;
        if (anim.additive === 'sum') {
          const prev = anim.target.getAttribute(anim.attribute) || '';
          anim.target.setAttribute(anim.attribute, prev ? `${prev} ${piece}` : piece);
        } else {
          anim.target.setAttribute(anim.attribute, piece);
        }
      } else if (anim.additive === 'sum') {
        const prev =
          anim.target.getAttribute(anim.attribute) ??
          DEFAULT_ATTR_VALUES[anim.attribute] ??
          '0';
        anim.target.setAttribute(anim.attribute, addValues(prev, value, anim.attribute));
      } else {
        anim.target.setAttribute(anim.attribute, value);
      }
    }

    this.root.setAttribute('width', String(width));
    this.root.setAttribute('height', String(height));
    const originalStyle = this.root.getAttribute('style') || '';
    this.root.setAttribute(
      'style',
      originalStyle.replace(/(?:^|;)\s*(?:width|height)\s*:[^;]*/gi, '') +
        `;width:${width}px;height:${height}px`,
    );
    return new XMLSerializer().serializeToString(this.root);
  }
}
