/** RPC metadata never includes the payload. Only the composer uses LocalPhoto. */
type Candidate = { id: string; mime: string; size: number; name: string };
export type Photo = Candidate & { mime: (typeof PHOTO_TYPES)[number] };
export type LocalPhoto = Photo & { url: string };

export const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const PHOTO_LIMIT = 8;
export const PHOTO_BYTES = 20 * 1024 * 1024;

export function validatePhotos(items: readonly Candidate[], pl = false): asserts items is readonly Photo[] {
  if (items.length > PHOTO_LIMIT) {
    throw new Error(pl ? "Możesz dodać do 8 obrazów." : "Attach up to 8 images.");
  }
  if (items.some((item) => !PHOTO_TYPES.some((type) => type === item.mime))) {
    throw new Error(pl ? "Wybierz plik PNG, JPEG lub WebP." : "Choose a PNG, JPEG or WebP image.");
  }
  if (items.some((item) => !Number.isSafeInteger(item.size) || item.size <= 0)) {
    throw new Error(pl ? "Obraz jest pusty lub uszkodzony." : "The image is empty or damaged.");
  }
  if (items.reduce((sum, item) => sum + item.size, 0) > PHOTO_BYTES) {
    throw new Error(pl ? "Łączny rozmiar obrazów przekracza 20 MB." : "Images exceed the 20 MB total limit.");
  }
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw new Error(pl ? "Ten załącznik jest już dodany." : "This attachment was already added.");
  }
}

/** Check the signature on both sides. The browser also decodes the complete image. */
export function verifyImage(bytes: Uint8Array, mime: string): boolean {
  const matches = (at: number, ...expected: number[]) =>
    expected.every((value, i) => bytes[at + i] === value);
  switch (mime) {
    case "image/png":
      return matches(0, 137, 80, 78, 71, 13, 10, 26, 10);
    case "image/jpeg":
      return matches(0, 255, 216, 255);
    case "image/webp":
      return matches(0, 82, 73, 70, 70) && matches(8, 87, 69, 66, 80);
    default:
      return false;
  }
}
