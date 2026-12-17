import { documentJob, snapshotDocument } from "../document-job";
import path from "node:path";
import fs from "node:fs/promises";
import { runQpdf, type RegisteredFile } from "../../pdf-engine";
import { validatePermutation } from "../../../shared/rearrange";
import type { inspectRearrange } from "./inspect";
export type Inspection = Awaited<ReturnType<typeof inspectRearrange>>;

export function inspectJob(
  location: string,
  signal?: AbortSignal,
): Promise<Inspection> {
  return documentJob("rearrange-worker.js", { location }, signal);
}
export async function snapshotSource(
  binary: string,
  file: RegisteredFile,
  directory: string,
  signal?: AbortSignal,
) {
  const { snapshot, password, encrypted, capabilities } =
    await snapshotDocument(binary, file, directory, signal);
  if (encrypted && !capabilities.modifyassembly)
    throw new Error(
      "This PDF doesn't allow rearranging pages. Ask the owner for an unrestricted copy.",
    );
  const plain = path.join(directory, "inspection.pdf");
  await runQpdf(
    binary,
    [...password, "--decrypt", "--stream-data=preserve", snapshot, plain],
    signal,
  );
  return { snapshot, plain, password };
}
export async function generateRearranged(
  binary: string,
  source: { snapshot: string; plain: string; password: string[] },
  order: number[],
  destination: string,
  signal?: AbortSignal,
  inspect = inspectJob,
) {
  const before = await inspect(source.plain, signal);
  if (before.blocked) throw new Error(before.blocked);
  validatePermutation(order, before.pageCount);
  // A primary input retains document-level structures; --empty would discard them.
  // Only validated numeric page IDs go into the argument file. Passwords and
  // paths remain individual process arguments, including any embedded newline.
  const argumentFile = path.join(path.dirname(destination), "rearrange.args");
  await fs.writeFile(argumentFile, order.join(",") + "\n", { flag: "wx" });
  const args = [
    ...source.password,
    "--stream-data=preserve",
    "--remove-unreferenced-resources=no",
    source.snapshot,
    "--pages",
    ".",
    `@${argumentFile}`,
    "--",
    destination,
  ];
  // qpdf argument files avoid Windows' command-line length limit on large PDFs.
  await runQpdf(binary, args, signal);
  await runQpdf(binary, [...source.password, "--check", destination], signal);
  const verification = path.join(path.dirname(destination), "verification.pdf");
  await runQpdf(
    binary,
    [
      ...source.password,
      "--decrypt",
      "--stream-data=preserve",
      destination,
      verification,
    ],
    signal,
  );
  const after = await inspect(verification, signal);
  if (
    !(await fs.stat(destination)).size ||
    after.pageCount !== before.pageCount ||
    order.some(
      (original, position) =>
        before.fingerprints[original - 1] !== after.fingerprints[position],
    )
  )
    throw new Error(
      "The saved page order couldn't be verified. No file has been saved.",
    );
  return before;
}
