import { it, expect, afterEach, beforeEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { compressImages } from "../src/main/pdf-engine/compress";
import { compressionSchema } from "../src/shared/compression";
import { generateCompressed } from "../src/main/pdf-engine/compression-service";
import { runQpdf } from "../src/main/pdf-engine";

let temp: string, input: string, output: string;
const binary = path.resolve("resources/binaries/qpdf/bin/qpdf.exe");
beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "paperin-compression-"));
  input = path.join(temp, "test.pdf");
  output = path.join(temp, "out.pdf");
});
afterEach(async () => {
  if (path.basename(temp).startsWith("paperin-compression-"))
    await fs.rm(temp, { force: true, recursive: true });
});

it("accepts only a document ID and a bounded target, or null for lossless", () => {
  const plan = { documentId: randomUUID(), targetBytes: 700_000 };
  expect(compressionSchema.parse(plan)).toEqual(plan);
  expect(
    compressionSchema.parse({ ...plan, targetBytes: null }).targetBytes,
  ).toBeNull();
  for (const targetBytes of [-1, 0, 999, 1.5, Infinity, 1e10, "700"])
    expect(compressionSchema.safeParse({ ...plan, targetBytes }).success).toBe(
      false,
    );
  expect(
    compressionSchema.safeParse({ ...plan, path: "output.pdf" }).success,
  ).toBe(false);
});

it("optimizes RGB and grayscale Flate streams but preserves masked images and masks", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const image = (gray: boolean, extra = {}) =>
    pdf.context.register(
      pdf.context.flateStream(randomBytes(200 * 200 * (gray ? 1 : 3)), {
        Type: "XObject",
        Subtype: "Image",
        Width: 200,
        Height: 200,
        BitsPerComponent: 8,
        ColorSpace: gray ? "DeviceGray" : "DeviceRGB",
        ...extra,
      }),
    );
  const mask = image(true);
  const masked = image(false, { SMask: mask });
  const rgb = image(false);
  const gray = image(true);
  page.node.set(
    PDFName.of("Resources"),
    pdf.context.obj({ XObject: { masked, rgb, gray } }),
  );
  await fs.writeFile(input, await pdf.save());
  expect(
    await compressImages({ input, output, targetBytes: 250000 }, () => {}),
  ).toBe(2);
  const saved = await PDFDocument.load(await fs.readFile(output));
  expect((await fs.stat(output)).size).toBeLessThanOrEqual(250000);
  for (const ref of [rgb, gray])
    expect(
      (saved.context.lookup(ref) as PDFRawStream).dict.get(
        PDFName.of("Filter"),
      ),
    ).toBe(PDFName.of("DCTDecode"));
  for (const ref of [mask, masked])
    expect(
      Buffer.from((saved.context.lookup(ref) as PDFRawStream).contents).equals(
        (pdf.context.lookup(ref) as PDFRawStream).contents,
      ),
    ).toBe(true);
});

it("blocks nested signature fields even in lossless mode", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.catalog.set(
    PDFName.of("AcroForm"),
    pdf.context.obj({ Fields: [{ FT: "Sig" }] }),
  );
  await fs.writeFile(input, await pdf.save());
  await expect(
    compressImages({ input, output, targetBytes: null }, () => {}),
  ).rejects.toThrow("digital signature");
  await expect(fs.stat(output)).rejects.toMatchObject({ code: "ENOENT" });
});
it("rejects encrypted documents even with the reader password", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  await fs.writeFile(input, await pdf.save());
  await runQpdf(binary, [
    input,
    "--encrypt",
    "reader",
    "owner",
    "256",
    "--",
    output,
  ]);
  await expect(
    generateCompressed(
      binary,
      { path: output, password: "reader" },
      temp,
      null,
      new AbortController().signal,
      () => {},
    ),
  ).rejects.toThrow("protected");
});
