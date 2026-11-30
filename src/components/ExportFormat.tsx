import { useState } from "react";
import { exportDrawing, type ExportFormat } from "../lib/svgExport";

export function useDrawingExport() {
  const [format,setFormat] = useState<ExportFormat>("svg");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  async function save(svg:SVGSVGElement,name:string) {
    setBusy(true); setError("");
    try { await exportDrawing(svg,name,format); }
    catch (e) { setError("Не удалось скачать "+format.toUpperCase()+". "+(e instanceof Error ? e.message : "")); }
    finally { setBusy(false); }
  }
  const picker = <label className="export-format">Формат экспорта
    <select value={format} disabled={busy} onChange={e=>{setFormat(e.target.value as ExportFormat);setError("")}}>
      <option value="svg">SVG</option><option value="png">PNG</option><option value="pdf">Векторный PDF</option>
    </select>{busy && <small role="status">Подготовка файла…</small>}{error && <span role="alert">{error}</span>}
  </label>;
  return {save,picker,busy,label:format.toUpperCase()};
}
