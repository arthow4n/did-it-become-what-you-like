import { createImagePreparationPort } from "../../adapters/gemini/image.ts";
import {
  adapterError,
  type ImageInput,
  type ImagePreparationOptions,
  type ImagePreparationPort,
  type PreparedImage,
  throwIfAborted,
} from "../../adapters/ports/index.ts";

import {
  canvasExportBlob,
  fileMediaType,
  preEncodeImageOnCurrentThread,
} from "./image-encoding.ts";

export { createImagePreparationPort, fileMediaType };

let workerTail = Promise.resolve();

function encodeInWorker(
  file: File,
  degrees: number,
  signal?: AbortSignal,
): Promise<ImageInput> {
  const previous = workerTail;
  const result = new Promise<ImageInput>((resolve, reject) => {
    let worker: Worker | undefined;

    const cleanup = () => {
      signal?.removeEventListener("abort", abort);
      worker?.terminate();
    };
    const fail = () => {
      cleanup();
      reject(new Error("Receipt image worker unavailable"));
    };
    const abort = () => {
      cleanup();
      reject(adapterError("aborted", "image.prepare"));
    };

    signal?.addEventListener("abort", abort, { once: true });
    void previous.then(() => {
      if (signal?.aborted) return;
      try {
        worker = new Worker(
          new URL("./image-encoding.worker.ts", import.meta.url),
          {
            type: "module",
          },
        );
        worker.onmessage = ({ data }: MessageEvent<ImageInput | null>) => {
          if (data === null) {
            fail();
            return;
          }
          cleanup();
          resolve(data);
        };
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.postMessage({ file, degrees });
      } catch {
        fail();
      }
    });
  });
  // A canceled queued image must not let the next image start before the
  // active one finishes. This bounds decoder and canvas memory for menus.
  workerTail = previous.then(() => result).then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function preEncodeImage(
  file: File,
  degrees: number,
  signal?: AbortSignal,
): Promise<ImageInput> {
  throwIfAborted(signal);
  if (
    fileMediaType(file) !== "application/pdf" &&
    typeof Worker === "function" && typeof OffscreenCanvas === "function" &&
    typeof createImageBitmap === "function"
  ) {
    try {
      return await encodeInWorker(file, degrees, signal);
    } catch {
      throwIfAborted(signal);
    }
  }
  return await preEncodeImageOnCurrentThread(file, degrees, signal);
}

function toBlobFile(
  blob: Blob,
  name: string,
  type: string,
  lastModified = Date.now(),
): File {
  try {
    const file = new File([blob], name, { type, lastModified });
    if (file instanceof Blob) return file;
  } catch {
    // Fall back to runtime Blob augmentation
  }
  const fileBlob = blob.slice(0, blob.size, type) as unknown as File;
  Object.defineProperties(fileBlob, {
    name: { value: name, configurable: true },
    lastModified: { value: lastModified, configurable: true },
    webkitRelativePath: { value: "", configurable: true },
  });
  return fileBlob;
}

export async function rotateImageFile(
  file: File,
  degrees: number,
): Promise<File> {
  const mediaType = fileMediaType(file);
  const fileName = file.name || "receipt-image";
  const normalizedDegrees = ((degrees % 360) + 360) % 360;
  if (mediaType === "application/pdf" || normalizedDegrees === 0) return file;
  if (typeof createImageBitmap !== "function") {
    return toBlobFile(
      new Blob([await file.arrayBuffer()], {
        type: file.type || "image/jpeg",
      }),
      fileName,
      file.type || "image/jpeg",
    );
  }

  try {
    const bitmap = await createImageBitmap(file);
    try {
      const isSideways = normalizedDegrees === 90 || normalizedDegrees === 270;
      const targetWidth = isSideways ? bitmap.height : bitmap.width;
      const targetHeight = isSideways ? bitmap.width : bitmap.height;
      const canvas = typeof OffscreenCanvas === "function"
        ? new OffscreenCanvas(targetWidth, targetHeight)
        : document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const context = canvas.getContext("2d") as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
      if (!context || !("drawImage" in context)) {
        return toBlobFile(
          new Blob([await file.arrayBuffer()], {
            type: file.type || "image/jpeg",
          }),
          fileName,
          file.type || "image/jpeg",
        );
      }
      if (normalizedDegrees === 90) {
        context.translate(targetWidth, 0);
        context.rotate(Math.PI / 2);
      } else if (normalizedDegrees === 180) {
        context.translate(targetWidth, targetHeight);
        context.rotate(Math.PI);
      } else if (normalizedDegrees === 270) {
        context.translate(0, targetHeight);
        context.rotate(-Math.PI / 2);
      }
      context.drawImage(bitmap, 0, 0);

      const mimeType = file.type === "image/png"
        ? "image/png"
        : file.type === "image/webp"
        ? "image/webp"
        : "image/jpeg";
      const quality = mimeType === "image/png" ? undefined : 0.95;

      const blob = await canvasExportBlob(canvas, mimeType, quality);
      return toBlobFile(blob, fileName, mimeType);
    } finally {
      bitmap.close();
    }
  } catch {
    return toBlobFile(
      new Blob([await file.arrayBuffer()], {
        type: file.type || "image/jpeg",
      }),
      fileName,
      file.type || "image/jpeg",
    );
  }
}

export type CachedImagePreparationPort = ImagePreparationPort & {
  readonly cache: WeakMap<ImageInput, PreparedImage>;
};

export function createCachedImagePreparationPort(
  base: ImagePreparationPort,
  cache = new WeakMap<ImageInput, PreparedImage>(),
): CachedImagePreparationPort {
  return {
    cache,
    prepare: async (
      input: ImageInput,
      options: ImagePreparationOptions,
    ): Promise<PreparedImage> => {
      const cached = cache.get(input);
      if (cached) {
        throwIfAborted(options.signal);
        return options.enabled
          ? cached
          : { ...cached, preparationApplied: false };
      }
      return await base.prepare(input, options);
    },
  };
}
