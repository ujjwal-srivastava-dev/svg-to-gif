import { useMemo, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, streamGif } from '../lib/client.ts';
import { mediaTimeline } from '../lib/media.ts';
import { inspectMedia } from '../lib/media-frames.ts';
import { exportMedia } from '../lib/media-export.ts';
import { presetDimensions } from '../lib/presets.ts';
import { errorMessage } from '../lib/errors.ts';
import { clearSvgBackground } from '../lib/svg-background.ts';
import type {
  SvgMetadata,
  SourceFile,
  ExportSettings,
  ExportResult,
  ConversionProgress,
  JobSnapshot,
  SessionInfo,
} from '../lib/types.ts';

export function detectedDuration(source: SourceFile, start: number) {
  const remaining =
    source.kind === 'svg'
      ? source.meta.duration
      : Math.max(0, Math.min(120, source.meta.duration - start));
  return Number(remaining.toFixed(6));
}

export function defaults(source?: SourceFile): ExportSettings {
  const meta = source?.meta ?? { width: 480, height: 480 };
  const gif = source?.kind === 'gif';
  const keepOriginal =
    gif &&
    Math.max(meta.width, meta.height) <= 4096 &&
    meta.width * meta.height * source.frames.length <= 800_000_000;
  const scale = keepOriginal ? 1 : Math.min(1, 480 / meta.width, 480 / meta.height);
  return {
    width: Math.max(16, Math.round(meta.width * scale)),
    height: Math.max(16, Math.round(meta.height * scale)),
    fps: gif
      ? 'original'
      : source?.kind === 'video' && source.meta.duration > 72
        ? 15
        : 25,
    duration: source ? detectedDuration(source, 0) : 1,
    start: 0,
    speed: 1,
    colors: 256,
    loop: gif ? source.loop : 0,
    dither: false,
    background: 'transparent',
    customColor: '#ffffff',
    removal: 'none',
    autoEdgeColor: true,
    innerColor: null,
    keyColor: '#ffffff',
    tolerance: 30,
    aspect: true,
    autoDuration: true,
    preset: !source || scale < 1 ? '480' : 'original',
  };
}

export function useConverter() {
  const [token, setToken] = useState<string | null>(null);
  const [mode, setMode] = useState<SessionInfo['mode']>('jobs');
  const [maxRequestBytes, setMaxRequestBytes] = useState(20 * 1024 * 1024);
  const [source, setSource] = useState<SourceFile | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [settings, setSettings] = useState<ExportSettings>(defaults());
  const [result, setResult] = useState<ExportResult | null>(null);
  const [resultTab, setResultTab] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ConversionProgress>({
    progress: 0,
    message: 'Preparing export',
  });
  const [cancelling, setCancelling] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState({
    text: 'Connecting to the converter…',
    error: false,
  });
  const input = useRef<HTMLInputElement>(null);
  const loadController = useRef<AbortController | null>(null);
  const dragDepth = useRef(0);
  const exportController = useRef<AbortController | null>(null);
  const [previewKey, setPreviewKey] = useState(0);
  const locked = busy || loading;
  const tell = (text: string, error = false) => setNotice({ text, error });
  const set = <K extends keyof ExportSettings>(name: K, value: ExportSettings[K]) =>
    setSettings((s) => ({
      ...s,
      [name]: value,
      ...(source && name === 'start' && s.autoDuration
        ? { duration: detectedDuration(source, Number(value)) }
        : {}),
    }));

  useEffect(() => {
    const controller = new AbortController();
    api<SessionInfo>('/api/session', null, undefined, controller.signal)
      .then((session) => {
        setToken(session.token);
        setMode(session.mode);
        setMaxRequestBytes(session.maxRequestBytes);
        if (!loadController.current)
          setNotice({ text: 'Ready. Choose a file or try the sample.', error: false });
      })
      .catch((error) => {
        if (
          !loadController.current &&
          !(error instanceof Error && error.name === 'AbortError')
        )
          setNotice({
            text: 'SVG service unavailable. GIF and video exports still work locally.',
            error: true,
          });
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (source?.kind !== 'svg') {
      setPreview(null);
      return;
    }
    const document = new DOMParser().parseFromString(source.svg, 'image/svg+xml');
    const root = document.documentElement;
    clearSvgBackground(root);
    if (!root.hasAttribute('viewBox'))
      root.setAttribute('viewBox', `0 0 ${source.meta.width} ${source.meta.height}`);
    const width = Math.min(4096, Math.max(16, Number(settings.width) || 16));
    const height = Math.min(4096, Math.max(16, Number(settings.height) || 16));
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    root.style.width = `${width}px`;
    root.style.height = `${height}px`;
    const svg = new XMLSerializer().serializeToString(document);
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [source, settings.width, settings.height, previewKey]);
  useEffect(() => {
    setResult(null);
    setResultTab(false);
  }, [
    source?.kind === 'svg' ? null : settings,
    settings.background,
    settings.customColor,
  ]);
  useEffect(() => {
    return () => {
      if (result?.url.startsWith('blob:')) URL.revokeObjectURL(result.url);
    };
  }, [result]);
  useEffect(
    () => () => {
      loadController.current?.abort();
      exportController.current?.abort();
    },
    [],
  );
  useEffect(() => {
    const prevent = (event: DragEvent) => event.preventDefault();
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const finish = () => {
      setJobId(null);
      setBusy(false);
      setCancelling(false);
    };
    async function poll() {
      try {
        const job = await api<JobSnapshot>(
          `/api/jobs/${jobId}`,
          token,
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        failures = 0;
        setProgress(job);
        if (job.state === 'done' && job.result) {
          setResult({ ...job.result, url: `/api/jobs/${jobId}/download` });
          setResultTab(true);
          tell('Ready to export.');
          finish();
          return;
        }
        if (job.state === 'cancelled' || job.state === 'error') {
          setNotice({
            text:
              job.state === 'cancelled'
                ? 'Export cancelled. Adjust settings and try again.'
                : job.message,
            error: job.state === 'error',
          });
          finish();
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (
          ++failures >= 6 ||
          (error instanceof ApiError && (error.status === 404 || error.status === 403))
        ) {
          setNotice({ text: errorMessage(error), error: true });
          finish();
          return;
        }
        setNotice({
          text: 'Connection interrupted. Retrying export status…',
          error: true,
        });
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 450);
    }
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [jobId, token]);

  async function loadFile(file: File | undefined) {
    if (!file || locked) return;
    if (input.current) input.current.value = '';
    const isSvg = /\.svg$/i.test(file.name);
    if (
      !isSvg &&
      !/\.(gif|mp4|webm|mov|m4v|ogv|mkv)$/i.test(file.name) &&
      !file.type.startsWith('video/')
    )
      return tell('Choose an SVG, GIF, or video file.', true);
    if (isSvg && !token) return tell('SVG service unavailable. Try again shortly.', true);
    if (isSvg && file.size > Math.min(10 * 1024 * 1024, maxRequestBytes))
      return tell(
        `Choose an SVG smaller than ${Math.min(10, maxRequestBytes / 1024 / 1024)} MB.`,
        true,
      );
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    const { signal } = controller;
    setLoading(true);
    tell('Reading dimensions and animation…');
    try {
      let next: SourceFile;
      if (isSvg) {
        const svg = await file.text();
        const meta = await api<SvgMetadata>(
          '/api/inspect',
          token,
          { svg },
          signal,
          maxRequestBytes,
        );
        next = { kind: 'svg', svg, meta, name: file.name, size: file.size };
      } else next = await inspectMedia(file, signal);
      if (signal.aborted) return;
      setSource(next);
      setPreviewKey((key) => key + 1);
      setSettings(defaults(next));
      setResult(null);
      setResultTab(false);
      tell(
        next.kind !== 'svg'
          ? 'Processed on this device. Your file stays in this browser.'
          : next.meta.animations
            ? 'Animation detected. Ready to export.'
            : 'Static SVG detected. Your GIF will contain one frame.',
      );
    } catch (error) {
      if (!signal.aborted) tell(errorMessage(error), true);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }
  async function sample() {
    try {
      const response = await fetch('/sample.svg');
      if (!response.ok) throw new Error('Could not load the sample.');
      await loadFile(
        new File([await response.text()], 'Location.svg', { type: 'image/svg+xml' }),
      );
    } catch (error) {
      tell(errorMessage(error), true);
    }
  }
  function dimension(name: 'width' | 'height', value: string) {
    const metadata = source?.meta;
    if (!metadata) return;
    setSettings((s) => {
      const next = { ...s, [name]: value, preset: 'custom' };
      if (s.aspect && Number(value) > 0) {
        const other = name === 'width' ? 'height' : 'width';
        next[other] = Math.round((Number(value) * metadata[other]) / metadata[name]);
      }
      return next;
    });
  }
  function preset(value: string) {
    const metadata = source?.meta;
    if (!metadata) return;
    setSettings((s) => {
      if (value === 'custom') return { ...s, preset: value };
      const dimensions = presetDimensions(value, metadata, s.aspect);
      if (!dimensions) return s;
      return {
        ...s,
        preset: value,
        ...dimensions,
      };
    });
  }
  const width = Number(settings.width);
  const height = Number(settings.height);
  const duration = Number(settings.duration);
  const media = source && source.kind !== 'svg' ? source : null;
  const timeline = useMemo(
    () => (media ? mediaTimeline(media, settings) : null),
    [media, settings],
  );
  const outputDuration = timeline
    ? timeline.reduce((sum, f) => sum + f.delay, 0) / 100
    : duration;
  const frames = timeline
    ? timeline.length
    : source?.meta.animations
      ? Math.max(1, Math.round(duration * Number(settings.fps)))
      : 1;
  const tooLarge = frames > 1800 || width * height * frames > 800000000;
  const invalid =
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 16 ||
    height < 16 ||
    width > 4096 ||
    height > 4096 ||
    !Number.isFinite(duration) ||
    duration < 0.02 ||
    duration > 120 ||
    !Number.isFinite(Number(settings.start)) ||
    Number(settings.start) < 0 ||
    settings.start === '' ||
    (media ? !frames : Number(settings.start) > 3600);
  const estimate = !source
    ? 'Choose a file to see export details.'
    : tooLarge
      ? 'Export is too large. Reduce size, frame rate, or duration.'
      : media && !frames
        ? 'Keep the clip within the source and the GIF between 0.02 and 120 seconds.'
        : invalid
          ? 'Set valid dimensions, duration, and start time.'
          : `${width} × ${height} px · ${frames} ${frames === 1 ? 'frame' : 'frames'} · ${outputDuration.toFixed(2)} sec`;
  async function convert(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source || locked || invalid || tooLarge || (source.kind === 'svg' && !token))
      return;
    setBusy(true);
    setResult(null);
    setResultTab(false);
    setCancelling(false);
    setProgress({ progress: 0, message: 'Preparing export' });
    tell('Preparing your GIF. Keep this page open until the export is ready.');
    const options = {
      width,
      height,
      duration,
      fps: Number(settings.fps),
      start: Number(settings.start),
      colors: Number(settings.colors),
      loop: Number(settings.loop),
      dither: settings.dither,
      background:
        settings.background === 'custom' ? settings.customColor : settings.background,
    };
    try {
      if (source.kind !== 'svg' || mode === 'stream') {
        const controller = new AbortController();
        exportController.current = controller;
        try {
          const output =
            source.kind !== 'svg'
              ? await exportMedia(source, settings, controller.signal, setProgress)
              : await streamGif(
                  { svg: source.svg, options },
                  token!,
                  maxRequestBytes,
                  controller.signal,
                  setProgress,
                );
          if (!controller.signal.aborted) {
            setResult({ ...output.result, url: URL.createObjectURL(output.blob) });
            setResultTab(true);
            setProgress({ progress: 1, message: 'GIF ready' });
            tell('Ready to export.');
          }
        } finally {
          exportController.current = null;
          setBusy(false);
          setCancelling(false);
        }
        return;
      }
      const { id } = await api<{ id: string }>('/api/convert', token, {
        svg: source.svg,
        options,
      });
      setJobId(id);
    } catch (error) {
      const cancelled = error instanceof Error && error.name === 'AbortError';
      tell(
        cancelled
          ? 'Export cancelled. Adjust settings and try again.'
          : errorMessage(error),
        !cancelled,
      );
      setBusy(false);
    }
  }
  async function cancel() {
    if (exportController.current) {
      setCancelling(true);
      exportController.current.abort();
      return;
    }
    if (!jobId) return;
    setCancelling(true);
    try {
      await api(`/api/jobs/${jobId}/cancel`, token, {});
    } catch (error) {
      tell(errorMessage(error), true);
      setCancelling(false);
    }
  }
  const percent = Math.round(progress.progress * 100);
  return {
    token,
    mode,
    maxInputMB: Math.min(10, maxRequestBytes / 1024 / 1024),
    source,
    preview,
    previewKey,
    media,
    settings,
    result,
    resultTab,
    loading,
    busy,
    jobId,
    progress,
    cancelling,
    dragging,
    notice:
      result && !notice.error
        ? { text: 'Your GIF is ready. Preview it here or download below.', error: false }
        : notice,
    input,
    dragDepth,
    locked,
    setSettings,
    setResultTab,
    setDragging,
    set,
    loadFile,
    sample,
    dimension,
    preset,
    invalid,
    tooLarge,
    estimate,
    convert,
    cancel,
    percent,
    restartPreview: () => setPreviewKey((key) => key + 1),
  };
}

export type ConverterController = ReturnType<typeof useConverter>;
