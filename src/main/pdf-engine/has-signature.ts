import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

// Inspect nested and indirect dictionaries, including compressed objects.
export function hasSignature(pdf: PDFDocument) {
  const pending: unknown[] = pdf.context
    .enumerateIndirectObjects()
    .map(([, object]) => object);
  const visited = new Set<unknown>();
  while (pending.length) {
    const object = pending.pop();
    if (visited.has(object)) continue;
    visited.add(object);
    if (object instanceof PDFArray)
      for (const item of object.asArray()) pending.push(item);
    const dict = object instanceof PDFRawStream ? object.dict : object;
    if (!(dict instanceof PDFDict)) continue;
    if (
      dict.lookup(PDFName.of("Type")) === PDFName.of("Sig") ||
      dict.lookup(PDFName.of("FT")) === PDFName.of("Sig") ||
      dict.has(PDFName.of("ByteRange")) ||
      dict.has(PDFName.of("DocMDP"))
    )
      return true;
    for (const [, value] of dict.entries()) pending.push(value);
  }
  return false;
}
