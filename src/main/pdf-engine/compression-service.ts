import fs from "node:fs/promises";
import path from "node:path";
import { runQpdf, type RegisteredFile } from "../pdf-engine";
import { documentJob, snapshotDocument } from "./document-job";
import type { CompressionJob } from "./compress";

export async function generateCompressed(
  binary: string,
  file: RegisteredFile,
  directory: string,
  targetBytes: number | null,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const { snapshot, encrypted } = await snapshotDocument(
    binary,
    file,
    directory,
    signal,
  );
  if (encrypted)
    throw new Error(
      "This PDF is protected. Choose an unencrypted PDF to compress.",
    );
  const original = (await fs.stat(snapshot)).size;
  if (targetBytes !== null && original <= targetBytes)
    throw new Error(
      "This PDF is already within the target size. Choose a smaller target.",
    );
  const input = path.join(directory, "optimized.pdf");
  const output = path.join(directory, "compressed.pdf");
  progress("Compressing PDF structure…");
  await runQpdf(
    binary,
    [
      "--object-streams=generate",
      "--recompress-flate",
      "--compression-level=9",
      "--compress-streams=y",
      snapshot,
      input,
    ],
    signal,
  );
  const job: CompressionJob = { input, output, targetBytes };
  const images = await documentJob<number>(
    "compression-worker.js",
    job,
    signal,
    progress,
  );
  const temporary = images ? output : input;
  const size = (await fs.stat(temporary)).size;
  if (size >= original)
    throw new Error(
      targetBytes === null
        ? "Lossless compression couldn't reduce this PDF. Try Target size to optimize images."
        : "This PDF couldn't be made smaller while keeping its contents. No copy was saved.",
    );
  progress("Verifying the compressed PDF…");
  await runQpdf(binary, ["--check", temporary], signal);
  const pages = async (location: string) =>
    Number(await runQpdf(binary, ["--show-npages", location], signal));
  const count = await pages(snapshot);
  if (
    !size ||
    !Number.isInteger(count) ||
    count < 1 ||
    (await pages(temporary)) !== count
  )
    throw new Error(
      "The compressed PDF couldn't be verified. No copy was saved.",
    );
  return { temporary, size, images };
}
