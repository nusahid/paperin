import { Worker } from "node:worker_threads";
import path from "node:path";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { runQpdf, type RegisteredFile } from "../pdf-engine";

export function documentJob<T>(
  workerName: "rearrange-worker.js" | "compression-worker.js",
  workerData: object,
  signal?: AbortSignal,
  progress?: (message: string) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(path.join(__dirname, workerName), {
      workerData,
    });
    const abort = () => {
      void worker
        .terminate()
        .then(() => reject(new Error("Saving cancelled.")));
    };
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => {
      void worker
        .terminate()
        .then(() => reject(new Error("PDF processing timed out.")));
    }, 120000);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    worker.on("message", (result) => {
      if (result.progress) {
        if (!signal?.aborted) progress?.(result.progress);
        timer.refresh();
        return;
      }
      cleanup();
      result.ok ? resolve(result.value) : reject(new Error(result.error));
    });
    worker.once("error", () => {
      cleanup();
      reject(new Error("This PDF couldn't be validated safely."));
    });
    worker.once("exit", (code) => {
      cleanup();
      reject(
        new Error(
          code
            ? "PDF processing stopped."
            : "PDF processing returned no result.",
        ),
      );
    });
  });
}
export async function snapshotDocument(
  binary: string,
  file: RegisteredFile,
  directory: string,
  signal?: AbortSignal,
) {
  const bytes = await fs.readFile(file.path, { signal });
  if (
    file.hash &&
    createHash("sha256").update(bytes).digest("hex") !== file.hash
  )
    throw new Error("This PDF has changed on disk. Reopen it before saving.");
  const snapshot = path.join(directory, "source.pdf");
  await fs.writeFile(snapshot, bytes, { flag: "wx", signal });
  const password =
    file.password !== undefined ? [`--password=${file.password}`] : [];
  const info = JSON.parse(
    await runQpdf(
      binary,
      [...password, "--json", "--json-key=encrypt", snapshot],
      signal,
    ),
  );
  return {
    snapshot,
    password,
    encrypted: info.encrypt.encrypted,
    capabilities: info.encrypt.capabilities,
  };
}
