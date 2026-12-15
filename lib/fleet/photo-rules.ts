/** Photographs on a vehicle: JPEG, PNG, or WebP, at most 4 MB, at most 8, 16:9 landscape and at least 1344 × 756. */

export const MAX_VEHICLE_PHOTOS = 8;
export const MAX_VEHICLE_PHOTO_BYTES = 4 * 1024 * 1024;
export const VEHICLE_PHOTO_MIN_WIDTH = 1344;
export const VEHICLE_PHOTO_MIN_HEIGHT = 756;
export const VEHICLE_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const ASPECT = 16 / 9;
const ASPECT_TOLERANCE = 0.01;

export const VEHICLE_PHOTO_RULE =
  "Only 16:9 landscape images (1344 × 756 px) in JPEG, PNG, or WebP under 4 MB are allowed.";

export function vehiclePhotoAspectOk(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  if (width < VEHICLE_PHOTO_MIN_WIDTH || height < VEHICLE_PHOTO_MIN_HEIGHT) return false;
  if (width <= height) return false;
  return Math.abs(width / height - ASPECT) < ASPECT_TOLERANCE;
}
