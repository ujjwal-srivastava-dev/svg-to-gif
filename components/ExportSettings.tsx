import { canPickColor } from '../lib/media.ts';
import type { ConverterController } from '../hooks/useConverter.ts';
import { defaults, detectedDuration } from '../hooks/useConverter.ts';
import { presetDimensions, resolutionPresets } from '../lib/presets.ts';
import { Field, Check } from './FormControls';

export default function ExportSettings({
  controller,
}: {
  controller: ConverterController;
}) {
  const {
    source,
    media,
    settings,
    locked,
    setSettings,
    convert,
    preset,
    dimension,
    set,
    tooLarge,
    invalid,
    estimate,
    token,
    busy,
    loading,
    progress,
    percent,
    jobId,
    cancelling,
    cancel,
    result,
    notice,
    mode,
  } = controller;
  const startField = (
    <Field label="Start at (sec)">
      <input
        className="field"
        type="number"
        min="0"
        max={media ? media.meta.duration : 3600}
        step="any"
        required
        value={settings.start}
        onChange={(e) => set('start', e.target.value)}
      />
    </Field>
  );
  return (
    <aside className="panel">
      <div className="flex items-center justify-between border-b border-white/10 px-5 py-5">
        <h2 className="font-semibold">Export settings</h2>
        <button
          type="button"
          className="text-button"
          disabled={!source || locked}
          onClick={() => setSettings(defaults(source!))}
        >
          Reset
        </button>
      </div>
      <form onSubmit={convert} className="p-5 pb-0">
        <fieldset disabled={!source || locked} className="disabled:opacity-45">
          <legend className="sr-only">GIF export settings</legend>
          <Field label="Output size">
            <select
              className="field"
              value={settings.preset}
              onChange={(e) => preset(e.target.value)}
            >
              {resolutionPresets.map(({ id, label, width, height }) => (
                <option key={id} value={id}>
                  {label} · {width} × {height}
                </option>
              ))}
              <option value="original">Original dimensions</option>
              <option value="custom">Custom dimensions</option>
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            {(['width', 'height'] as const).map((name) => (
              <Field key={name} label={`${name === 'width' ? 'Width' : 'Height'} (px)`}>
                <input
                  className="field"
                  type="number"
                  min="16"
                  max="4096"
                  step="1"
                  required
                  value={settings[name]}
                  onChange={(e) => dimension(name, e.target.value)}
                />
              </Field>
            ))}
          </div>
          <Check
            checked={settings.aspect}
            onChange={(e) =>
              setSettings((s) => ({
                ...s,
                aspect: e.target.checked,
                ...(s.preset !== 'custom'
                  ? presetDimensions(s.preset, source!.meta, e.target.checked)
                  : e.target.checked
                    ? {
                        height: Math.round(
                          (Number(s.width) * source!.meta.height) / source!.meta.width,
                        ),
                      }
                    : {}),
              }))
            }
          >
            Keep aspect ratio
          </Check>
          <p className="mb-4 text-xs leading-relaxed text-slate-400">
            Presets fit your artwork inside the selected resolution when aspect ratio is
            locked. Custom sizes support up to 4096 px per side.
          </p>
          <div className="my-5 border-t border-white/10" />
          <div className="grid grid-cols-2 gap-3">
            {media && (
              <>
                {startField}
                <Field label="Speed">
                  <select
                    className="field"
                    value={settings.speed}
                    onChange={(e) => set('speed', Number(e.target.value))}
                  >
                    {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n}×
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            )}
            <Field label="Frame rate (fps)">
              <select
                className="field"
                value={settings.fps}
                onChange={(e) => set('fps', e.target.value)}
              >
                {[
                  ...(media?.kind === 'gif' ? [['original', 'Original']] : []),
                  [10, 'compact'],
                  ...(media ? [[15, 'light']] : []),
                  [20, 'balanced'],
                  [25, 'smooth'],
                  ...(media ? [[30, 'fluid']] : []),
                  [50, 'extra smooth'],
                ].map(([n, name]) => (
                  <option value={n} key={n}>
                    {n === 'original' ? name : `${n} · ${name}`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Duration (sec)">
              <input
                className="field"
                type="number"
                min="0.02"
                max="120"
                step="any"
                required
                readOnly={settings.autoDuration}
                value={settings.duration}
                onChange={(e) => set('duration', e.target.value)}
              />
            </Field>
          </div>
          <Check
            checked={settings.autoDuration}
            onChange={(e) =>
              setSettings((s) => ({
                ...s,
                autoDuration: e.target.checked,
                ...(e.target.checked
                  ? { duration: detectedDuration(source!, Number(s.start)) }
                  : {}),
              }))
            }
          >
            {media ? 'Use remaining clip (up to 120s)' : 'Use detected duration'}
          </Check>
          {media && (
            <>
              <Field label="GIF quality">
                <select
                  className="field"
                  value={
                    settings.dither && Number(settings.colors) === 256
                      ? 'high'
                      : !settings.dither && Number(settings.colors) === 256
                        ? 'standard'
                        : !settings.dither && Number(settings.colors) === 64
                          ? 'small'
                          : 'custom'
                  }
                  onChange={(e) => {
                    const quality = e.target.value;
                    setSettings((s) => ({
                      ...s,
                      colors: quality === 'small' ? 64 : 256,
                      dither: quality === 'high',
                    }));
                  }}
                >
                  <option value="standard">Standard · 256 colors</option>
                  <option value="high">Smooth gradients · 256 + dither</option>
                  <option value="small">Compact · 64 colors</option>
                  <option value="custom" disabled>
                    Custom · advanced options
                  </option>
                </select>
              </Field>
              <div className="my-1 border-t border-white/10 pt-4">
                <Check
                  checked={settings.removal === 'outer'}
                  onChange={(e) => set('removal', e.target.checked ? 'outer' : 'none')}
                >
                  Remove outer background
                </Check>
                {settings.removal === 'outer' ? (
                  <div className="mb-4 rounded-lg border border-white/10 bg-black/10 px-3 pt-3">
                    <p className="mb-3 text-xs leading-relaxed text-slate-300">
                      Removes matching areas connected to the frame edges. Enable fill to
                      recolor enclosed matches and holes.
                    </p>
                    <Check
                      checked={settings.autoEdgeColor}
                      onChange={(e) => set('autoEdgeColor', e.target.checked)}
                    >
                      Detect edge color per frame
                    </Check>
                    <Check
                      checked={settings.innerColor !== null}
                      onChange={(e) =>
                        set('innerColor', e.target.checked ? '#ffffff' : null)
                      }
                    >
                      Fill enclosed areas
                    </Check>
                    {settings.innerColor && (
                      <label className="mb-3 flex items-center gap-3 text-sm text-slate-300">
                        <input
                          type="color"
                          className="h-10 w-12 rounded"
                          value={settings.innerColor}
                          onChange={(e) => set('innerColor', e.target.value)}
                        />
                        Inside color
                        <span className="text-xs">
                          {settings.innerColor.toUpperCase()}
                        </span>
                      </label>
                    )}
                  </div>
                ) : (
                  <Check
                    checked={settings.removal === 'all'}
                    onChange={(e) => set('removal', e.target.checked ? 'all' : 'none')}
                  >
                    Remove a background color
                  </Check>
                )}
                {canPickColor(settings) && (
                  <div className="mb-3 flex items-center gap-3 text-sm text-slate-300">
                    <input
                      type="color"
                      aria-label="Color to remove"
                      className="h-10 w-12 rounded"
                      value={settings.keyColor}
                      onChange={(e) => set('keyColor', e.target.value)}
                    />
                    <span>{settings.keyColor.toUpperCase()}</span>
                    <span className="text-xs text-slate-400">or click the preview</span>
                  </div>
                )}
                {settings.removal !== 'none' && (
                  <Field label={`Tolerance · ${settings.tolerance}`}>
                    <input
                      type="range"
                      className="mt-2 mb-4 w-full accent-accent"
                      min="0"
                      max="200"
                      value={settings.tolerance}
                      onChange={(e) => set('tolerance', Number(e.target.value))}
                    />
                  </Field>
                )}
              </div>
            </>
          )}
          <Field label="Background">
            <div className="flex gap-2">
              <select
                className="field"
                value={settings.background}
                onChange={(e) => set('background', e.target.value)}
              >
                <option value="transparent">Transparent</option>
                <option value="#ffffff">White</option>
                <option value="#000000">Black</option>
                <option value="#0f172a">Dark blue</option>
                <option value="custom">Custom color</option>
              </select>
              {settings.background === 'custom' && (
                <input
                  aria-label="Custom background color"
                  type="color"
                  className="mt-2 h-11 w-12 shrink-0 rounded border border-white/20"
                  value={settings.customColor}
                  onChange={(e) => set('customColor', e.target.value)}
                />
              )}
            </div>
          </Field>
          <p className="mb-5 text-xs leading-relaxed text-slate-400">
            {media ? (
              settings.removal === 'outer' ? (
                'Choose Transparent to clear the outside, or a color to replace it. Lower tolerance if the removal spreads into the subject.'
              ) : settings.removal === 'all' ? (
                'Matching pixels across the entire clip become transparent or take the chosen background color.'
              ) : (
                'Transparent keeps existing transparency. For an opaque background, enable color removal above.'
              )
            ) : (
              <>
                Preview updates immediately. Transparent clears the SVG canvas background;
                white, black, or a custom color replaces it. Artwork colors stay intact.
              </>
            )}
          </p>
          <details className="border-y border-white/10">
            <summary className="py-4 text-sm">Advanced options</summary>
            <div className="pt-2">
              <div className={media ? '' : 'grid grid-cols-2 gap-3'}>
                {!media && startField}
                <Field label="Palette">
                  <select
                    className="field"
                    value={settings.colors}
                    onChange={(e) => set('colors', e.target.value)}
                  >
                    {[256, 128, 64, 32].map((n) => (
                      <option key={n} value={n}>
                        {n} colors
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label="Playback">
                <select
                  className="field"
                  value={settings.loop}
                  onChange={(e) => set('loop', e.target.value)}
                >
                  {[
                    ...(media?.kind === 'gif' && ![-1, 0, 1, 2, 4].includes(media.loop)
                      ? [[media.loop, `Play ${media.loop + 1} times`]]
                      : []),
                    [0, 'Loop forever'],
                    [-1, 'Play once'],
                    [1, 'Play twice'],
                    [2, 'Play three times'],
                    [4, 'Play five times'],
                  ].map(([n, name]) => (
                    <option key={n} value={n}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
              <Check
                checked={settings.dither}
                onChange={(e) => set('dither', e.target.checked)}
              >
                Dither colors for smoother gradients
              </Check>
            </div>
          </details>
        </fieldset>
        <p
          className={`py-4 text-xs leading-relaxed ${source && (tooLarge || invalid) ? 'text-red-300' : 'text-slate-400'}`}
        >
          {estimate}
        </p>
        <button
          type="submit"
          className="primary w-full"
          disabled={!source || (!media && !token) || locked || invalid || tooLarge}
        >
          {busy ? 'Converting…' : loading ? 'Reading file…' : 'Convert to GIF'}
        </button>
      </form>
      {busy && (
        <section className="px-5 pt-5" aria-label="Export progress">
          <div className="flex justify-between gap-2 text-xs text-slate-300">
            <span role="status">{progress.message}</span>
            <span>{percent}%</span>
          </div>
          <progress
            className="my-3 h-2 w-full overflow-hidden rounded-full bg-slate-700"
            max="100"
            value={percent}
          >
            {percent}%
          </progress>
          <button
            type="button"
            className="text-button"
            disabled={(!media && mode !== 'stream' && !jobId) || cancelling}
            onClick={cancel}
          >
            {cancelling ? 'Cancelling…' : 'Cancel export'}
          </button>
        </section>
      )}
      {result && (
        <a
          href={result.url}
          download={
            source!.name.replace(/\.[^.]+$/, '') +
            (media?.kind === 'gif' ? '-edited.gif' : '.gif')
          }
          className="mx-5 mt-4 block rounded-xl border border-accent px-4 py-3 text-center text-sm font-semibold text-accent transition hover:bg-accent/10"
        >
          Download GIF ↓
        </a>
      )}
      <p
        role="status"
        className={`m-5 text-xs leading-relaxed ${notice.error ? 'rounded-lg border border-red-400/30 bg-red-500/10 p-3 text-red-200' : 'text-slate-400'}`}
      >
        {notice.text}
      </p>
    </aside>
  );
}
