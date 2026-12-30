import type { VibeBossAppIconCrop } from "@t3tools/contracts/vibebossAppIcon";

/** The size the desktop app expects. */
export const APP_ICON_SIZE = 1024;
// The macOS icon grid: an 824 px rounded square inside 1024 px, so the Dock shows it at the size of its neighbours.
const MAC_MARGIN = 100 / 1024;
/** Corner radius as a fraction of the visible square, the same on both platforms. */
export const APP_ICON_RADIUS = 185 / 824;

export type AppIconPlatform = "darwin" | "win32";

export function appIconPlatform(): AppIconPlatform | null {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (!bridge?.setVibeBossAppIcon) return null;
  const platform = bridge.getClientPlatform();
  return platform === "darwin" || platform === "win32" ? platform : null;
}

export function canChangeAppIcon(): boolean {
  return appIconPlatform() !== null;
}

export interface AppIconSource {
  /** The uploaded file, unchanged. */
  readonly url: string;
  readonly image: HTMLImageElement;
  /** One frame to crop on: an animated upload would otherwise keep moving under the square. */
  readonly still: string;
  /** Height divided by width. */
  readonly aspect: number;
  /** All four corners are transparent, so the image already has its own outline. */
  readonly transparent: boolean;
}

function canvasContext(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable.");
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

const CORNER_SAMPLE = 40;
const STILL_MAX_EDGE = 640;

/** Rejects when the browser cannot draw the image. */
export async function loadAppIconSource(url: string): Promise<AppIconSource> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) throw new Error("The image has no size.");

  const sample = canvasContext(CORNER_SAMPLE, CORNER_SAMPLE).context;
  sample.drawImage(image, 0, 0, CORNER_SAMPLE, CORNER_SAMPLE);
  const last = CORNER_SAMPLE - 1;
  const transparent = [
    [0, 0],
    [last, 0],
    [0, last],
    [last, last],
  ].every(([x = 0, y = 0]) => (sample.getImageData(x, y, 1, 1).data[3] ?? 0) < 16);

  const scale = Math.min(1, STILL_MAX_EDGE / Math.max(width, height));
  const still = canvasContext(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  );
  still.context.drawImage(image, 0, 0, still.canvas.width, still.canvas.height);

  return { url, image, still: still.canvas.toDataURL(), aspect: height / width, transparent };
}

/** The finished icon as a PNG data URL, `size` pixels square. */
export function renderAppIcon(
  source: AppIconSource,
  crop: VibeBossAppIconCrop,
  platform: AppIconPlatform,
  size: number,
): string {
  const { canvas, context } = canvasContext(size, size);
  const margin = !source.transparent && platform === "darwin" ? size * MAC_MARGIN : 0;
  const body = size - 2 * margin;
  if (!source.transparent) {
    context.beginPath();
    context.roundRect(margin, margin, body, body, body * APP_ICON_RADIUS);
    context.clip();
    context.fillStyle = "#fff";
    context.fillRect(margin, margin, body, body);
  }
  const { naturalWidth: width, naturalHeight: height } = source.image;
  const side = crop.size * width;
  context.drawImage(
    source.image,
    crop.centerX * width - side / 2,
    crop.centerY * height - side / 2,
    side,
    side,
    margin,
    margin,
    body,
    body,
  );
  return canvas.toDataURL("image/png");
}
