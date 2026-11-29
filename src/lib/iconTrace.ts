import { IconPacking } from "./iconPacking";
import { makeRng } from "./rng";
import type { Flow } from "./iconFlow";

export interface TraceSettings {
  source: string;
  threshold: number;
  light: boolean;
  edges: boolean;
  opacity: number;
  excluded: string[];
}
export const emptyTrace: TraceSettings = { source: "", threshold: 128, light: false, edges: false, opacity: 0, excluded: [] };

export function readTrace(value?: TraceSettings): TraceSettings {
  if (!value) return emptyTrace;
  if (typeof value.source !== "string" || (value.source && !/^data:image\/(?:jpeg|png|webp);base64,/i.test(value.source))
    || !Number.isFinite(value.threshold) || value.threshold < 0 || value.threshold > 255
    || !Number.isFinite(value.opacity) || value.opacity < 0 || value.opacity > 1
    || !Array.isArray(value.excluded) || !value.excluded.every(id => typeof id === "string")) throw Error("Некорректная трассировка");
  return value;
}

export interface Raster { width: number; height: number; pixels: ImageData }

export function traceImage(raster: Raster, settings: TraceSettings, flow: Flow) {
  const icons = flow.icons.filter(icon => !settings.excluded.includes(icon.id));
  const atoms: { x: number; y: number; size: number; id: string }[] = [];
  if (!icons.length || !flow.density) return atoms;
  const { pixels, width, height } = raster;
  const w = pixels.width, h = pixels.height, stride = w + 1;
  // Summed-area mask checks the entire icon footprint in constant time.
  const sums = new Uint32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x), d = pixels.data;
      const lum = .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2];
      if (d[i + 3] >= 128 && (settings.light ? lum >= settings.threshold : lum <= settings.threshold)) row++;
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  function fits(x: number, y: number, half: number) {
    const l = Math.floor((x-half)*w/width), r = Math.ceil((x+half)*w/width);
    const t = Math.floor((y-half)*h/height), b = Math.ceil((y+half)*h/height);
    return l >= 0 && r <= w && t >= 0 && b <= h &&
      sums[b*stride+r] - sums[t*stride+r] - sums[b*stride+l] + sums[t*stride+l] === (r-l)*(b-t);
  }
  const rng = makeRng("trace"), packing = new IconPacking();
  const attempts = Math.min(300000, Math.ceil(width * height / flow.size ** 2 * flow.density / 35));
  for (let i = 0; i < attempts && atoms.length < 20000; i++) {
    const x = rng.next()*width, y = rng.next()*height, icon = rng.pick(icons);
    const size = flow.size * icon.scale * (1 + rng.between(-.75,.75)*flow.spread);
    if (fits(x,y,size/2) && (!settings.edges || !fits(x,y,size/2 + flow.size)) && packing.reserve({x,y},size))
      atoms.push({x,y,size,id:icon.id});
  }
  return atoms;
}
