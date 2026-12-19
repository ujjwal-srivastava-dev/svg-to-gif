import { canPickColor } from '../lib/media.ts';
import MediaPreview from './MediaPreview';
import type { ConverterController } from '../hooks/useConverter.ts';
import { bytes } from '../lib/client.ts';

export default function PreviewPanel({
  controller,
}: {
  controller: ConverterController;
}) {
  const {
    source,
    media,
    previewKey,
    set,
    busy,
    preview,
    result,
    resultTab,
    setResultTab,
    dragging,
    locked,
    token,
    input,
    sample,
    dragDepth,
    setDragging,
    loadFile,
    settings,
    restartPreview,
    maxInputMB,
  } = controller;
  const background =
    settings.background === 'custom' ? settings.customColor : settings.background;
  const transparent = resultTab || background === 'transparent';
  const previewName =
    source?.kind === 'svg'
      ? 'SVG'
      : source?.kind === 'gif'
        ? 'GIF'
        : source
          ? 'Video'
          : 'Source';
  const image = resultTab ? result?.url : preview;
  function sourceSummary() {
    if (!source) return 'Choose a file to preview and export.';
    const { width, height, animations, duration } = source.meta;
    const details = media
      ? `${media.kind === 'gif' ? media.frames.length + ' frames' : 'Video'} · ${duration.toFixed(2)}s`
      : animations
        ? `${animations} animated attributes`
        : 'Static SVG';
    return `${Math.round(width)} × ${Math.round(height)} · ${bytes(source.size)} · ${details}`;
  }
  return (
    <section className="panel lg:sticky lg:top-4" aria-label="Animation preview">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
        <h2 className="font-semibold">Canvas</h2>
        <div
          className="flex gap-1 rounded-lg border border-white/10 p-1"
          role="group"
          aria-label="Preview selection"
        >
          {[false, true].map((isResult) => (
            <button
              key={String(isResult)}
              type="button"
              disabled={isResult && !result}
              aria-pressed={resultTab === isResult}
              onClick={() => setResultTab(isResult)}
              className={`rounded-md px-3 py-1.5 text-xs ${resultTab === isResult ? 'bg-slate-600/60 text-white' : 'text-slate-400'}`}
            >
              {isResult ? 'Exported GIF' : `${previewName} preview`}
            </button>
          ))}
        </div>
      </div>
      <div
        className={`relative flex h-[420px] items-center justify-center p-6 sm:h-[560px] lg:h-[clamp(300px,calc(100dvh-265px),560px)] ${source ? (transparent ? 'checkerboard' : '') : 'dotted'} ${dragging ? 'outline-2 -outline-offset-2 outline-accent' : ''}`}
        style={{ backgroundColor: source && !transparent ? background : undefined }}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!locked) {
            dragDepth.current++;
            setDragging(true);
          }
        }}
        onDragLeave={() => {
          if (--dragDepth.current <= 0) {
            dragDepth.current = 0;
            setDragging(false);
          }
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          loadFile(event.dataTransfer.files[0]);
        }}
      >
        {media && !resultTab ? (
          <MediaPreview
            key={previewKey}
            source={media}
            settings={settings}
            busy={busy}
            pick={(color) => set('keyColor', color)}
          />
        ) : source && image ? (
          <img
            src={image}
            alt={
              resultTab
                ? 'Exported GIF animation'
                : 'SVG animation at selected output dimensions'
            }
            className="max-h-full max-w-full object-contain"
            style={{ backgroundColor: resultTab ? 'transparent' : background }}
          />
        ) : (
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="grid h-20 w-16 -rotate-6 place-items-center rounded-xl border border-accent/40 bg-accent/10 font-mono text-lg text-accent">
              GIF
            </div>
            <h3 className="mt-2 text-lg font-medium">A little motion goes a long way.</h3>
            <p className="text-sm text-slate-400">Drop an SVG, GIF, or video here</p>
            <button
              type="button"
              className="primary"
              disabled={locked}
              onClick={() => input.current?.click()}
            >
              Choose file
            </button>
            <button
              type="button"
              className="text-button"
              disabled={locked || !token}
              onClick={sample}
            >
              Or try the sample animation ↗
            </button>
            <span className="text-xs text-slate-500">
              SVG up to {maxInputMB} MB · GIF up to 64 MB · MP4, WebM &amp; more
            </span>
          </div>
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-[#18211b]/95 text-xl font-semibold text-accent">
            Drop your file here
          </div>
        )}
      </div>
      {source && !resultTab && (
        <div className="flex items-center justify-between gap-3 border-t border-white/10 px-5 py-3 text-xs text-slate-400">
          <span>
            {media ? 'Clip preview' : 'Live preview'} · {settings.width || '—'} ×{' '}
            {settings.height || '—'} px ·{' '}
            {background === 'transparent'
              ? 'Transparent (checkerboard)'
              : background.toUpperCase()}
            .{' '}
            {media && canPickColor(settings)
              ? 'Click the image to pick a color to remove.'
              : 'Export to check GIF timing and colors.'}
          </span>
          <button type="button" className="text-button shrink-0" onClick={restartPreview}>
            Restart ↻
          </button>
        </div>
      )}
      <div className="flex items-center justify-between gap-4 border-t border-white/10 px-5 py-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {source?.name || 'No file selected'}
          </p>
          <p className="mt-1 text-xs text-slate-400">{sourceSummary()}</p>
        </div>
        {source && (
          <button
            type="button"
            className="text-button shrink-0"
            disabled={locked}
            onClick={() => input.current?.click()}
          >
            Replace file
          </button>
        )}
      </div>
      {result && (
        <p className="border-t border-white/10 px-5 py-4 text-sm text-accent">
          Export ready · {result.width} × {result.height} · {result.frames} frames ·{' '}
          {result.duration}s · {bytes(result.bytes)}
        </p>
      )}
    </section>
  );
}
