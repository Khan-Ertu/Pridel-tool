export const defaultTracePalette = ["#171817", "#658EC0", "#D8F761", "#E26041"];

// Keep white counterforms of multicolour marks, including arrows on coloured discs.
export function tintIcon(source: string, color: string) {
  const xml = decodeURIComponent(source.slice(source.indexOf(",") + 1));
  const doc = new DOMParser().parseFromString(xml, "image/svg+xml");
  const root = doc.documentElement;
  const white = /^(white|#fff(?:fff)?|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))$/i;
  const special = /^(none|transparent|inherit|url\(|var\()/i;
  const paints = /(?:^|[;{])\s*(?:fill|stroke|stop-color)\s*:\s*([^;}]+)/gi;
  const elements = [root, ...root.querySelectorAll("*")];
  const pigments = elements.flatMap(el => [
    ...["fill", "stroke", "stop-color"].map(key => el.getAttribute(key) || ""),
    ...Array.from((el.localName === "style" ? el.textContent || "" : el.getAttribute("style") || "").matchAll(paints), m => m[1]),
  ]).map(v => v.trim()).filter(v => v && !special.test(v));
  const keepWhite = pigments.some(v => !white.test(v));
  const tint = (v: string) => special.test(v.trim()) || (keepWhite && white.test(v.trim())) ? v : color;
  const tintStyle = (css: string) => css.replace(/((?:^|[;{])\s*(?:fill|stroke|stop-color)\s*:\s*)([^;}]+)/gi,
    (_, prefix, value) => prefix + tint(value.replace(/\s*!important\s*$/i, "")) + (/!important/i.test(value) ? " !important" : ""));
  for (const el of elements) {
    if (el.closest("mask,clipPath")) continue;
    for (const key of ["fill","stroke","stop-color"]) {
      const value = el.getAttribute(key);
      if (value) el.setAttribute(key, tint(value));
    }
    if (el.hasAttribute("style")) el.setAttribute("style", tintStyle(el.getAttribute("style")!));
    if (el.localName === "style") el.textContent = tintStyle(el.textContent || "");
  }
  if (!root.hasAttribute("fill")) root.setAttribute("fill", color);
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(root));
}
