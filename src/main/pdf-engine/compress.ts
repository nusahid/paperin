import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  JpegEmbedder,
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
} from "pdf-lib";
import { inflateSync } from "node:zlib";
import fs from "node:fs/promises";
import { hasSignature } from "./has-signature";

export type CompressionJob = {
  input: string;
  output: string;
  targetBytes: number | null;
};
const name = PDFName.of;
type ImageSource = {
  ref: PDFRef;
  stream: PDFRawStream;
  width: number;
  height: number;
  jpeg: boolean;
  gray: boolean;
};

function findImages(pdf: PDFDocument) {
  const objects = pdf.context.enumerateIndirectObjects();
  const masks = new Set<unknown>();
  for (const [, object] of objects) {
    if (!(object instanceof PDFRawStream)) continue;
    masks.add(object.dict.lookup(name("SMask")));
    masks.add(object.dict.lookup(name("Mask")));
  }
  const images: ImageSource[] = [];
  for (const [ref, stream] of objects) {
    if (
      !(stream instanceof PDFRawStream) ||
      masks.has(stream) ||
      stream.contents.length < 4096
    )
      continue;
    const dict = stream.dict;
    if (
      dict.lookup(name("Subtype")) !== name("Image") ||
      [
        "SMask",
        "Mask",
        "ImageMask",
        "Decode",
        "DecodeParms",
        "Alternates",
        "F",
      ].some((key) => dict.has(name(key)))
    )
      continue;
    const value = (key: string) => {
      const number = dict.lookup(name(key));
      return number instanceof PDFNumber ? number.asNumber() : NaN;
    };
    const width = value("Width"),
      height = value("Height");
    if (
      value("BitsPerComponent") !== 8 ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      Math.min(width, height) < 1 ||
      Math.max(width, height) > 32767 ||
      width * height > 40_000_000
    )
      continue;
    const color = dict.lookup(name("ColorSpace"));
    const gray = color === name("DeviceGray");
    const filters = dict.lookup(name("Filter"));
    const filter =
      filters instanceof PDFArray && filters.size() === 1
        ? filters.lookup(0)
        : filters;
    const jpeg = filter === name("DCTDecode");
    if (
      (!gray && color !== name("DeviceRGB")) ||
      (!jpeg && filter !== name("FlateDecode"))
    )
      continue;
    images.push({ ref, stream, width, height, jpeg, gray });
  }
  return images;
}

async function decode(image: ImageSource) {
  const { stream, width, height, gray } = image;
  if (image.jpeg) {
    // Check the embedded dimensions as well as the PDF dictionary before decoding.
    const header = await JpegEmbedder.for(new Uint8Array(stream.contents));
    if (
      header.width !== width ||
      header.height !== height ||
      header.bitsPerComponent !== 8 ||
      header.colorSpace !== (gray ? "DeviceGray" : "DeviceRGB")
    )
      return;
    const decoded = await loadImage(stream.contents);
    if (decoded.width === width && decoded.height === height) return decoded;
    return;
  }
  const maxOutputLength = width * height * (gray ? 1 : 3);
  const raw = inflateSync(stream.contents, { maxOutputLength });
  if (raw.length !== maxOutputLength) return;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const pixels = ctx.createImageData(width, height);
  for (let i = 0, j = 0; i < raw.length; j += 4) {
    const red = raw[i++];
    pixels.data[j] = red;
    pixels.data[j + 1] = gray ? red : raw[i++];
    pixels.data[j + 2] = gray ? red : raw[i++];
    pixels.data[j + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

async function resize(image: ImageSource, level: number) {
  const src = await decode(image);
  if (!src) return;
  // Keep a readable floor for scans, and never upscale a smaller original.
  const longest = Math.max(image.width, image.height);
  const scale = Math.min(1, (900 / longest) ** (1 - level));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, width, height);
  const bytes = canvas.encodeSync("jpeg", Math.round(28 + level * 62));
  // Drop the large native pixel buffers before starting the next image.
  canvas.width = 1;
  if ("getContext" in src) src.width = 1;
  if (bytes.length >= image.stream.contents.length) return;
  const dict = image.stream.dict.clone();
  dict.set(name("Filter"), name("DCTDecode"));
  dict.set(name("ColorSpace"), name("DeviceRGB"));
  dict.set(name("Width"), PDFNumber.of(width));
  dict.set(name("Height"), PDFNumber.of(height));
  dict.delete(name("DL"));
  return PDFRawStream.of(dict, bytes);
}

export async function compressImages(
  { input, output, targetBytes }: CompressionJob,
  progress: (message: string) => void,
) {
  const baseline = await fs.readFile(input);
  const pdf = await PDFDocument.load(baseline, {
    updateMetadata: false,
    throwOnInvalidObject: true,
  });
  if (hasSignature(pdf))
    throw new Error(
      "This PDF contains a digital signature or signature field and cannot be compressed safely.",
    );
  if (targetBytes === null || baseline.length <= targetBytes) return 0;
  const images = findImages(pdf);
  if (!images.length) return 0;

  // Search using the actual serialized size, including all fonts, text and attachments.
  // Each pass starts from the original streams to avoid compounding JPEG artifacts.
  let bestSize = baseline.length,
    bestCount = 0;
  let low = 0,
    high = 1;
  let level = 0.5;
  for (let attempt = 1; attempt <= 6; attempt++) {
    let count = 0;
    for (const [i, image] of images.entries()) {
      if (i % Math.ceil(images.length / 50) === 0)
        progress(
          `Optimizing images · Pass ${attempt} of 6 · Image ${i + 1} of ${images.length}`,
        );
      const replacement = await resize(image, level).catch(() => undefined);
      pdf.context.assign(image.ref, replacement ?? image.stream);
      if (replacement) count++;
    }
    const candidate = count
      ? await pdf.save({ updateFieldAppearances: false, addDefaultPage: false })
      : baseline;
    const fits = candidate.length <= targetBytes;
    if (count && (fits || candidate.length < bestSize)) {
      await fs.writeFile(output, candidate);
      bestSize = candidate.length;
      bestCount = count;
    }
    if (fits) {
      if (level === 1 || bestSize >= targetBytes * 0.98) break;
      low = level;
    } else {
      if (level === 0) break;
      high = level;
    }
    // Test the boundary early, then refine the highest quality that fits.
    level = attempt === 1 ? (fits ? 1 : 0) : (low + high) / 2;
  }
  return bestCount;
}
