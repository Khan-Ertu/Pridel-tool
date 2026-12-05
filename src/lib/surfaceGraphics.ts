import polygonClipping from "polygon-clipping";
import { project, unproject } from "./iso";

type Pair = [number, number];
type Matrix = [number, number, number, number, number, number];
type Vertex = ReturnType<typeof project>;
type Point = { x: number; y: number };
export type MappingMode = "wrap" | "anamorphic";
export interface Artwork { name: string; src: string; aspect: number }
export interface Surface {
  key: string; house: string; part: "wall" | "roof" | "ground";
  groundRings?: Pair[][][]; visible: boolean;
  vertices: Vertex[]; uv: Point[]; screen: Matrix; chart: Matrix;
}
interface Binding { face: string; chart: Matrix; region?: string }
export interface Graphic {
  scope?: "city" | "house";
  ground?: boolean;
  id: string; art: Artwork; mode: MappingMode | "decal"; anchor: string; bindings: Binding[];
  x: number; y: number; width: number; rotation: number; taper: number;
  view: { angle: number; tilt: number };
}
export const matrix = (values: Matrix) => new DOMMatrix(values);
const coefficients = (m: DOMMatrix): Matrix => [m.a, m.b, m.c, m.d, m.e, m.f];
const basis = (o: Point, u: Point, v: Point): Matrix => [u.x - o.x, u.y - o.y, v.x - o.x, v.y - o.y, o.x, o.y];
const area = (m: Matrix) => m[0] * m[3] - m[1] * m[2];
export const svgMatrix = (m: DOMMatrix) => "matrix(" + coefficients(m).join(" ") + ")";
export const coordinates = (m: DOMMatrix, p: Point) => m.transformPoint(p);

// Each face has a stable local frame. Screen and unfolded coordinates share that frame.
export function surfaceMesh(house: string, polygon: Pair[], height: number, peak: Pair, rise: number,
  visibleEdges: number[], angle: number, tilt: number): Surface[] {
  const bottom = polygon.map(([x, y]) => project(x, y, 0, angle, tilt));
  const top = polygon.map(([x, y]) => project(x, y, height, angle, tilt));
  const apex = project(...peak, height + rise, angle, tilt);
  const lengths = polygon.map(([x, y], i) => {
    const [u, v] = polygon[(i + 1) % polygon.length];
    return Math.hypot(x - u, y - v) * 32;
  });
  let distance = 0;
  const walls: Surface[] = polygon.map((_, i) => {
    const j = (i + 1) % polygon.length;
    distance += lengths[i];
    return {
      key: house + "/wall/" + i, house, part: "wall", visible: visibleEdges.includes(i),
      vertices: [bottom[i], bottom[j], top[j], top[i]], screen: basis(top[j], top[i], bottom[j]),
      uv: [{ x: lengths[i] - distance, y: height * 32 }, { x: -distance, y: height * 32 },
        { x: -distance, y: 0 }, { x: lengths[i] - distance, y: 0 }],
      chart: [lengths[i], 0, 0, height * 32, -distance, 0]
    };
  });
  if (!rise) {
    // Use a noncollinear third vertex, even when a clipped footprint has redundant edges.
    const [a, b] = polygon;
    let k = 2;
    const uv = ([x, y]: Pair) => ({ x: x * 32, y: y * 32 });
    for (let i = 3; i < polygon.length; i++)
      if (Math.abs(area(basis(uv(a), uv(b), uv(polygon[i])))) > Math.abs(area(basis(uv(a), uv(b), uv(polygon[k]))))) k = i;
    walls.push({
      key: house + "/roof", house, part: "roof", visible: true, vertices: top, uv: polygon.map(uv),
      screen: basis(top[0], top[1], top[k]), chart: basis(uv(a), uv(b), uv(polygon[k]))
    });
  } else {
    polygon.forEach(([x, y], i) => {
      const j = (i + 1) % polygon.length, [u, v] = polygon[j];
      const len = lengths[i] / 32;
      if (!len) return;
      const along = ((peak[0] - x) * (u - x) + (peak[1] - y) * (v - y)) / len;
      const across = ((peak[1] - y) * (u - x) - (peak[0] - x) * (v - y)) / len;
      const screen = basis(top[i], top[j], apex);
      const peakUV = { x: along * 32, y: Math.hypot(across, rise) * 32 };
      walls.push({
        key: house + "/slope/" + i, house, part: "roof", visible: area(screen) > 1e-6,
        vertices: [top[i], top[j], apex], uv: [{ x: 0, y: 0 }, { x: len * 32, y: 0 }, peakUV],
        screen, chart: [len * 32, 0, peakUV.x, peakUV.y, 0, 0]
      });
    });
  }
  return walls;
}

// Map an edge in the neighbour's texture plane onto the same physical edge
// in the unfolded decal. Matching both endpoints preserves the motif across the fold.
function joinEdge(a: Point, b: Point, targetA: Point, targetB: Point) {
  const x = b.x - a.x, y = b.y - a.y, lengthSquared = x*x + y*y;
  const dx = targetB.x - targetA.x, dy = targetB.y - targetA.y;
  const c = (dx*x + dy*y) / lengthSquared, s = (dy*x - dx*y) / lengthSquared;
  return new DOMMatrix([c, s, -s, c, targetA.x - c*a.x + s*a.y, targetA.y - s*a.x - c*a.y]);
}

function unfold(anchor:Surface, house:Surface[], saved:Binding):Binding[] {
  const anchorToSaved = matrix(saved.chart).multiply(matrix(anchor.chart).inverse());
  const transforms = new Map<Surface, DOMMatrix>([[anchor, new DOMMatrix()]]);
  const queue = [anchor];
  for (const parent of queue) {
    const transform = transforms.get(parent)!;
    for (const child of house) {
      if (transforms.has(child)) continue;
      // Keep the facade strip continuous. Attach the roof at the placement wall.
      // For roof placements, unfold the roof first and hang each wall from its eave.
      if (parent.part === "wall" && child.part === "roof" && parent !== anchor) continue;
      if (anchor.part === "wall" && parent.part === "roof" && child.part === "wall") continue;
      if (anchor.part === "roof" && parent.part === "wall") continue;
      for (let i = 0; i < parent.vertices.length; i++) {
        const next = (i + 1) % parent.vertices.length;
        const j = child.vertices.indexOf(parent.vertices[next]);
        if (j < 0) continue;
        const end = (j + 1) % child.vertices.length;
        if (child.vertices[end] !== parent.vertices[i]) continue;
        const a = child.uv[j], b = child.uv[end];
        if (a.x === b.x && a.y === b.y) continue;
        transforms.set(child, joinEdge(a, b, coordinates(transform, parent.uv[next]), coordinates(transform, parent.uv[i])));
        queue.push(child);
        break;
      }
    }
  }
  const bindings = Array.from(transforms, ([face, transform]) => face === anchor ? saved :
    { face: face.key, chart: coefficients(anchorToSaved.multiply(transform).multiply(matrix(face.chart))) });
  return bindings;
}

function visibleBindings(scene: Surface[]): Binding[] {
  const nearer: { ring: Pair[]; left: number; right: number; top: number; bottom: number }[] = [];
  const result: Binding[] = [];
  for (const face of [...scene].reverse()) {
    if (!face.visible || Math.abs(area(face.screen)) < 1e-6) continue;
    const ring = face.vertices.map(({ x, y }): Pair => [x, y]);
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    const box = { ring, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    const covers = nearer.filter(n => n.left < box.right && n.right > box.left && n.top < box.bottom && n.bottom > box.top);
    const visible = covers.length ? polygonClipping.difference([ring], ...covers.map(n => [n.ring])) : [[ring]];
    nearer.push(box);
    if (!visible.length) continue;
    const local = matrix(face.screen).inverse();
    const region = visible.flatMap(poly => poly.map(loop => "M" + loop.map(([x, y]) => {
      const p = coordinates(local, { x, y }); return p.x + "," + p.y;
    }).join("L") + "Z")).join(" ");
    result.push({ face: face.key, chart: face.screen, region });
  }
  return result;
}

export function groundSurface(floor:Pair[][][], view:Graphic["view"]):Surface {
  const at=(x:number,y:number)=>project(x,y,0,view.angle,view.tilt);
  const groundRings=floor.map(poly=>poly.map(ring=>ring.map(([x,y]):Pair=>{
    const p=at(x,y); return [p.x,p.y];
  })));
  const corners=floor.flat(2);
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for (const [x,y] of corners) {
    left=Math.min(left,x); right=Math.max(right,x); top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  return {key:"ground",house:"",part:"ground",visible:true,groundRings,
    vertices:[at(left,top),at(right,top),at(right,bottom),at(left,bottom)], uv:[],
    screen:basis(at(0,0),at(1,0),at(0,1)),chart:[32,0,0,32,0,0]};
}

// The ground and each building share a physical edge. Align the unfolded
// wall at that hinge with the floor plan to obtain one city-wide texture.
function floorToNet(wall:Surface,binding:Binding,view:Graphic["view"]) {
  const net=matrix(binding.chart).multiply(matrix(wall.chart).inverse());
  const base=wall.vertices.slice(0,2).map(p=>{
    const world=unproject(p.x,p.y,view.angle,view.tilt);
    return {x:world.x*32,y:world.y*32};
  });
  return joinEdge(base[0],base[1],coordinates(net,wall.uv[0]),coordinates(net,wall.uv[1]));
}

function widestWall(house:Surface[]) {
  return house.filter(f=>f.part==="wall").sort((a,b)=>
    Number(b.visible)-Number(a.visible) || Math.abs(b.screen[0])-Math.abs(a.screen[0]))[0];
}

export function placeSticker(art:Artwork,mode:MappingMode,scope:"city"|"house",includeGround:boolean,
  scene:Surface[],view:Graphic["view"], hit?:{face:Surface;at:Point}):Graphic {
  const ground=includeGround ? scene.find(f=>f.part==="ground") : undefined;
  const houses=new Map<string,Surface[]>();
  for (const face of scene) {
    if (face.part==="ground" || (scope==="house" && face.house!==hit?.face.house)) continue;
    const group=houses.get(face.house) ?? [];
    group.push(face); houses.set(face.house,group);
  }
  let bindings:Binding[]=[];
  if (mode==="anamorphic") {
    bindings=visibleBindings(scene.filter(f=>f.part!=="ground" || includeGround))
      .filter(b=>b.face==="ground" || scope==="city" || houses.get(hit!.face.house)?.some(f=>f.key===b.face));
  } else {
    let groundChart=ground && matrix(ground.chart);
    for (const faces of houses.values()) {
      const anchor=scope==="house" ? hit!.face : widestWall(faces);
      const net=unfold(anchor,faces,{face:anchor.key,chart:anchor.chart});
      const wall=anchor.part==="wall" ? anchor : widestWall(faces);
      const hinge=net.find(b=>b.face===wall.key)!;
      const toNet=floorToNet(wall,hinge,view);
      if (scope==="city") {
        const toFloor=toNet.inverse();
        bindings.push(...net.map(b=>({...b,chart:coefficients(toFloor.multiply(matrix(b.chart)))})));
      } else {
        bindings.push(...net);
        if (ground) groundChart=toNet.multiply(matrix(ground.chart));
      }
    }
    if (ground && groundChart) bindings.push({face:ground.key,chart:coefficients(groundChart)});
  }
  const byKey=new Map(scene.map(f=>[f.key,f]));
  const anchorKey=scope==="house" ? hit?.face.key : bindings.find(b=>{
    const f=byKey.get(b.face)!; return f.part!=="ground" && f.visible && Math.abs(area(f.screen))>1e-6;
  })?.face ?? ground?.key;
  const anchor=bindings.find(b=>b.face===anchorKey);
  if (!anchor) throw Error("Выберите видимую стену или крышу для наклейки.");
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for (const binding of bindings) {
    const f=byKey.get(binding.face)!;
    if (scope==="house" && f!==hit?.face) continue;
    let points:Point[];
    if (mode==="anamorphic") points=f.vertices;
    else if (f.part==="ground") {
      const toChart=matrix(binding.chart).multiply(matrix(f.screen).inverse());
      points=f.vertices.map(p=>coordinates(toChart,p));
    } else {
      const toChart=matrix(binding.chart).multiply(matrix(f.chart).inverse());
      points=f.uv.map(p=>coordinates(toChart,p));
    }
    for (const p of points) {
      left=Math.min(left,p.x); right=Math.max(right,p.x); top=Math.min(top,p.y); bottom=Math.max(bottom,p.y);
    }
  }
  const center=scope==="house" && hit
    ? coordinates(matrix(anchor.chart).multiply(matrix(hit.face.screen).inverse()),hit.at)
    : {x:(left+right)/2,y:(top+bottom)/2};
  const width=scope==="city" ? Math.max(right-left,(bottom-top)*art.aspect)
    : Math.min(right-left,(bottom-top)*art.aspect)*1.25;
  return {id:crypto.randomUUID(),mode,scope,ground:!!ground,art,view,bindings,anchor:anchor.face,
    x:center.x,y:center.y,width:Math.max(1,width),rotation:0,taper:0};
}

// Legacy house stickers stored only their anchor, or a strip of wall charts.
// Extend the old net onto the roof without moving the original wall artwork.
export function resolveDecal(g:Graphic,scene:Surface[]):Graphic {
  if (g.scope || g.mode==="anamorphic") return g;
  const anchor=scene.find(f=>f.key===g.anchor), saved=g.bindings.find(b=>b.face===g.anchor);
  if (!anchor || !saved) return g;
  const net=unfold(anchor,scene.filter(f=>f.house===anchor.house),saved);
  return {...g,bindings:net.map(b=>g.bindings.find(old=>old.face===b.face) ?? b)};
}

export const chartToScreen = (face: Surface, binding: Binding) => matrix(face.screen).multiply(matrix(binding.chart).inverse());
export const artTransform = (g: Graphic) => new DOMMatrix().translate(g.x, g.y).rotate(g.rotation)
  .scale(g.width, g.width / g.art.aspect);

export async function importArtwork(file: File): Promise<Artwork> {
  if (/^image\/(png|jpeg|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)) {
    const data=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result)); reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(file);
    });
    const image=new Image(); image.src=data; await image.decode();
    let src=data;
    if (!/^data:image\/(png|jpeg);base64,/i.test(src)) {
      // Keep the asset self-contained in a format also supported by PDFKit.
      const canvas=document.createElement("canvas");
      canvas.width=image.naturalWidth; canvas.height=image.naturalHeight;
      canvas.getContext("2d")!.drawImage(image,0,0); src=canvas.toDataURL("image/png");
    }
    return {src,name:file.name,aspect:image.naturalWidth/image.naturalHeight};
  }
  const doc = new DOMParser().parseFromString(await file.text(), "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg" || root.namespaceURI !== "http://www.w3.org/2000/svg" || doc.querySelector("parsererror"))
    throw Error("Выберите корректный SVG-файл.");
  const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(root));
  const img = new Image(); img.src = src;
  await img.decode();
  const vb = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const aspect = vb?.length === 4 && vb[2] > 0 && vb[3] > 0 ? vb[2] / vb[3] : img.naturalWidth / img.naturalHeight;
  if (!Number.isFinite(aspect) || aspect <= 0) throw Error("Не удалось определить размер SVG.");
  return { name: file.name, src, aspect };
}

export function readGraphics(value: unknown): Graphic[] {
  if (value === undefined) return [];
  const validMatrix = (m: unknown): m is Matrix => Array.isArray(m) && m.length === 6 && m.every(Number.isFinite) && Math.abs(area(m as Matrix)) > 1e-9;
  if (!Array.isArray(value) || !value.every((g: Graphic) => g && typeof g.id === "string" && /^[\w-]+$/.test(g.id) &&
    ["decal", "wrap", "anamorphic"].includes(g.mode) && (g.scope === undefined || g.scope === "city" || g.scope === "house") &&
    typeof g.art?.src==="string" && /^(data:image\/svg\+xml;charset=utf-8,|data:image\/(png|jpeg);base64,)/i.test(g.art.src) &&
    typeof g.art.name === "string" && Number.isFinite(g.art.aspect) && g.art.aspect > 0 &&
    [g.x, g.y, g.width, g.rotation, g.taper, g.view?.angle, g.view?.tilt].every(Number.isFinite) && g.width > 0 && Math.abs(g.taper) <= .85 &&
    g.view.tilt >= .5 && g.view.tilt <= 5 && Array.isArray(g.bindings) && g.bindings.some(b => b.face === g.anchor) &&
    g.bindings.every(b => typeof b.face === "string" && validMatrix(b.chart) && (b.region === undefined || typeof b.region === "string"))) ||
    new Set(value.map(g => g.id)).size !== value.length) throw Error("Некорректные данные графики");
  return value;
}
