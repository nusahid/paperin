import { z } from "zod";
import type { SavedFile } from "./types";

export const maxTarget = 512 * 1024 * 1024;
export const compressionSchema = z
  .object({
    documentId: z.string().uuid(),
    // null requests a lossless rewrite only. Upload limits use decimal KB/MB.
    targetBytes: z.number().int().min(1000).max(maxTarget).nullable(),
  })
  .strict();
export type CompressionPlan = z.infer<typeof compressionSchema>;
export type CompressionResult = SavedFile & {
  size: number;
  images: number;
};

export function formatSize(bytes: number) {
  if (bytes < 1000) return `${bytes} B`;
  const mb = bytes >= 1_000_000;
  return `${(bytes / (mb ? 1_000_000 : 1000)).toLocaleString("en-US", { maximumFractionDigits: mb ? 2 : 1 })} ${mb ? "MB" : "KB"}`;
}
