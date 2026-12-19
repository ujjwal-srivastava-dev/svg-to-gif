# SVG Studio

A TypeScript, Next.js, and Tailwind app for editing GIFs and converting videos or static and SMIL-animated SVGs into GIFs.

## Development

Requires Node.js 22 or newer.

```sh
npm ci
npm run dev
```

Open http://localhost:3000. Choose a file or try the sample SVG, adjust the export settings, and download the GIF.

## GIF editing and video conversion

Drop a GIF or video onto the canvas. Both formats are processed locally in the browser, including on Vercel. The app reads video frames using the browser's built-in decoder. MP4, WebM, MOV and other formats depend on the codecs installed in your browser. Audio is omitted.

- **Resize** with the same presets, aspect lock and custom dimensions used for SVGs. GIFs keep their original dimensions by default when they fit the workload limits. Larger GIFs and videos default to a 480 px bounding box.
- **Trim** by changing Start at. Uncheck Use remaining clip to enter a source duration. Speed changes the length of the exported GIF. The frame estimate shows the output duration.
- **Timing** defaults to the GIF's original frame delays and loop count. Delays below 20 ms are treated as 100 ms. You can resample at a fixed frame rate, adjust playback speed from 0.25× to 4× and change the number of repeats. Video defaults to 25 fps or 15 fps for sources longer than 72 seconds.
- **Remove outer background** detects the most common edge color in each frame and clears matching pixels connected to any edge. For example, a white letter inside a purple icon stays white when the surrounding white canvas is removed. Choose **Fill enclosed areas** to recolor enclosed matches and transparent holes. Disable automatic detection to pick a fixed color. Lower tolerance if the subject blends into the background. An opening in an outline can let the removal reach inside.
- **Transparency** preserves existing transparent pixels. For a solid background, turn on Remove a background color, pause the preview, click the color in the image and adjust tolerance. This affects matching colors everywhere in every frame, including the subject. Select a solid or custom background to fill transparent pixels.
- **Quality** presets change palette size and dithering. Use Advanced options to tune them individually. Each frame gets a palette with one entry reserved for transparency. Re-encoding can change colors or increase file size. Check the Exported GIF tab for actual timing and colors.

The browser accepts GIFs up to 64 MiB, with up to 10,000 source frames, 800 million total patch pixels and a canvas up to 16,777,216 pixels with neither side above 8192 px. Both clip and output duration are limited to 120 seconds. The usual output dimensions, frame count and pixel limits apply. Browser exports stop at 256 MiB of encoded data. Shorter clips and smaller dimensions reduce memory use on mobile devices.

SVG inspection and export still use the server. The deployment instructions, API request limits and CLI below apply to SVG files.

## Vercel deployment

Import the repository as a Next.js project. Use Node.js 22 or newer, the build command `npm run build`, and the default Next.js output directory. Enable Fluid Compute. Set `APP_ORIGIN` to your public URL (for example `https://svg-to-gif.vercel.app`), without a trailing path. You do not need to set `PORT`. Redeploy after changing environment variables. When `APP_ORIGIN` is absent, the app uses Vercel's deployment URL; the deployment URL also works for previews.

The build compiles the worker and explicitly includes every `dist` module and its runtime dependencies in the API function trace. This prevents missing `dist/converter.js` and native Sharp imports in the deployed function.

On Vercel, conversion runs inside an awaited streaming request. Progress and GIF chunks return to the same browser request, and the browser creates the preview/download locally. No job polling, sticky sessions, shared disk, or storage credentials are required. Closing the request cancels its worker; temporary files are removed when the request finishes. The GIF stays available in the current page until replaced or the page closes.

Vercel mode limits the complete JSON upload to 4 MiB, including JSON escaping, and conversion to 270 seconds within a 300-second function duration. Larger or slower exports need a smaller size, shorter duration, lower frame rate, or the Node/Docker deployment below. These limits accommodate the default [Vercel function limits](https://vercel.com/docs/functions/limitations). One conversion runs per instance at a time; this public converter does not implement an account system or a distributed rate limit.

## Export sizes and preview

Choose quick export, 480p, 720p HD, 1080p Full HD, 1440p QHD, 2160p 4K, original size, or custom dimensions. With aspect ratio locked, artwork fits inside the preset: 16:9 artwork exports at 1920 × 1080 for Full HD; square artwork exports at 1080 × 1080. Unlock aspect ratio to use the full preset canvas. The actual dimensions are always displayed before export.

The SVG preview updates immediately to the selected dimensions and background; Restart replays the source animation. Transparent uses a light checkerboard. White, black, dark blue, and custom colors appear directly on the preview canvas. Changing the background clears the previous GIF and returns to the live SVG preview; convert again to download the updated GIF. This preview uses browser SVG playback. Select Exported GIF after conversion to check the actual GIF timing, palette, dithering, and transparency.

Preview and export both clear the SVG root's CSS background and hide plain, leading canvas-sized rectangles or rectangular paths, so an embedded black or white background does not cover the selected background. Foreground colors, including black artwork, are preserved. Transformed shapes, animated shapes, outlines, definitions, and embedded raster images are not treated as plain canvas backgrounds. Backgrounds drawn as complex artwork require editing the source SVG.

## Docker deployment

```sh
cp .env.example .env
docker compose up --build -d
```

For a public deployment, set `APP_ORIGIN` in `.env` to the exact public URL, such as `https://converter.example.com`. Put an HTTPS reverse proxy in front of port 3000. `PORT` changes the published host port.

The container runs as a non-root user and includes a health check at `/api/health`. Run one replica: jobs and sessions are held in process memory, and output files use temporary local storage. Restarting the server clears sessions and results. This job/polling mode is separate from Vercel's request-scoped streaming mode.

## Node deployment

```sh
npm ci
npm run build
APP_ORIGIN=https://converter.example.com npm start
```

The server listens on `0.0.0.0:3000`, or the port in `PORT`. Production requires `APP_ORIGIN`. The build compiles the conversion worker to `dist/`; deploy that folder together with `.next`, `public`, `package.json`, `package-lock.json`, and `next.config.ts`. Install production dependencies with `npm ci --omit=dev`.

## Quality checks

```sh
npm run check
npm run build
npm run test:build
```

`check` runs strict TypeScript checking, formatting validation, and regression tests. The production smoke test exercises the compiled Next.js API, HTTPS session validation, the compiled worker, GIF downloads, and transparent pixels. It then copies only files listed in the deployment trace to an isolated folder and verifies a streamed, animated 1080p export with native Sharp dependencies.

```sh
npm run format
```

## CLI

```sh
npm run convert -- public/sample.svg -o animation.gif --width 480 --fps 20
npm run convert -- --help
```

CLI commands require development dependencies. Existing outputs are preserved unless `--force` is supplied.

## Conversion behavior

- Supports static shapes, gradients, masks, clipping, embedded PNG/JPEG/WebP images, and SMIL `animate`, `animateTransform`, and `set`.
- Supports linear, discrete, and spline interpolation, repeated animation, and freeze behavior.
- Rejects scripts, external assets, CSS animation, event-based timing, motion paths, and unsupported animation combinations.
- SVG exports use a shared color palette. All exports clear previous frames to prevent trails.
- Preserves opaque black artwork separately from transparent pixels.
- GIF supports binary transparency. Pixels with alpha below 128 become transparent; remaining pixels become opaque. Plain SVG canvas backgrounds are replaced by the selected export background.

SVG uploads are limited to 10 MB on Node/Docker and a 4 MiB JSON request on Vercel. Export limits are 4096px per dimension, 50 fps, 120 seconds, 1800 frames, and 800 million total pixels. These workload limits also apply to HD and 4K presets. In Node/Docker mode, a conversion may run for up to 10 minutes; one export runs at a time, and the last 10 results are retained for up to 30 minutes. Browser sessions expire after inactivity. Each session can access only its own exports. Vercel mode uses the streaming lifecycle described above.

## Source layout

| Path          | Responsibility                                                 |
| ------------- | -------------------------------------------------------------- |
| `pages/`      | Next.js pages and API entry point                              |
| `components/` | Preview, settings, and reusable form controls                  |
| `hooks/`      | Upload, conversion, polling, and UI state                      |
| `lib/server/` | Deployment configuration, sessions, and job lifecycle          |
| `lib/`        | SVG rendering, media decoding, frame sampling and GIF encoding |
| `scripts/`    | CLI and verification tools                                     |
| `styles/`     | Tailwind theme and shared styles                               |
| `public/`     | Sample SVG                                                     |
