import { preEncodeImageOnCurrentThread } from "./image-encoding.ts";

self.addEventListener(
  "message",
  async ({ data }: MessageEvent<{ file: File; degrees: number }>) => {
    if (
      typeof OffscreenCanvas !== "function" ||
      typeof createImageBitmap !== "function"
    ) {
      self.postMessage(null);
      return;
    }
    try {
      const image = await preEncodeImageOnCurrentThread(
        data.file,
        data.degrees,
      );
      self.postMessage(image, {
        transfer: [image.bytes.buffer as ArrayBuffer],
      });
    } catch {
      self.postMessage(null);
    }
  },
);
