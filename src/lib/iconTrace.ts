import { defaultTracePalette } from "./tracePalette";
import { TracePacking } from "./flowContacts";
import { unitSquare } from "./iconHull";
import { makeRng } from "./rng";
import type { Flow, Point } from "./iconFlow";

export interface TraceSettings {
  source: string;
  threshold: number;
  light: boolean;
  edges: boolean;
  opacity: number;
  excluded: string[];
  palette: string[];
  typeColors: Record<string, string>;
}
export const emptyTrace: TraceSettings = { source: "", threshold: 128, light: false, edges: false, opacity: 0, excluded: [], palette: defaultTracePalette, typeColors: {} };

export function readTrace(value?: TraceSettings): TraceSettings {
  if (!value) return emptyTrace;
  if (typeof value.source !== "string" || (value.source && !/^data:image\/(?:jpeg|png|webp);base64,/i.test(value.source))
    || !Number.isFinite(value.threshold) || value.threshold < 0 || value.threshold > 255
    || !Number.isFinite(value.opacity) || value.opacity < 0 || value.opacity > 1
    || !Array.isArray(value.excluded) || !value.excluded.every(id => typeof id === "string")) throw Error("Некорректная трассировка");
  const palette = value.palette ?? defaultTracePalette;
  const typeColors = value.typeColors ?? {};
  const valid = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
  if (!Array.isArray(palette) || !palette.length || !palette.every(valid) ||
      typeof typeColors !== "object" || Array.isArray(typeColors) || !Object.values(typeColors).every(valid))
    throw Error("Некорректная палитра трассировки");
  return { ...value, palette, typeColors };
}

export interface Raster { width: number; height: number; pixels: ImageData }

export function traceImage(raster: Raster, settings: TraceSettings, flow: Flow, hulls:ReadonlyMap<string,Point[]>) {
  const icons = flow.icons.filter(icon => !settings.excluded.includes(icon.id));
  const atoms: { x: number; y: number; size: number; id: string; colorSeed: number; rotation: number }[] = [];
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
  function solid(l:number,t:number,r:number,b:number) {
    return l >= 0 && t >= 0 && r <= w && b <= h &&
      sums[b*stride+r]-sums[t*stride+r]-sums[b*stride+l]+sums[t*stride+l] === (r-l)*(b-t);
  }
  function fits(points:Point[], x:number,y:number) {
    const polygon = points.map(p=>({x:(p.x+x)*w/width,y:(p.y+y)*h/height}));
    const left=Math.floor(Math.min(...polygon.map(p=>p.x))), right=Math.ceil(Math.max(...polygon.map(p=>p.x)));
    const top=Math.floor(Math.min(...polygon.map(p=>p.y))), bottom=Math.ceil(Math.max(...polygon.map(p=>p.y)));
    if (left<0 || right>w || top<0 || bottom>h) return false;
    if (settings.edges) {
      const dx=Math.ceil(flow.size*w/width), dy=Math.ceil(flow.size*h/height);
      if (solid(left-dx,top-dy,right+dx,bottom+dy)) return false;
    }
    if (solid(left,top,right,bottom)) return true;
    // At a mask boundary only check pixels touched by this rotated silhouette.
    for (let row=top;row<bottom;row++) {
      let min=Infinity,max=-Infinity, a=polygon[polygon.length-1];
      for (const b of polygon) {
        if (Math.max(a.y,b.y)>=row && Math.min(a.y,b.y)<=row+1) {
          for (const level of [row,row+1]) {
            const t=b.y===a.y ? 0 : Math.min(1,Math.max(0,(level-a.y)/(b.y-a.y)));
            const px=a.x+t*(b.x-a.x); min=Math.min(min,px); max=Math.max(max,px);
          }
        }
        a=b;
      }
      if (min<=max && !solid(Math.floor(min),row,Math.ceil(max),row+1)) return false;
    }
    return true;
  }
  const angles = makeRng("trace-angles");
  const colors = makeRng("trace-colors");
  const rng = makeRng("trace"), packing = new TracePacking();
  // Estimate how many marks this artboard fits from their visible footprints.
  // Thin marks allow more placements than squares at the same nominal scale.
  const meanArea=icons.reduce((total,icon)=>{
    const hull=hulls.get(icon.src) ?? unitSquare;
    let twiceArea=0;
    for (let i=0;i<hull.length;i++) {
      const a=hull[i], b=hull[(i+1)%hull.length];
      twiceArea+=a.x*b.y-a.y*b.x;
    }
    return total+Math.abs(twiceArea)/2*(flow.size*icon.scale)**2;
  },0)/icons.length;
  if (!meanArea) return atoms;
  const variance=flow.randomSize ? (.75*flow.spread)**2/3 : 0;
  const attempts = Math.min(300000, Math.ceil(width*height/(meanArea*(1+variance))*flow.density/35));
  for (let i = 0; i < attempts && atoms.length < 20000; i++) {
    const x = rng.next()*width, y = rng.next()*height, icon = rng.pick(icons);
    const size = flow.size * icon.scale * (1 + rng.between(-.75,.75)*(flow.randomSize ? flow.spread : 0));
    const rotation = flow.rotation + (flow.randomAngle ? angles.between(-flow.angleSpread,flow.angleSpread) : 0);
    const px=Math.floor(x*w/width), py=Math.floor(y*h/height);
    if (solid(px,py,px+1,py+1) && packing.reserve({at:{x,y},size,angle:rotation,icon},hulls.get(icon.src)??unitSquare,fits))
      atoms.push({x,y,size,id:icon.id,rotation,colorSeed:colors.next()});
  }
  return atoms;
}
