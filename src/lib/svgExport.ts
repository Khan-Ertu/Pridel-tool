export function downloadSvg(houses: SVGGElement) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const { x, y, width, height } = houses.getBBox();
  const padding = 40;
  svg.setAttribute("viewBox", [x - padding, y - padding, width + 2 * padding, height + 2 * padding].join(" "));
  svg.setAttribute("width", String(width + 2 * padding));
  svg.setAttribute("height", String(height + 2 * padding));

  for (const house of Array.from(houses.children)) {
    const group = house.cloneNode(true) as SVGGElement;
    group.removeAttribute("style");
    group.querySelectorAll(".ui-no-export").forEach(element => element.remove());
    svg.appendChild(group);
  }

  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "pridel-city.svg";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
