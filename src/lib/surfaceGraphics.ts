import { createSurfaceAtlas } from "./surfaceAtlas";
import earcut from "earcut";
import { validPins } from "./stickerMesh";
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
  hingeAt?:Point;
  reach?: number;
  pins?: {x:number;y:number}[];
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

function isConvex(poly: [number, number][]): boolean {
  if (poly.length < 4) return true;
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = poly[(i + 2) % poly.length];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 0.0001) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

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
  } else if (!isConvex(polygon)) {
    // Inside a re-entrant footprint a fan to one apex can protrude through
    // walls. Triangulate the plan and share ridge vertices across internal edges.
    const indices=earcut(polygon.flat());
    type Knot={xyz:[number,number,number]; at:Vertex};
    const knot=(x:number,y:number,z:number):Knot=>({xyz:[x,y,z],at:project(x,y,z,angle,tilt)});
    const corners=polygon.map(([x,y],i):Knot=>({xyz:[x,y,height],at:top[i]}));
    const ridges=new Map<string,Knot>();
    function facet(a:Knot,b:Knot,c:Knot,key:string) {
      const distance=(v:Knot,w:Knot)=>Math.hypot(...v.xyz.map((x,i)=>x-w.xyz[i]));
      const ab=distance(a,b),ac=distance(a,c),bc=distance(b,c);
      if (!ab) return;
      const x=(ab*ab+ac*ac-bc*bc)/(2*ab),y=Math.sqrt(Math.max(0,ac*ac-x*x));
      if (y<1e-9) return;
      const screen=basis(a.at,b.at,c.at);
      walls.push({key:house+"/slope/"+key,house,part:"roof",visible:area(screen)>1e-6,
        vertices:[a.at,b.at,c.at],uv:[{x:0,y:0},{x:ab*32,y:0},{x:x*32,y:y*32}],
        screen,chart:[ab*32,0,x*32,y*32,0,0]});
    }
    for (let i=0;i<indices.length;i+=3) {
      const tri=indices.slice(i,i+3);
      const center=knot(tri.reduce((n,j)=>n+polygon[j][0],0)/3,tri.reduce((n,j)=>n+polygon[j][1],0)/3,height+rise);
      tri.forEach((u,k)=>{
        const v=tri[(k+1)%3], label=i+"-"+k;
        if ((u+1)%polygon.length===v || (v+1)%polygon.length===u) facet(corners[u],corners[v],center,label);
        else {
          const key=Math.min(u,v)+":"+Math.max(u,v);
          let ridge=ridges.get(key);
          if (!ridge) {
            ridge=knot((polygon[u][0]+polygon[v][0])/2,(polygon[u][1]+polygon[v][1])/2,height+rise);
            ridges.set(key,ridge);
          }
          facet(corners[u],ridge,center,label+"a"); facet(ridge,corners[v],center,label+"b");
        }
      });
    }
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

// A spanning tree provides a single physical unfolding. Prefer hinges between
// visible faces, working outwards from the placement edge before the back seam.
function unfold(anchor:Surface, house:Surface[], at?:Point):Binding[] {
  const transforms=new Map<Surface,DOMMatrix>([[anchor,new DOMMatrix()]]);
  const pending=new Set(house.filter(f=>f!==anchor));
  const result:Binding[]=[{face:anchor.key,chart:anchor.chart}];
  type Hinge={child:Surface;transform:DOMMatrix;priority:number;depth:number;distance:number};
  const frontier:Hinge[]=[];
  function addEdges(parent:Surface, depth:number) {
    const frame=transforms.get(parent)!;
    for (let i=0;i<parent.vertices.length;i++) {
      const next=(i+1)%parent.vertices.length, a=parent.vertices[i], b=parent.vertices[next];
      for (const child of pending) {
        const j=child.vertices.indexOf(b);
        if (j<0) continue;
        const end=(j+1)%child.vertices.length;
        if (child.vertices[end]!==a || Math.hypot(child.uv[j].x-child.uv[end].x,child.uv[j].y-child.uv[end].y)<1e-8) continue;
        const transform=joinEdge(child.uv[j],child.uv[end],coordinates(frame,parent.uv[next]),coordinates(frame,parent.uv[i]));
        const distance=at ? Math.hypot((a.x+b.x)/2-at.x,(a.y+b.y)/2-at.y) : 0;
        frontier.push({child,transform,priority:Number(!child.visible)+Number(!parent.visible),depth,distance});
      }
    }
  }
  addEdges(anchor,1);
  while (frontier.length) {
    frontier.sort((a,b)=>b.priority-a.priority || b.depth-a.depth || b.distance-a.distance);
    const edge=frontier.pop()!;
    if (!pending.delete(edge.child)) continue;
    transforms.set(edge.child,edge.transform);
    result.push({face:edge.child.key,chart:coefficients(edge.transform.multiply(matrix(edge.child.chart)))});
    addEdges(edge.child,edge.depth+1);
  }
  return result;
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

// All faces use one texture space. A chart may overlap a previously unfolded
// chart at a closed corner or across lots. Assign each area of ink exactly once.
export function partitionWrap(bindings:Binding[], scene:Surface[]):Binding[] {
  const faces=new Map(scene.map(f=>[f.key,f]));
  const claim=createSurfaceAtlas();
  return bindings.map(binding=>{
    const f=faces.get(binding.face)!;
    const frame=matrix(binding.chart);
    const toChart=frame.multiply(matrix(f.part==="ground"?f.screen:f.chart).inverse());
    const source=f.groundRings ?? [[f.uv.map((p):Pair=>[p.x,p.y])]];
    const free=claim(source.map(poly=>poly.map(ring=>ring.map(([x,y]):Pair=>{
      const v=toChart.transformPoint({x,y});return [v.x,v.y];
    }))));
    if (!free) return binding;
    const local=frame.inverse();
    const region=free.map(ring=>"M"+ring.map(([x,y])=>{
      const v=local.transformPoint({x,y});return v.x+","+v.y;
    }).join("L")+"Z").join(" ");
    // An empty path deliberately clips out a face already owned by another.
    return {...binding,region:region || "M0 0Z"};
  });
}

function wrapNet(houses:Surface[][],ground:Surface|undefined,scope:"house"|"city",view:Graphic["view"],
  anchor:Surface,at?:Point) {
  const bindings:Binding[]=[];
  let groundChart=ground && matrix(ground.chart);
  for (const faces of houses) {
    const root=faces.includes(anchor) ? anchor : widestWall(faces);
    const net=unfold(root,faces,at);
    const wall=root.part==="wall" ? root : widestWall(faces);
    const hinge=net.find(b=>b.face===wall.key);
    if (!hinge) continue;
    const toNet=floorToNet(wall,hinge,view);
    if (scope==="city") {
      const toFloor=toNet.inverse();
      bindings.push(...net.map(b=>({...b,chart:coefficients(toFloor.multiply(matrix(b.chart)))})));
    } else {
      bindings.push(...net);
      if (ground) groundChart=toNet.multiply(matrix(ground.chart));
    }
  }
  const visible=new Set(houses.flat().filter(f=>f.visible).map(f=>f.key));
  bindings.sort((a,b)=>Number(b.face===anchor.key)-Number(a.face===anchor.key) ||
    Number(visible.has(b.face))-Number(visible.has(a.face)));
  if (ground && groundChart) bindings.push({face:ground.key,chart:coefficients(groundChart)});
  return bindings;
}

function stickerHouses(scene:Surface[],scope:"house"|"city",anchor:Surface) {
  const houses=new Map<string,Surface[]>();
  for (const f of scene) {
    if (f.part==="ground" || (scope==="house" && f.house!==anchor.house)) continue;
    const group=houses.get(f.house) ?? [];
    group.push(f); houses.set(f.house,group);
  }
  const center=(faces:Surface[])=>faces[0].vertices[0];
  const a=anchor.vertices[0];
  const distance=(faces:Surface[])=>faces.includes(anchor) ? -1 : Math.hypot(center(faces).x-a.x,center(faces).y-a.y);
  return [...houses.values()].sort((a,b)=>distance(a)-distance(b));
}

export function placeSticker(art:Artwork,mode:MappingMode,scope:"city"|"house",includeGround:boolean,
  scene:Surface[],view:Graphic["view"], hit?:{face:Surface;at:Point}):Graphic {
  const ground=includeGround ? scene.find(f=>f.part==="ground") : undefined;
  if (hit?.face.part==="ground" && !ground) hit=undefined;
  const root=hit?.face ?? scene.find(f=>f.visible && f.part!=="ground" && Math.abs(area(f.screen))>1e-6) ?? ground;
  if (!root) throw Error("Выберите видимую стену или крышу для наклейки.");
  let bindings:Binding[];
  if (mode==="anamorphic") {
    const allowed=new Set(scene.filter(f=>f.house===root.house || f===ground).map(f=>f.key));
    bindings=visibleBindings(scene.filter(f=>f.part!=="ground" || includeGround)).filter(b=>scope==="city" || allowed.has(b.face));
  } else {
    bindings=wrapNet(stickerHouses(scene,scope,root),ground,scope,view,root,hit?.at);
  }
  const byKey=new Map(scene.map(f=>[f.key,f]));
  const anchorKey=mode==="wrap" || scope==="house" ? root.key : bindings.find(b=>{
    const f=byKey.get(b.face)!; return f.part!=="ground" && f.visible && Math.abs(area(f.screen))>1e-6;
  })?.face ?? ground?.key;
  const anchor=bindings.find(b=>b.face===anchorKey);
  if (!anchor) throw Error("Выберите видимую стену или крышу для наклейки.");
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for (const binding of bindings) {
    const f=byKey.get(binding.face)!;
    if ((scope==="house" || mode==="wrap") && f!==root) continue;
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
  const center=(scope==="house" || mode==="wrap") && hit
    ? coordinates(matrix(anchor.chart).multiply(matrix(hit.face.screen).inverse()),hit.at)
    : {x:(left+right)/2,y:(top+bottom)/2};
  const width=scope==="city" && mode==="anamorphic" ? Math.max(right-left,(bottom-top)*art.aspect)
    : Math.min(right-left,(bottom-top)*art.aspect)*1.25;
  const hinge=hit && mode==="wrap" ? matrix(root.screen).inverse().transformPoint(hit.at) : undefined;
  return {id:crypto.randomUUID(),mode,scope,ground:!!ground,art,view,bindings,anchor:anchor.face,
    hingeAt:hinge && {x:hinge.x,y:hinge.y},
    x:center.x,y:center.y,width:Math.max(1,width),rotation:0,taper:0};
}

// Rebuild the physical sheet in the placement view, independently of camera
// orbit. Register its anchor rigidly so changing a wall size does not stretch
// the artwork. Old projects retain their saved placement as the reference.
export function resolveDecal(g:Graphic,scene:Surface[]):Graphic {
  if (g.mode==="anamorphic" || (g.mode==="decal" && g.scope==="city")) return g;
  const root=scene.find(f=>f.key===g.anchor) ?? scene.find(f=>f.house===g.anchor.split("/")[0] && f.part==="roof" && f.visible);
  const saved=g.bindings.find(b=>b.face===g.anchor);
  if (!root || !saved) return g;
  const scope=g.scope??"house",ground=g.ground ? scene.find(f=>f.part==="ground") : undefined;
  const at=g.hingeAt ? matrix(root.screen).transformPoint(g.hingeAt) : undefined;
  const net=wrapNet(stickerHouses(scene,scope,root),ground,scope,g.view,root,at);
  const current=net.find(b=>b.face===root.key);
  if (!current) return g;
  const from=matrix(current.chart),to=matrix(saved.chart);
  const angle=(Math.atan2(to.b,to.a)-Math.atan2(from.b,from.a))*180/Math.PI;
  const align=new DOMMatrix().translate(to.e,to.f).rotate(angle).translate(-from.e,-from.f);
  return {...g,anchor:root.key,bindings:partitionWrap(net.map(b=>({...b,chart:coefficients(align.multiply(matrix(b.chart)))})),scene)};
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
    (g.reach===undefined || Number.isSafeInteger(g.reach) && g.reach>=1) &&
    (g.hingeAt===undefined || Number.isFinite(g.hingeAt?.x) && Number.isFinite(g.hingeAt?.y)) &&
    (g.pins===undefined || validPins(g.pins)) &&
    typeof g.art.name === "string" && Number.isFinite(g.art.aspect) && g.art.aspect > 0 &&
    [g.x, g.y, g.width, g.rotation, g.taper, g.view?.angle, g.view?.tilt].every(Number.isFinite) && g.width > 0 && Math.abs(g.taper) <= .85 &&
    g.view.tilt >= .5 && g.view.tilt <= 5 && Array.isArray(g.bindings) && g.bindings.some(b => b.face === g.anchor) &&
    g.bindings.every(b => typeof b.face === "string" && validMatrix(b.chart) && (b.region === undefined || typeof b.region === "string"))) ||
    new Set(value.map(g => g.id)).size !== value.length) throw Error("Некорректные данные графики");
  return value;
}
