import type { CSSProperties } from "react";
import type { PhotoBox } from "@shared/schema";

/** A smaller copy for browsing. Crops and close looks use the original, which stays sharp when enlarged. */
export const smallPhoto = (objectPath: string) => (objectPath.startsWith("/objects/") ? `${objectPath}?size=small` : objectPath);

/** Space kept around an object, as a share of its longer side */
const MARGIN = 0.08;
const MIN_SIDE = 0.03;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * Position a photo inside a square frame so that only the box, with a small
 * margin, shows. The photo file itself is never changed.
 */
export function cropStyle(box: PhotoBox, photoWidth: number, photoHeight: number): CSSProperties {
  const width = box.width * photoWidth;
  const height = box.height * photoHeight;
  const side = Math.max(width, height) * (1 + 2 * MARGIN);
  // Stay inside the photo; when the square is larger than the photo, center it
  const start = (center: number, length: number) =>
    side >= length ? (length - side) / 2 : clamp(center - side / 2, 0, length - side);
  const x = start(box.left * photoWidth + width / 2, photoWidth);
  const y = start(box.top * photoHeight + height / 2, photoHeight);
  const percent = (value: number) => `${(value / side) * 100}%`;
  return { width: percent(photoWidth), height: percent(photoHeight), left: percent(-x), top: percent(-y) };
}

/** Move a box so its center is at a point, keeping it inside the photo */
export function centerBox(box: PhotoBox, x: number, y: number): PhotoBox {
  return {
    ...box,
    left: clamp(x - box.width / 2, 0, 1 - box.width),
    top: clamp(y - box.height / 2, 0, 1 - box.height),
  };
}

/** Grow or shrink a box around its center */
export function scaleBox(box: PhotoBox, factor: number): PhotoBox {
  const size = { width: clamp(box.width * factor, MIN_SIDE, 1), height: clamp(box.height * factor, MIN_SIDE, 1) };
  return centerBox({ ...box, ...size }, box.left + box.width / 2, box.top + box.height / 2);
}
