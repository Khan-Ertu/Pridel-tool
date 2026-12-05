import type { Point } from "./iconFlow";

export type ExportFormat = "svg" | "png" | "pdf";

interface ExportAtom { at:Point; size:number; angle:number; icon:{src:string} }

export function compositionSvg(layers: SVGGElement[], houses:SVGGElement, atoms:ExportAtom[],
  hulls:ReadonlyMap<string,Point[]>, background?: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  function include(x:number,y:number) {
    left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
  }
  // Shared artboard for all three layer exports. Bounds ignore invisible
  // margins inside imported SVGs and decal geometry clipped at the facade.
  for (const face of houses.querySelectorAll<SVGGraphicsElement>("polygon[data-part], [data-ground-bounds], [data-art-bounds]")) {
    const box=face.getBBox();
    include(box.x,box.y); include(box.x+box.width,box.y+box.height);
  }
  for (const atom of atoms) {
    const radians=atom.angle*Math.PI/180;
    const c=atom.size*Math.cos(radians), s=atom.size*Math.sin(radians);
    for (const p of hulls.get(atom.icon.src) ?? [])
      include(atom.at.x+c*p.x-s*p.y,atom.at.y+s*p.x+c*p.y);
  }
  if (!Number.isFinite(left)) left=top=right=bottom=0;
  const width = Math.ceil(right-left)+80, height = Math.ceil(bottom-top)+80;
  svg.setAttribute("viewBox", [left - 40, top - 40, width, height].join(" "));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  if (background) {
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    rect.setAttribute("x", String(left-40)); rect.setAttribute("y", String(top-40));
    rect.setAttribute("width", String(width)); rect.setAttribute("height", String(height));
    rect.setAttribute("fill", background); svg.appendChild(rect);
  }
  for (const layer of layers) {
    const group = layer.cloneNode(true) as SVGGElement;
    group.querySelectorAll(".ui-no-export, [data-editor-only]").forEach(el => el.remove());
    svg.appendChild(group);
  }
  return svg;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportDrawing(svg: SVGSVGElement, name: string, format: ExportFormat) {
  const xml = new XMLSerializer().serializeToString(svg);
  const {width,height} = svg.viewBox.baseVal;
  let blob: Blob;
  if (format === "png") {
    const image = new Image();
    image.src = "data:image/svg+xml;charset=utf-8,"+encodeURIComponent(xml);
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1,Math.ceil(width)); canvas.height = Math.max(1,Math.ceil(height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Браузер не смог создать холст такого размера.");
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    blob = await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b ? resolve(b) :
      reject(Error("Браузер не смог сохранить PNG этого размера.")),"image/png"));
  } else if (format === "pdf") {
    const { vectorPdf } = await import("./vectorPdf");
    blob = await vectorPdf(svg,width,height);
  } else blob = new Blob([xml], { type:"image/svg+xml;charset=utf-8" });
  download(blob,name+"."+format);
}
