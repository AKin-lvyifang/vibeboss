const STORE = "images";
export const WALLPAPER_FILE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_WALLPAPER_BYTES = 10 * 1024 * 1024;

// Keep large blobs out of client settings, theme exports and synchronous localStorage reads.
async function withImages<T>(
  mode: IDBTransactionMode,
  run: (images: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("vibeboss:chat-wallpaper", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function readChatWallpaper(id: string): Promise<Blob | null> {
  const value: unknown = await withImages("readonly", (images) => images.get(id));
  return value instanceof Blob ? value : null;
}

export function removeChatWallpaper(id: string) {
  return withImages("readwrite", (images) => images.delete(id));
}

export async function storeChatWallpaper(file: File): Promise<string> {
  if (!WALLPAPER_FILE_TYPES.includes(file.type) || file.size > MAX_WALLPAPER_BYTES) {
    throw new Error("Unsupported wallpaper");
  }
  // Rasterize once. Animated inputs become stills and no source metadata is retained.
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare wallpaper");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.86),
  );
  if (!blob) throw new Error("Could not encode wallpaper");
  const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
  await withImages("readwrite", (images) => images.add(blob, id));
  return id;
}
