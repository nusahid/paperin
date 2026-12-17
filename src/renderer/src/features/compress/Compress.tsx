import { useEffect, useRef, useState } from "react";
import {
  Shrink,
  Upload,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  ShieldCheck,
  ArrowRight,
  CheckCircle2,
} from "lucide-react";
import { useApp } from "../../store";
import { PdfPage } from "../../components/PdfPage";
import {
  formatSize,
  maxTarget,
  type CompressionResult,
} from "../../../../shared/compression";
import "./compress.css";

export function Compress({
  onOpen,
  onOpenSaved,
}: {
  onOpen: () => void;
  onOpenSaved: (id: string) => void;
}) {
  const { documents, compressId, busy, set } = useApp();
  const doc = documents.find((d) => d.id === compressId);
  const preview = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ width: 300, height: 360 });
  useEffect(() => {
    if (!preview.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0)
        setBounds({ width: Math.floor(width), height: Math.floor(height) });
    });
    observer.observe(preview.current);
    return () => observer.disconnect();
  }, [doc]);
  const [page, setPage] = useState(1);
  const [lossless, setLossless] = useState(false);
  const [amount, setAmount] = useState("700");
  const [unit, setUnit] = useState("KB");
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<CompressionResult | null>(null);
  const bytes = Math.floor(Number(amount) * (unit === "KB" ? 1000 : 1_000_000));
  const problem = lossless
    ? null
    : !Number.isSafeInteger(bytes) || bytes < 1000 || bytes > maxTarget
      ? "Enter a size of at least 1 KB, smaller than your original PDF."
      : doc && bytes >= doc.size
        ? "Already within this limit. Choose a smaller target."
        : null;
  async function save() {
    if (!doc || busy || problem) return;
    setWorking(true);
    setResult(null);
    set({ busy: "Preparing your PDF…", saved: [], error: null });
    try {
      const response = await window.paperin.compress({
        documentId: doc.id,
        targetBytes: lossless ? null : bytes,
      });
      if (!response.ok) throw new Error(response.error);
      setResult(response.value);
    } catch (error) {
      set({
        error:
          error instanceof Error
            ? error.message
            : "Couldn't compress your PDF.",
      });
    } finally {
      setWorking(false);
      set({ busy: null });
    }
  }
  return (
    <div className="workspace compress-workspace">
      <header className="workspace-header">
        <span className="heading-icon">
          <Shrink size={26} strokeWidth={1.7} />
        </span>
        <div>
          <h1>Compress PDF</h1>
          <p>Save a smaller copy and keep the original on your device.</p>
        </div>
        {doc && (
          <button
            className="button secondary"
            disabled={!!busy}
            onClick={onOpen}
          >
            <FolderOpen size={16} />
            Open another PDF
          </button>
        )}
      </header>
      {!doc ? (
        <div className="empty-state">
          <div className="empty-icon">
            <Shrink size={32} strokeWidth={1.5} />
          </div>
          <h2>Make your PDF smaller.</h2>
          <p>
            Set a target size for uploads or keep the original image quality.
            <br />
            Photos and scanned pages usually offer the most savings.
          </p>
          <button className="button primary" disabled={!!busy} onClick={onOpen}>
            <Upload size={17} />
            Open PDF
          </button>
          <span className="empty-hint">
            or drop one PDF anywhere in this workspace
          </span>
        </div>
      ) : (
        <div className="compress-body">
          <section className="compress-preview" aria-label="Original PDF">
            <div ref={preview} className="compress-paper">
              <PdfPage
                key={page}
                pdf={doc.pdf}
                page={page}
                width={Math.min(740, bounds.width)}
                maxHeight={bounds.height}
              />
            </div>
            <div className="compress-pages">
              <button
                className="icon-button"
                aria-label="Previous page"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              Original · Page {page} of {doc.pageCount}
              <button
                className="icon-button"
                aria-label="Next page"
                disabled={page === doc.pageCount}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </section>
          <section className="compress-settings">
            <h2 title={doc.name}>{doc.name}</h2>
            <p>
              {doc.pageCount} {doc.pageCount === 1 ? "page" : "pages"} ·{" "}
              {formatSize(doc.size)} original
            </p>
            <div className="compress-modes">
              {["Target size", "Lossless"].map((label, index) => (
                <button
                  key={label}
                  disabled={!!busy}
                  aria-pressed={lossless === (index === 1)}
                  onClick={() => {
                    if (lossless === (index === 1)) return;
                    setLossless(index === 1);
                    setResult(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {!lossless && (
              <>
                <label htmlFor="compress-target">Maximum file size</label>
                <div className="compress-input">
                  <input
                    type="number"
                    min={unit === "KB" ? 1 : 0.001}
                    step="any"
                    id="compress-target"
                    disabled={!!busy}
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setResult(null);
                    }}
                  />
                  <select
                    aria-label="Size unit"
                    value={unit}
                    disabled={!!busy}
                    onChange={(e) => {
                      setUnit(e.target.value);
                      setResult(null);
                    }}
                  >
                    <option>KB</option>
                    <option>MB</option>
                  </select>
                </div>
              </>
            )}
            <p className={problem ? "compress-problem" : ""}>
              {problem ??
                (lossless
                  ? "Optimize the file structure without changing image quality. Savings may be small."
                  : "Paperin adjusts image quality and resolution as needed. Selectable text stays searchable. Some PDFs may exceed the target.")}
            </p>
            {result && (
              <div className="compress-result" role="status">
                <strong>
                  <CheckCircle2 size={16} />{" "}
                  {lossless
                    ? "Lossless copy saved"
                    : result.size <= bytes
                      ? "Target reached"
                      : "Saved above target"}
                </strong>
                <div>
                  {formatSize(doc.size)} <ArrowRight size={15} />{" "}
                  {formatSize(result.size)}
                </div>
                <span>
                  {((1 - result.size / doc.size) * 100).toFixed(1)}% smaller ·{" "}
                  {result.images
                    ? `${result.images} ${result.images === 1 ? "image" : "images"} optimized`
                    : "Original image quality"}
                </span>
                <div className="notification-links">
                  <button onClick={() => onOpenSaved(result.id)}>
                    Open file
                  </button>
                  <button
                    onClick={async () => {
                      const response = await window.paperin.showSaved(
                        result.id,
                      );
                      if (!response.ok) set({ error: response.error });
                    }}
                  >
                    Show in folder
                  </button>
                </div>
              </div>
            )}
            {working ? (
              <button
                className="button secondary"
                onClick={() => void window.paperin.cancelCompression()}
              >
                Cancel compression
              </button>
            ) : (
              <button
                className="button primary"
                onClick={() => void save()}
                disabled={!!busy || !!problem}
              >
                <Shrink size={16} />
                Compress &amp; save as
              </button>
            )}
            <span className="compress-note">
              <ShieldCheck size={14} />
              Processed offline. Your original stays unchanged.
            </span>
          </section>
        </div>
      )}
    </div>
  );
}
