import { test, expect, _electron as electron } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

async function scannedReport() {
  const pdf = await PDFDocument.create();
  const canvas = createCanvas(1500, 2100);
  const ctx = canvas.getContext("2d");
  let seed = 23;
  const noise = ctx.createImageData(1500, 2100);
  for (let i = 0; i < noise.data.length; i += 4) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    const c = 255 - ((seed >>> 24) % 32);
    noise.data[i] = noise.data[i + 1] = noise.data[i + 2] = c;
    noise.data[i + 3] = 255;
  }
  for (let i = 1; i <= 5; i++) {
    ctx.putImageData(noise, 0, 0);
    ctx.fillStyle = "#235ce8";
    ctx.fillRect(115, 115, 1250, 6);
    ctx.font = "bold 48px Arial";
    ctx.fillStyle = "#253565";
    ctx.fillText("Financial report   /   Section " + i, 115, 195);
    ctx.font = "30px Arial";
    for (let y = 275; y < 2000; y += 52)
      ctx.fillText(
        "Accounting and finance   |   Example document   |   December 2026   |   Notes and totals",
        120,
        y,
      );
    const jpg = await pdf.embedJpg(
      new Uint8Array(canvas.encodeSync("jpeg", 91)),
    );
    const page = pdf.addPage([600, 840]);
    page.drawImage(jpg, { x: 0, y: 0, width: 600, height: 840 });
    page.drawText("Searchable footer " + i, { x: 48, y: 18, size: 11 });
  }
  return pdf.save();
}

test("compresses a scanned report offline, protects the source and keeps searchable text", async () => {
  test.setTimeout(120000);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "paperin-compress-"));
  const source = path.join(temp, "Financial report.pdf");
  const output = path.join(temp, "Compressed.pdf");
  const original = await scannedReport();
  await fs.writeFile(source, original);
  const app = await electron.launch(
    process.env.PAPERIN_COMPRESS_EXE
      ? { executablePath: process.env.PAPERIN_COMPRESS_EXE }
      : { args: [path.resolve(".")] },
  );
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await app.evaluate(({ dialog, session }, file) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [file],
      })) as any;
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: file,
      })) as any;
      return session.defaultSession.enableNetworkEmulation({ offline: true });
    }, source);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await page.getByRole("button", { name: /Compress PDF Fit/ }).click();
    await button("Open PDF").click();
    const target = page.getByLabel("Maximum file size");
    await expect(target).toHaveValue("700");
    await target.fill("9000");
    await expect(button("Compress & save as")).toBeDisabled();
    await target.fill("700");
    await button("Compress & save as").click();
    await expect(page.getByRole("alert")).toContainText("original");
    await button("Dismiss error").click();
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: file,
      })) as any;
      dialog.showMessageBox = (async () => ({ response: 1 })) as any;
    }, output);
    await button("Compress & save as").click();
    await expect(page.getByText(/Optimizing images/)).toBeVisible({
      timeout: 20000,
    });
    await button("Cancel compression").click();
    await expect(button("Compress & save as")).toBeEnabled();
    await expect(fs.stat(output)).rejects.toMatchObject({ code: "ENOENT" });
    await button("Compress & save as").click();
    await expect(page.locator(".compress-result")).toContainText(
      "Target reached",
      { timeout: 45000 },
    );
    const data = await fs.readFile(output);
    console.log("Scanned report (bytes)", original.length, "=>", data.length);
    expect(original.length).toBeGreaterThan(6_800_000);
    expect(data.length).toBeLessThanOrEqual(700_000);
    const pdf = await PDFDocument.load(data);
    expect(pdf.getPageCount()).toBe(5);
    expect(
      pdf.context
        .enumerateIndirectObjects()
        .filter(
          ([, obj]) =>
            obj instanceof PDFRawStream &&
            obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"),
        ),
    ).toHaveLength(5);
    await page.screenshot({ path: "test-results/screenshots/compress.png" });
    await button("Open file").click();
    await expect(
      page.locator(".reading-page").first().locator(".textLayer"),
    ).toContainText("Searchable footer 1");
    await page.screenshot({
      path: "test-results/screenshots/compressed-reader.png",
    });
    await button("Compress this PDF").click();
    await expect(button("Compress & save as")).toBeDisabled();
    await button("Lossless").click();
    await expect(button("Compress & save as")).toBeEnabled();
    const hash = (bytes: Uint8Array) =>
      createHash("sha256").update(bytes).digest("hex");
    expect(hash(await fs.readFile(source))).toBe(hash(original));
    expect((await fs.readdir(temp)).sort()).toEqual([
      "Compressed.pdf",
      "Financial report.pdf",
    ]);
    // A text-only document can shrink without reaching a tiny limit.
    const text = await PDFDocument.create();
    for (let i = 0; i < 30; i++)
      text.addPage().drawText("Page " + (i + 1), { x: 30, y: 320 });
    const plain = path.join(temp, "Plain.pdf");
    await fs.writeFile(plain, await text.save({ useObjectStreams: false }));
    const dest = path.join(temp, "Lossless.pdf");
    await app.evaluate(
      ({ dialog }, [file, save]) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [file],
        })) as any;
        dialog.showSaveDialog = (async () => ({
          canceled: false,
          filePath: save,
        })) as any;
        dialog.showMessageBox = (async (
          _window: unknown,
          options: { title: string },
        ) => {
          if (options.title !== "Target size not reached")
            throw new Error("Unexpected dialog");
          return { response: 1 };
        }) as any;
      },
      [plain, dest],
    );
    await button("Open another PDF").click();
    await expect(page.getByText("Plain.pdf", { exact: true })).toBeVisible();
    await target.fill("1");
    await button("Compress & save as").click();
    await expect(button("Compress & save as")).toBeEnabled();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(fs.stat(dest)).rejects.toMatchObject({ code: "ENOENT" });
    await button("Lossless").click();
    await button("Compress & save as").click();
    await expect(page.locator(".compress-result")).toContainText(
      "Lossless copy saved",
    );
    expect((await fs.stat(dest)).size).toBeLessThan(
      (await fs.stat(plain)).size,
    );
    expect(
      (await PDFDocument.load(await fs.readFile(dest))).getPageCount(),
    ).toBe(30);
    expect(errors).toEqual([]);
  } finally {
    await app.evaluate(({ app }) => app.exit());
    if (path.basename(temp).startsWith("paperin-compress-"))
      await fs.rm(temp, { recursive: true, force: true });
  }
});
