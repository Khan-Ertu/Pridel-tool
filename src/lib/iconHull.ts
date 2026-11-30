import { useEffect, useMemo, useRef, useState } from "react";
import type { Icon, Point } from "./iconFlow";

export const unitSquare: Point[] = [
  { x: -.5, y: -.5 }, { x: .5, y: -.5 }, { x: .5, y: .5 }, { x: -.5, y: .5 },
];

function convexHull(points: Point[]) {
  points.sort((a,b)=>a.x-b.x || a.y-b.y);
  function chain(ordered: Point[]) {
    const result: Point[] = [];
    for (const p of ordered) {
      while (result.length >= 2) {
        const a = result[result.length-2], b = result[result.length-1];
        if ((b.x-a.x)*(p.y-a.y) > (b.y-a.y)*(p.x-a.x)) break;
        result.pop();
      }
      result.push(p);
    }
    result.pop();
    return result;
  }
  const lower = chain(points);
  return lower.concat(chain(points.reverse()));
}

// Measure the same square viewport and aspect fit used by the SVG billboard.
// Only the contact shape is sampled; the drawing and its export remain vector.
export async function measureIconHull(src: string): Promise<Point[]> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const n = 192, canvas = document.createElement("canvas");
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext("2d");
  if (!ctx) return unitSquare;
  const fit = n / Math.max(image.naturalWidth, image.naturalHeight);
  const w = image.naturalWidth*fit, h = image.naturalHeight*fit;
  // Zoom into the first occupied bounds and sample again. A small mark on a
  // large artboard then gets the same contact precision as a full-bleed mark.
  function sample(left:number, top:number, span:number) {
    ctx!.clearRect(0,0,n,n);
    const zoom=n/span;
    ctx!.drawImage(image,((n-w)/2-left)*zoom,((n-h)/2-top)*zoom,w*zoom,h*zoom);
    const rgba=ctx!.getImageData(0,0,n,n).data;
    const points:Point[]=[];
    let minX=n,minY=n,maxX=0,maxY=0;
    for (let y=0;y<n;y++) {
      let first=n,last=-1;
      for (let x=0;x<n;x++) {
        if (!rgba[(y*n+x)*4+3]) continue;
        first=Math.min(first,x); last=x;
      }
      if (last<first) continue;
      minX=Math.min(minX,first); maxX=Math.max(maxX,last+1);
      minY=Math.min(minY,y); maxY=y+1;
      for (const x of [first,last+1]) for (const row of [y,y+1])
        points.push({x:(left+x/zoom)/n-.5,y:(top+row/zoom)/n-.5});
    }
    return {points,minX,minY,span:Math.max(maxX-minX,maxY-minY)};
  }
  let ink=sample(0,0,n);
  if (ink.points.length && ink.span<n*.65) ink=sample(ink.minX-1,ink.minY-1,ink.span+2);
  return ink.points.length ? convexHull(ink.points) : [];
}

export function useIconMetrics(icons: Icon[]) {
  const cache = useRef(new Map<string,Promise<Point[]>>());
  const [raw,setRaw] = useState(new Map<string,Point[]>());
  useEffect(()=>{
    const sources = new Set(icons.map(i=>i.src));
    for (const key of cache.current.keys()) if (!sources.has(key)) cache.current.delete(key);
    let active = true;
    void Promise.all(Array.from(sources,async src=>{
      const task = cache.current.get(src) ?? measureIconHull(src).catch(()=>unitSquare);
      cache.current.set(src,task);
      return [src,await task] as const;
    })).then(entries=>{
      if (active) setRaw(prev=>prev.size===entries.length && entries.every(([s,h])=>prev.get(s)===h) ? prev : new Map(entries));
    });
    return ()=>{active=false};
  },[icons]);
  return useMemo(()=>{
    const hulls=new Map<string,Point[]>(), transforms=new Map<string,string>();
    for (const [src,hull] of raw) {
      if (!hull.length) { hulls.set(src,[]); continue; }
      const xs=hull.map(p=>p.x), ys=hull.map(p=>p.y);
      const left=Math.min(...xs), right=Math.max(...xs), top=Math.min(...ys), bottom=Math.max(...ys);
      const scale=1/Math.max(right-left,bottom-top), cx=(right+left)/2, cy=(bottom+top)/2;
      hulls.set(src,hull.map(p=>({x:(p.x-cx)*scale,y:(p.y-cy)*scale})));
      transforms.set(src,`matrix(${scale} 0 0 ${scale} ${-cx*scale} ${-cy*scale})`);
    }
    return {hulls,transforms};
  },[raw]);
}
