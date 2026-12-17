import { parentPort, workerData } from "node:worker_threads";
import { compressImages } from "./pdf-engine/compress";

void compressImages(workerData, (progress) =>
  parentPort!.postMessage({ progress }),
).then(
  (images) => parentPort!.postMessage({ ok: true, value: images }),
  (error) =>
    parentPort!.postMessage({
      error: error.message?.includes("digital signature")
        ? error.message
        : "This PDF couldn't be compressed safely. It may be damaged or unsupported.",
    }),
);
