export function downloadSvg(layers: SVGGElement[], composition: SVGGElement[], filename: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const boxes = composition.filter(layer => layer.querySelector("[data-house], use")).map(layer => layer.getBBox());
  const left = boxes.length ? Math.min(...boxes.map(b => b.x)) : 0;
  const top = boxes.length ? Math.min(...boxes.map(b => b.y)) : 0;
  const width = Math.max(left, ...boxes.map(b => b.x + b.width)) - left + 80;
  const height = Math.max(top, ...boxes.map(b => b.y + b.height)) - top + 80;
  svg.setAttribute("viewBox", [left - 40, top - 40, width, height].join(" "));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  for (const layer of layers) {
    const group = layer.cloneNode(true) as SVGGElement;
    group.querySelectorAll(".ui-no-export").forEach(el => el.remove());
    svg.appendChild(group);
  }
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
