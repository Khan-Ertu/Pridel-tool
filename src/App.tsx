import { movePin, stickerNodes, unwarp } from "./lib/stickerMesh";
import { layoutBuildings } from "./lib/buildingContacts";
import { orderHouses, frontHouseFace, hiddenByEarlierFace } from "./lib/houseVisibility";
import { foldRange } from "./lib/surfaceGraphics";
import { initialPose, posedSticker } from "./lib/stickerPose";
import { SpatialArtwork } from "./components/SpatialArtwork";
import { freeFootprints, simpleFootprint, streetEnvelope } from "./lib/footprint";
import { useDrawingExport } from "./components/ExportFormat";
import { CityInkControls, cityVariantId } from "./components/CityInkControls";
import { tintIcon } from "./lib/tracePalette";
import { makeRng } from "./lib/rng";
import { surfaceMesh, isConvex, groundSurface, artTransform, placeSticker, chartToScreen, readGraphics, importArtwork, resolveDecal, type Artwork, type Graphic, type MappingMode, type Surface } from "./lib/surfaceGraphics";
import { ArtworkDefs, SurfacePrint, GraphicGizmo, GraphicPanel, stickerMode, stickerCity, type StartGrip, type Grip } from "./components/SurfaceGraphics";
import { depthFace, foregroundPath } from "./lib/occlusion";
import { HexColorInput } from "./components/HexColorInput";
import { InspectorSection, StudioHeader } from "./components/StudioHeader";
import { TraceEditor } from "./components/TraceEditor";
import { emptyTrace, readTrace } from "./lib/iconTrace";
import { touchesIcon } from "./lib/iconPacking";
import { settleFlow } from "./lib/flowContacts";
import { useIconMetrics } from "./lib/iconHull";
import { FlowControls } from "./components/FlowControls";
import { initialFlow, readFlow, obstacle, scatter, type Point, type StrokePoint, type Flow } from "./lib/iconFlow";
import { useState, useRef, useMemo, useEffect, useCallback } from "react";
import { Delaunay } from "d3-delaunay";
import * as PCModule from "polygon-clipping";
import { spatialAtoms } from "./lib/spatialBrush";
import { brushPoint, project, unproject, getDepth } from "./lib/iso";
import { compositionSvg } from "./lib/svgExport";
import type { District } from "./types";

const PC: any = (PCModule as any).default ?? PCModule;
type PCRing = [number, number][];
type PCPoly = PCRing[];
type PCMulti = PCPoly[];

const DEFAULT_COLORS = ["#666666", "#939393", "#E5E5E5", "#FFFFFF", "#E4CBB9", "#A6BFDC", "#AAB095", "#E69F89", "#EBF9A8"];
const isColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

function houseColor(district: District, colors: string[]) {
  if (district.fillColor) return district.fillColor;
  // The random district ID also seeds its palette choice across redraws and saves.
  let hash = 2166136261;
  for (const char of district.id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return colors[(hash >>> 0) % colors.length];
}

const ROOF_HEIGHT = 1.5;
const INITIAL_SIZE = 20;

function shrinkPolygon(poly: [number, number][], amount: number): [number, number][] {
  if (poly.length < 3) return poly;
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  return poly.map(([x, y]) => {
    const dx = x - cx; const dy = y - cy;
    const len = Math.hypot(dx, dy);
    if (len < 0.001) return [cx, cy] as [number, number];
    const t = Math.max(0.05, (len - amount) / len);
    return [cx + dx * t, cy + dy * t] as [number, number];
  });
}

function polygonArea(poly: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]; const [x2, y2] = poly[(i + 1) % poly.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

function ensureCCW(poly: [number, number][]): [number, number][] {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]; const [x2, y2] = poly[(i + 1) % poly.length];
    s += x1 * y2 - x2 * y1;
  }
  return s > 0 ? poly : [...poly].reverse();
}

function isPointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function findInsidePoint(poly: [number, number][]): [number, number] {
  const vx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const vy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  if (isPointInPolygon(vx, vy, poly)) return [vx, vy];

  const minX = Math.min(...poly.map(p => p[0]));
  const maxX = Math.max(...poly.map(p => p[0]));
  const minY = Math.min(...poly.map(p => p[1]));
  const maxY = Math.max(...poly.map(p => p[1]));

  let bestX = vx, bestY = vy, bestD = Infinity;
  const N = 15;
  for (let i = 1; i < N; i++) {
    for (let j = 1; j < N; j++) {
      const x = minX + (maxX - minX) * i / N;
      const y = minY + (maxY - minY) * j / N;
      if (!isPointInPolygon(x, y, poly)) continue;
      const d = Math.hypot(x - vx, y - vy);
      if (d < bestD) { bestD = d; bestX = x; bestY = y; }
    }
  }
  return [bestX, bestY];
}

function getVisibleEdges(poly: [number, number][], angle: number, tilt: number): number[] {
  if (poly.length < 3) return [];
  if (tilt <= 0.55) return [];

  const rad = (angle * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  // Вектор, направленный от сцены к камере (в мировых координатах)
  // Это направление, в котором экранные объекты «приближаются» (двигаются вниз по экрану)
  const camDirX = cosA + sinA;
  const camDirY = cosA - sinA;

  const visible: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];

    // Внешняя нормаль для полигона против часовой стрелки (CCW)
    // (полигон гарантированно CCW — мы применяем ensureCCW перед рендером)
    const nx = ey;
    const ny = -ex;

    // Ребро видимо, если его внешняя нормаль смотрит в сторону камеры
    const dot = nx * camDirX + ny * camDirY;
    if (dot > 0.0001) visible.push(i);
  }

  return visible;
}

function cityVoronoi(sites:District[], gridBounds:number[]) {
  const points = sites.map((d) => [d.x, d.y] as [number, number]);
  if (!points.length) return null;
  try { return Delaunay.from(points).voronoi(gridBounds as [number, number, number, number]); } catch { return null; }
}

function cityLots(districts:District[], sites:District[], voronoi:ReturnType<typeof cityVoronoi>, roadWidth:number, floorUnion:PCMulti|null, reserved:PCRing[]) {
  const result: { district: District; polygon: [number, number][]; pieceIdx: number }[] = [];
  const index=new Map(sites.map((d,i)=>[d.id,i]));
  for (let i = 0; i < districts.length; i++) {
    const district = districts[i];
    if (district.vacant) continue;
    if (district.footprint) {
      result.push(...district.footprint.map(piece => ({...piece,district})));
      continue;
    }
    const cell = voronoi?.cellPolygon(index.get(district.id)!);
    if (!cell || cell.length < 4) continue;
    const cellRing: PCRing = cell.map(([x, y]) => [x, y] as [number, number]);
    let clippedPieces: PCRing[] = [];

    if (floorUnion) {
      try {
        const clipped = PC.intersection([cellRing], floorUnion) as PCMulti;
        if (!clipped || clipped.length === 0) continue;
        for (const piece of clipped) {
          if (!piece || piece.length === 0) continue;
          const outer = piece[0];
          if (outer.length < 4) continue;
          clippedPieces.push(outer.slice(0, -1).map(([x, y]) => [x, y] as [number, number]));
        }
      } catch { clippedPieces = [cellRing.slice(0, -1)]; }
    } else { clippedPieces = [cellRing.slice(0, -1)]; }

    if (districts[i].singleLot && clippedPieces.length > 1) {
      const lot = clippedPieces.find(poly=>isPointInPolygon(districts[i].x,districts[i].y,poly));
      clippedPieces = lot ? [lot] : [clippedPieces.reduce((a,b)=>polygonArea(a)>=polygonArea(b)?a:b)];
    }
    let nextPiece=0;
    clippedPieces.forEach((rawPoly, pidx) => {
      if (rawPoly.length < 3 || polygonArea(rawPoly) < 0.3) return;
      const ccw = ensureCCW(rawPoly);
      let inset = roadWidth / 2 + 0.15;
      let shrunk = shrinkPolygon(ccw, inset);
      // Keep the requested lot visible when a wide street consumes a small cell.
      while (districts[i].singleLot && polygonArea(shrunk) < .15 && inset > .001) {
        inset /= 2;
        shrunk = shrinkPolygon(ccw, inset);
      }
      if (polygonArea(shrunk) < 0.15) return;
      if (reserved.length) {
        for (const polygon of freeFootprints(shrunk,reserved)) if (polygonArea(polygon)>.0001)
          result.push({district,polygon:ensureCCW(polygon),pieceIdx:nextPiece++});
      } else result.push({district,polygon:shrunk,pieceIdx:pidx});
    });
  }
  return result;
}

export default function App() {
  const [camera, setCamera] = useState({ x: 0, y: 150, zoom: 1 });
  const [angle, setAngle] = useState(0);
  const [tilt, setTilt] = useState(1);
  const [districts, setDistricts] = useState<District[]>([]);
  const [floorTiles, setFloorTiles] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (let x = -INITIAL_SIZE/2; x < INITIAL_SIZE/2; x++) {
      for (let y = -INITIAL_SIZE/2; y < INITIAL_SIZE/2; y++) {
        initial.add(`${x},${y}`);
      }
    }
    return initial;
  });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [houseColors, setHouseColors] = useState(DEFAULT_COLORS);
  const [showOutline, setShowOutline] = useState(true);
  const [roadWidth, setRoadWidth] = useState(1.0);
  const [heightVariation, setHeightVariation] = useState(0.5);
  const [houseCount,setHouseCount] = useState("");
  const manualCount = houseCount !== "";
  const countValid = !manualCount || (/^\d+$/.test(houseCount) && Number(houseCount) <= floorTiles.size);
  const [globalHeight, setGlobalHeight] = useState(3);

  // НОВОЕ: состояния для фоновой картинки
  const [bgImage, setBgImage] = useState<string | null>(null);
  const [showBg, setShowBg] = useState(true);
  const [bgOpacity, setBgOpacity] = useState(0.5);
  const [bgWidth, setBgWidth] = useState(20);
  const [bgAspect, setBgAspect] = useState(1);
  const [bgX, setBgX] = useState(0);
  const [bgY, setBgY] = useState(0);

  const [tool, setTool] = useState<"district" | "brush" | "pen" | "select" | "area" | "eraser" | "flowBrush" | "flowPoints" | "graphics">("district");
  const [penPoints,setPenPoints]=useState<PCRing>([]);
  const [penCursor,setPenCursor]=useState<Point|null>(null);
  const [penError,setPenError]=useState("");
  const [graphics,setGraphics] = useState<Graphic[]>([]);
  const [placementAngles,setPlacementAngles]=useState({x:0,y:0,z:0});
  const [includeGround,setIncludeGround] = useState(true);
  const [cityScope,setCityScope] = useState(false);
  const [eraserTarget,setEraserTarget] = useState<"houses"|"icons">("houses");
  const [erasedAtoms,setErasedAtoms] = useState<Set<string>>(()=>new Set());
  const iconGesture = useRef<{pointer: number; last: Point; recorded: boolean} | null>(null);
  const [mappingMode,setMappingMode] = useState<MappingMode>("wrap");
  const [pendingArt,setPendingArt] = useState<Artwork|null>(null);
  const [showStickerMesh,setShowStickerMesh]=useState(false);
  const [graphicId,setGraphicId] = useState("");
  const [graphicError,setGraphicError] = useState("");
  const [backgroundColor,setBackgroundColor]=useState("#C8EAFF");
  const graphicDrag = useRef<{graphic:Graphic; inverse:DOMMatrix; start:DOMPoint; grip:Grip} | null>(null);
  const [cleanView, setCleanView] = useState(false);
  const [traceMode, setTraceMode] = useState(false);
  useEffect(()=>{setPenPoints([]);setPenCursor(null);setPenError("");},[tool,traceMode]);
  const [trace, setTrace] = useState(emptyTrace);
  const [brushWidth, setBrushWidth] = useState(60);
  const [editWidth, setEditWidth] = useState(false);
  const [widthPoint, setWidthPoint] = useState<{ id: string; index: number } | null>(null);
  const [flow, setFlow] = useState(initialFlow);
  const [traceFlow,setTraceFlow] = useState(initialFlow);
  const downloads = useDrawingExport();
  const {hulls:iconHulls,transforms:inkTransforms} = useIconMetrics(flow.icons);
  const cityVariants = useMemo(()=>flow.icons.flatMap(icon=>{
    const override = flow.typeColors?.[icon.id];
    const colors = override ? [override] : flow.palette?.length ? [...new Set(flow.palette)] : [""];
    return colors.map(color=>({id:cityVariantId(icon.id,color),original:icon.src,
      src:color ? tintIcon(icon.src,color) : icon.src}));
  }),[flow.icons,flow.typeColors,flow.palette]);
  function cityInk(id:string, atom:string) {
    return flow.typeColors?.[id] ?? (flow.palette?.length ? makeRng(atom).pick(flow.palette) : "");
  }
  const [activeStroke, setActiveStroke] = useState<string | null>(null);
  const [spatialBrush,setSpatialBrush] = useState(true);
  const [brushDepth,setBrushDepth] = useState(0);
  const depthRef = useRef(0);
  const [brushCursor,setBrushCursor] = useState<Point|null>(null);
  const strokeCursor = useRef<Point|null>(null);
  const brushPointer = useRef<number|null>(null);
  const brushStroke = useRef<string | null>(null);
  const moveHouse = useRef<{ id: string; start: Point; origin: Point } | null>(null);
  const flowTool = tool === "flowBrush" || tool === "flowPoints";
  function finishStroke() {
    setActiveStroke(null);
    brushStroke.current = null; brushPointer.current = null; strokeCursor.current = null;
  }
  useEffect(() => { finishStroke(); setWidthPoint(null); setEditWidth(false); }, [tool]);
  const [areaMode, setAreaMode] = useState<"add" | "subtract">("add");

  const [history, setHistory] = useState<{districts: District[], tiles: Set<string>; flow: Flow; graphics: Graphic[]; erasedAtoms: Set<string>}[]>([]);

  const svgRef = useRef<SVGSVGElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const bgInputRef = useRef<HTMLInputElement>(null); // НОВОЕ

  const [isPanning, setIsPanning] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const rotateStartRef = useRef({ x: 0, y: 0, angle: 0, tilt: 1 });
  
  const [draggingDistrictId, setDraggingDistrictId] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{x: number, y: number} | null>(null);
  const [dragEnd, setDragEnd] = useState<{x: number, y: number} | null>(null);
  const [isPainting, setIsPainting] = useState(false);

  const pushHistory = useCallback(() => {
    setHistory(prev => [...prev.slice(-9), { 
      districts: JSON.parse(JSON.stringify(districts)),
      tiles: new Set(floorTiles), flow, graphics, erasedAtoms
    }]);
  }, [districts, floorTiles, flow, graphics, erasedAtoms]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (traceMode) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        if (tool==="pen" && penPoints.length) {setPenPoints(p=>p.slice(0,-1));setPenError("");return;}
        if (history.length > 0) {
          const prev = history[history.length - 1];
          setDistricts(prev.districts); setFloorTiles(prev.tiles); setFlow(prev.flow); setErasedAtoms(prev.erasedAtoms); setGraphics(prev.graphics); finishStroke();
          setHistory(prevHistory => prevHistory.slice(0, -1));
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [history, traceMode, tool, penPoints.length]);

  const floorUnion = useMemo(() => {
    if (floorTiles.size === 0) return null;
    if (!PC?.union) return null;
    const tilePolys: PCPoly[] = [];
    floorTiles.forEach(t => {
      const [x, y] = t.split(",").map(Number);
      tilePolys.push([[[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]]);
    });
    try {
      let acc: PCMulti = [tilePolys[0]];
      for (let i = 1; i < tilePolys.length; i++) acc = PC.union(acc, tilePolys[i]) as PCMulti;
      return acc;
    } catch { return null; }
  }, [floorTiles]);

  const gridBounds = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    floorTiles.forEach(t => {
      const [x, y] = t.split(",").map(Number);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    });
    if (minX === Infinity) return [-10, -10, 10, 10];
    return [minX - 5, minY - 5, maxX + 5, maxY + 5];
  }, [floorTiles]);

  const generation=districts.find(d=>!d.footprint && d.generation)?.generation;
  const sites=useMemo(()=>districts.filter(d=>!d.drawn && (!generation || !d.footprint || d.generation===generation)),[districts,generation]);
  const reserves=useMemo(()=>{
    const saved=districts.filter(d=>!d.vacant && d.footprint && (d.drawn || d.locked || (generation && d.generation!==generation)));
    const pieces=saved.flatMap(d=>d.footprint!.map(p=>({...p,district:d})));
    return layoutBuildings(pieces,saved).buildings.flatMap(b=>streetEnvelope(b.polygon,roadWidth));
  },[districts,generation,roadWidth]);
  const voronoi = useMemo(() => cityVoronoi(sites, gridBounds), [sites, gridBounds]);
  const lots = useMemo(() => cityLots(districts, sites, voronoi, roadWidth, floorUnion,reserves), [districts,sites,voronoi,roadWidth,floorUnion,reserves]);

  const {buildings,offsets:contactOffsets}=useMemo(()=>layoutBuildings(lots,districts),[lots,districts]);
  function actualOffset(d:District) {
    const shift=contactOffsets.get(d.id);
    return {x:(d.offset?.x??0)+(shift?.x??0),y:(d.offset?.y??0)+(shift?.y??0)};
  }
  function changeFootprint(id:string,patch:Partial<District>) {
    const requested=districts.map(d=>{
      const settled=contactOffsets.has(d.id) ? {...d,offset:actualOffset(d)} : d;
      return d.id===id ? {...settled,...patch} : settled;
    });
    const old=districts.find(d=>d.id===id);
    const start=old && actualOffset(old);
    const motion=patch.offset && start ? {x:patch.offset.x-start.x,y:patch.offset.y-start.y} : undefined;
    const {offsets}=layoutBuildings(lots,requested,id,motion);
    setDistricts(requested.map(d=>{
      const delta=offsets.get(d.id);
      return delta ? {...d,offset:{x:(d.offset?.x??0)+delta.x,y:(d.offset?.y??0)+delta.y}} : d;
    }));
  }
  const meshesForView=useMemo(()=>{
    const models=buildings.map(({district,polygon,pieceIdx})=>({
      district,polygon,key:district.id+"-"+pieceIdx,peak:findInsidePoint(polygon),concave:!isConvex(polygon),
      rise:district.roofStyle==="pitched" ? district.roofRise??ROOF_HEIGHT : 0
    }));
    return (angle:number,tilt:number)=>models.map(({district,polygon,key,peak,rise,concave})=>({
      district,key,concave,depth:getDepth(...peak,0,angle),
      surfaces:surfaceMesh(key,polygon,district.height,peak,rise,getVisibleEdges(polygon,angle,tilt),angle,tilt)
    })).sort((a,b)=>a.depth-b.depth);
  },[buildings]);
  const houseShapes = useMemo(() => {
    return orderHouses(meshesForView(angle,tilt)).map(({district,key,visibilityClip,surfaces,concave})=>{
      const visible = surfaces.filter(face=>face.visible);
      const faces = visible.map(face=>face.vertices.map(({x,y}):[number,number]=>[Math.round(x*1000)/1000,Math.round(y*1000)/1000]));
      const polygons = faces.map(ring => [ring]);
      const silhouette = PC.union(...polygons) as PCMulti;
      const path = silhouette.flatMap(poly => poly.map(ring => "M" + ring.join("L") + "Z")).join(" ");
      return {
        district, key, path, surfaces, visible, depthFaces: visible.map(face=>depthFace(face.vertices)),
        visibilityClip,faceClips:concave ? hiddenByEarlierFace(visible) : undefined,
      };
    });
  }, [meshesForView, angle, tilt]);

  const housesRef = useRef<SVGGElement>(null);
  const ground=useMemo(()=>groundSurface(floorUnion??[],{angle,tilt}),[floorUnion,angle,tilt]);
  const sceneSurfaces=useMemo(()=>{
    const faces=houseShapes.flatMap(h=>h.surfaces);
    return ground ? [ground,...faces] : faces;
  },[houseShapes,ground]);
  const referenceScene=useMemo(()=>{
    const views=new Map<string,Surface[]>();
    return (view:Graphic["view"])=>{
      const key=view.angle+","+view.tilt;
      let faces=views.get(key);
      if (!faces) {
        faces=meshesForView(view.angle,view.tilt).flatMap(h=>h.surfaces);
        faces.unshift(groundSurface(floorUnion??[],view));
        views.set(key,faces);
      }
      return faces;
    };
  },[meshesForView,floorUnion]);
  const wrapCharts=useMemo(()=>{
    const cache=new WeakMap<Graphic["bindings"],Pick<Graphic,"anchor"|"bindings">&{range:number;groundState:string}>();
    return (g:Graphic)=>{
      let sheet=cache.get(g.bindings);
      const range=foldRange(g);
      const groundState=g.anchor==="ground"?[g.x,g.y,g.rotation,g.width,g.taper,g.reach].join(","):"";
      if (!sheet || sheet.range!==range || sheet.groundState!==groundState) {
        const {anchor,bindings}=resolveDecal(g,referenceScene(g.view));
        sheet={anchor,bindings,range,groundState}; cache.set(g.bindings,sheet);
      }
      return {...g,anchor:sheet.anchor,bindings:sheet.bindings};
    };
  },[referenceScene]);
  const surfaceGraphics=useMemo(()=>graphics.map(g=>stickerMode(g)==="wrap" || g.bindings.some(b=>b.face==="ground" && !b.groundCuts)
    ? wrapCharts(g) : g),[graphics,wrapCharts]);
  const selectedGraphic=surfaceGraphics.find(g=>g.id===graphicId);
  function laySticker() {
    if (!selectedGraphic?.pose) return;
    const face=sceneSurfaces.find(f=>f.key===selectedGraphic.pose!.face);
    const rotation=face?posedSticker(selectedGraphic,face,angle,tilt).heading:selectedGraphic.rotation;
    setGraphics(prev=>prev.map(g=>g.id===graphicId?{...g,pose:undefined,rotation}:g));
  }
  const anchorFace=selectedGraphic && sceneSurfaces.filter(f=>f.visible &&
    Math.abs(f.screen[0]*f.screen[3]-f.screen[1]*f.screen[2])>1e-6 &&
    selectedGraphic.bindings.some((b,i)=>b.face===f.key && i<(selectedGraphic.reach??Infinity) && b.region!=="M0 0Z")).sort((a,b)=>
    Number(b.key===selectedGraphic.anchor)-Number(a.key===selectedGraphic.anchor) ||
    Number(a.part==="ground")-Number(b.part==="ground"))[0];
  function chooseArt(art:Artwork|null) {
    setGraphicError(""); setPendingArt(art); setPlacementAngles({x:0,y:0,z:0});
  }
  function selectSticker(g:Graphic) {
    setGraphicId(g.id); setMappingMode(stickerMode(g)); setCityScope(stickerCity(g)); setIncludeGround(!!g.ground);
  }
  function place(art:Artwork,face?:Surface,at?:Point,replace?:Graphic) {
    try {
      if (!cityScope && (!face || (face.part==="ground" && !includeGround) || !at)) throw Error("Выберите стену или крышу здания.");
      const projected=placeSticker(art,mappingMode,cityScope?"city":"house",includeGround,sceneSurfaces,{angle,tilt},
        face && at ? {face,at} : undefined);
      if (!replace && pendingArt===art && Object.values(placementAngles).some(v=>v!==0))
        projected.pose={...initialPose(projected),...placementAngles};
      if (replace) {
        projected.id=replace.id; projected.rotation=replace.rotation; projected.taper=replace.taper;
        projected.pins=replace.pins;
        projected.width=replace.width;
        if (face && at) {
          const binding=projected.bindings.find(b=>b.face===face.key);
          const old=replace.bindings.find(b=>b.face===face.key);
          if (binding && old) {
            const prev=chartToScreen(face,old), next=chartToScreen(face,binding);
            const center=next.inverse().transformPoint(at);
            projected.x=center.x; projected.y=center.y;
            const direction=next.inverse().multiply(prev).rotate(replace.rotation);
            projected.rotation=Math.atan2(direction.b,direction.a)*180/Math.PI;
            if (mappingMode!==stickerMode(replace)) projected.width=replace.width*Math.hypot(direction.a,direction.b);
          }
        }
      }
      pushHistory();
      setGraphics(prev=>replace ? prev.map(g=>g.id===replace.id?projected:g) : [...prev,projected]);
      selectSticker(projected); chooseArt(null);
    } catch (error) { setGraphicError(error instanceof Error ? error.message : "Не удалось разместить наклейку."); }
  }
  function reproject() {
    if (!selectedGraphic) return;
    if (!anchorFace) {
      if (cityScope) place(selectedGraphic.art,undefined,undefined,selectedGraphic);
      else setGraphicError("Поверните город к наклейке или выберите «Разместить ещё» и укажите новую грань.");
      return;
    }
    const binding=selectedGraphic.bindings.find(b=>b.face===anchorFace.key)!;
    const at=chartToScreen(anchorFace,binding).transformPoint({x:selectedGraphic.x,y:selectedGraphic.y});
    place(selectedGraphic.art,anchorFace,at,selectedGraphic);
  }
  async function uploadArt(file:File, face?:Surface, at?:Point) {
    try {
      const art=await importArtwork(file);
      chooseArt(art);
      if (at && cityScope) place(art,face,at);
      else if(face && (face.part!=="ground" || includeGround) && at) place(art,face,at);
    } catch { setGraphicError("Не удалось открыть изображение. Выберите SVG, PNG, JPEG или WebP."); }
  }
  function scenePoint(clientX:number,clientY:number) {
    return new DOMPoint(clientX,clientY).matrixTransform(housesRef.current!.getScreenCTM()!.inverse());
  }
  function surfaceAt(point:Point) {
    // A file can be dropped while house pointer events are disabled for the brush.
    return frontHouseFace(sceneSurfaces,point) ?? ground;
  }
  const startGrip:StartGrip = (e,graphic,chart,grip)=>{
    if(e.button!==0) return;
    const ctm=housesRef.current?.getScreenCTM();
    if(!ctm) return;
    const inverse=DOMMatrix.fromMatrix(ctm).multiply(chart).inverse();
    if(!Number.isFinite(inverse.a)) return;
    e.stopPropagation(); e.preventDefault(); selectSticker(graphic); pushHistory();
    graphicDrag.current={graphic,inverse,start:new DOMPoint(e.clientX,e.clientY).matrixTransform(inverse),grip};
    svgRef.current?.setPointerCapture(e.pointerId);
  };
  function dragGraphic(e:React.PointerEvent) {
    const drag=graphicDrag.current!;
    const {graphic:g,start,inverse,grip}=drag;
    const at=new DOMPoint(e.clientX,e.clientY).matrixTransform(inverse);
    let patch: Partial<Graphic>;
    if(typeof grip==="number") {
      const pins=g.pins??stickerNodes, inverseArt=artTransform(g).inverse();
      const p=unwarp(inverseArt.transformPoint(start),g.taper),q=unwarp(inverseArt.transformPoint(at),g.taper);
      patch={pins:movePin(pins,grip,{x:pins[grip].x+q.x-p.x,y:pins[grip].y+q.y-p.y})};
    } else if(grip==="move") {
      patch={x:g.x+at.x-start.x,y:g.y+at.y-start.y};
      if (!g.pose && stickerMode(g)==="wrap") {
        const point=scenePoint(e.clientX,e.clientY),face=surfaceAt(point);
        if (face && (face.part!=="ground" || g.ground) &&
            (face.part==="ground" || stickerCity(g) || g.anchor==="ground" || face.house===g.anchor.split("/")[0])) {
          const hinge=new DOMMatrix(face.screen).inverse().transformPoint(point);
          const center=new DOMMatrix(face.chart).transformPoint(hinge);
          if(Number.isFinite(center.x) && Number.isFinite(center.y))
            patch={anchor:face.key,groundHouse:face.part==="ground"?(g.groundHouse??g.anchor.split("/")[0]):face.house,bindings:[{face:face.key,chart:face.chart}],view:{angle,tilt},
              hingeAt:{x:hinge.x,y:hinge.y},x:center.x+g.x-start.x,y:center.y+g.y-start.y};
        }
      }
    }
    else if(grip==="scale") {
      const ratio=Math.hypot(at.x-g.x,at.y-g.y)/Math.max(.001,Math.hypot(start.x-g.x,start.y-g.y));
      patch={width:Math.min(Math.max(3000,g.width),Math.max(1,g.width*ratio))};
    } else {
      const delta=Math.atan2(at.y-g.y,at.x-g.x)-Math.atan2(start.y-g.y,start.x-g.x);
      patch={rotation:((g.rotation+delta*180/Math.PI+540)%360)-180};
    }
    setGraphics(prev=>prev.map(item=>item.id===g.id?{...item,...patch}:item));
  }
  const flowRef = useRef<SVGGElement>(null);
  // Route on the plan. A facade may cover a street on screen without occupying it on the ground.
  const lowestAltitude = Math.max(0, flow.altitude - flow.lift - flow.thickness);
  const footprints = useMemo(() => buildings.filter(({district,polygon}) =>
    district.height + (district.roofStyle === "pitched" ? (district.roofRise ?? ROOF_HEIGHT) : 0) >= lowestAltitude
  ).map(({ district, polygon }) => {
    const ring = polygon.map(([x, y]): [number, number] => {
      const p = project(x,y,0,45,.5);
      return [p.x, p.y];
    });
    return obstacle([...ring, ring[0]]);
  }), [buildings, lowestAltitude]);
  const projectedStrokes = useMemo(() => flow.strokes.map(stroke => ({
    ...stroke, points: stroke.points.map(p => ({ ...project(p.x, p.y, stroke.space==="world" ? p.z! + flow.altitude - stroke.frame!.altitude : flow.altitude, angle, tilt), width: p.width })),
  })), [flow.strokes, angle, tilt, flow.altitude]);
  const worldAtoms = useMemo(() => {
    return flow.strokes.flatMap(stroke => {
      if (stroke.space==="world") return spatialAtoms(stroke,flow);
      return scatter({
        ...stroke, points: stroke.points.map(p=>({...project(p.x,p.y,0,45,.5),width:p.width})),
      },flow,footprints).map(atom=>{
        const theta = (atom.angle-atom.adjustment-atom.icon.offset)*Math.PI/180;
        const world = {...unproject(atom.at.x,atom.at.y,45,.5),z:atom.z};
        const ahead = {...unproject(atom.at.x+Math.cos(theta),atom.at.y+Math.sin(theta),45,.5),z:atom.z+atom.slope};
        return {...atom,world,ahead};
      });
    });
  }, [flow, footprints]);
  const depthFaces = useMemo(()=>houseShapes.flatMap(h=>h.depthFaces),[houseShapes]);
  const atoms = useMemo(() => {
    const projected = worldAtoms.map(atom => {
      const {world,ahead} = atom;
      const at = project(world.x,world.y,world.z,angle,tilt);
      let rotation = atom.angle;
      if (atom.icon.orient) {
        const tip = project(ahead.x,ahead.y,ahead.z,angle,tilt);
        rotation = Math.atan2(tip.y-at.y,tip.x-at.x)*180/Math.PI + atom.icon.offset + atom.adjustment;
      }
      return {...atom,at,angle:rotation};
    });
    return settleFlow(projected,iconHulls).map(atom=>({...atom,
      occlusion:foregroundPath(atom.at.x,atom.at.y,atom.size/Math.SQRT2+1,depthFaces,atom.at.depth)}));
  }, [worldAtoms, angle, tilt, depthFaces, iconHulls]);
  function eraseIcons(point:Point) {
    const gesture = iconGesture.current;
    if (!gesture) return;
    const removed:string[] = [];
    atoms.forEach((atom,index)=>{
      if (erasedAtoms.has(atom.id)) return;
      const visibleAt = atom.occlusion.length ? (p:Point)=>{
        const mask = document.getElementById("street-cover-"+index);
        return !Array.from(mask?.querySelectorAll("path") ?? []).some(path=>path.isPointInFill(p));
      } : undefined;
      if (touchesIcon(gesture.last,point,atom,visibleAt,iconHulls.get(atom.icon.src))) removed.push(atom.id);
    });
    gesture.last = point;
    if (!removed.length) return;
    if (!gesture.recorded) { pushHistory(); gesture.recorded=true; }
    setErasedAtoms(prev=>new Set([...prev,...removed]));
  }
  const selectedWidthPoint = widthPoint && projectedStrokes.find(s => s.id === widthPoint.id)?.points[widthPoint.index];
  function changeWidth(width: number) {
    setBrushWidth(width);
    if (!editWidth || !widthPoint || !selectedWidthPoint) return;
    const projected = projectedStrokes.find(s => s.id === widthPoint.id)!;
    setFlow(prev => ({ ...prev, strokes: prev.strokes.map(stroke => stroke.id !== widthPoint.id ? stroke : {
      ...stroke, points: stroke.points.map((p, i) => {
        const q = projected.points[i];
        const distance = Math.hypot(q.x - selectedWidthPoint.x, q.y - selectedWidthPoint.y);
        const weight = Math.max(0, 1 - distance / 80);
        return weight ? { ...p, width: Math.max(8, Math.min(240, (p.width ?? 60) + (width - (selectedWidthPoint.width ?? 60)) * weight)) } : p;
      }),
    }) }));
  }
  function handleExport(mode: "houses" | "flow" | "composition") {
    if (!flowRef.current || !housesRef.current) return;
    const layers = mode === "composition" ? [housesRef.current, flowRef.current] :
      [mode === "houses" ? housesRef.current : flowRef.current];
    void downloads.save(compositionSvg(layers, housesRef.current, atoms.filter(a=>!erasedAtoms.has(a.id)), iconHulls,
      mode === "composition" && cleanView ? backgroundColor : undefined), "pridel-" + mode);
  }
  function addStrokePoint(id: string, point: StrokePoint, minimumDistance: number) {
    setFlow(prev => ({ ...prev, strokes: prev.strokes.map(stroke => {
      if (stroke.id !== id) return stroke;
      const last = stroke.points[stroke.points.length - 1];
      if (Math.hypot(point.x - last.x, point.y - last.y, (point.z??0)-(last.z??0)) < minimumDistance) return stroke;
      return { ...stroke, points: [...stroke.points, { ...point, width: brushWidth }] };
    }) }));
  }

  const handleWheel = (e: React.WheelEvent) => {
    if (tool==="flowBrush" && spatialBrush && !editWidth && (brushStroke.current || e.shiftKey)) {
      const delta = e.deltaY || e.deltaX;
      if (!delta) return;
      const depth = Math.max(-80,Math.min(80,depthRef.current-Math.sign(delta)*.5));
      depthRef.current = depth; setBrushDepth(depth);
      const cursor = strokeCursor.current ?? scenePoint(e.clientX,e.clientY);
      setBrushCursor(cursor);
      if (brushStroke.current) addStrokePoint(brushStroke.current,brushPoint(cursor.x,cursor.y,depth,angle,tilt,flow.altitude),.015);
      return;
    }
    const newZoom = e.deltaY < 0 ? camera.zoom * 1.1 : camera.zoom / 1.1;
    setCamera((prev) => ({ ...prev, zoom: Math.max(0.2, Math.min(newZoom, 4)) }));
  };

const getGridCoords = (e: React.PointerEvent | React.MouseEvent, z = 0) => {
  const svg = svgRef.current;
  if (!svg) return { x: 0, y: 0 };

  // Нативная трансформация SVG автоматически учитывает:
  // - viewBox и его масштабирование
  // - preserveAspectRatio (центрирование + letterboxing)
  // - любые CSS-трансформации на <svg>
  const pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const svgPt = pt.matrixTransform(ctm.inverse());

  // svgPt теперь в координатах viewBox (-500…500), а не в пикселях экрана.
  // Далее отменяем transform самого <g> (translate + scale)
  const worldX = (svgPt.x - camera.x) / camera.zoom;
  const worldY = (svgPt.y - camera.y) / camera.zoom;

  // И переводим из изометрии в координаты сетки
  return unproject(worldX, worldY, angle, tilt, z);
};

  const addHouseAt = (x: number, y: number) => {
    const near=(d:District)=>Math.hypot(d.x-x,d.y-y)<1.2;
    if (districts.some(d=>!d.vacant && near(d))) return;
    setDistricts((prev) => [...prev.filter(d=>!d.vacant || !near(d)), {
      id: `d-${Date.now()}-${Math.random().toString(36).slice(2,5)}`, x, y, height: globalHeight, roofStyle: "pitched"
    }]);
  };

  const handlePointerDown = (e: React.PointerEvent, id?: string) => {
    if (brushPointer.current!==null) return;
    if (e.button === 1) {
      e.preventDefault();
      setIsPanning(true);
      setPanStart({ x: e.clientX - camera.x, y: e.clientY - camera.y });
      return;
    }
    if (e.button === 2) {
      rotateStartRef.current = { x: e.clientX, y: e.clientY, angle, tilt };
      setIsRotating(true);
      return;
    }
    if (e.button === 0) {
      if (tool==="eraser" && eraserTarget==="icons") {
        const at = scenePoint(e.clientX,e.clientY);
        iconGesture.current = {pointer:e.pointerId,last:at,recorded:false};
        svgRef.current?.setPointerCapture(e.pointerId);
        eraseIcons(at);
        return;
      }
      if(tool==="graphics") {
        if (pendingArt) {
          const point=scenePoint(e.clientX,e.clientY);
          place(pendingArt,surfaceAt(point),point);
        }
        return;
      }
      if (flowTool) {
        const viewPt = scenePoint(e.clientX,e.clientY);
        const inSpace = tool==="flowBrush" && spatialBrush;
        const gridPt = inSpace ? brushPoint(viewPt.x,viewPt.y,depthRef.current,angle,tilt,flow.altitude)
          : unproject(viewPt.x,viewPt.y,angle,tilt,flow.altitude);
        if (editWidth) {
          let best = Infinity;
          let nearest: { id: string; index: number; insert: boolean; t:number; point: Point & {width:number} } | null = null;
          for (const stroke of projectedStrokes) {
            for (let i = 0; i < stroke.points.length; i++) {
              const a = stroke.points[i], b = stroke.points[i + 1] ?? a;
              const dx = b.x-a.x, dy = b.y-a.y;
              let t = Math.max(0, Math.min(1, ((viewPt.x-a.x)*dx + (viewPt.y-a.y)*dy) / (dx*dx + dy*dy || 1)));
              if (t*Math.hypot(dx,dy)<5) t=0;
              else if ((1-t)*Math.hypot(dx,dy)<5) t=1;
              const point = { x:a.x+t*dx, y:a.y+t*dy, width:(a.width??60)*(1-t)+(b.width??60)*t };
              const d = Math.hypot(point.x-viewPt.x,point.y-viewPt.y);
              if (d < best) { best=d; nearest={id:stroke.id,index:i+(t>0?1:0),insert:t>0&&t<1,t,point}; }
            }
          }
          if (nearest) {
            const hit = nearest;
            if (hit.insert) {
              const points = [...flow.strokes.find(s=>s.id===hit.id)!.points];
              const a=points[hit.index-1], b=points[hit.index];
              points.splice(hit.index,0,{x:a.x+(b.x-a.x)*hit.t,y:a.y+(b.y-a.y)*hit.t,
                ...(a.z!==undefined && b.z!==undefined ? {z:a.z+(b.z-a.z)*hit.t} : {}),width:hit.point.width});
              setFlow(prev=>({...prev,strokes:prev.strokes.map(s=>s.id===hit.id?{...s,points}:s)}));
            }
            setWidthPoint({id:hit.id,index:hit.index});
          }
          return;
        }
        pushHistory();
        if (tool === "flowPoints" && activeStroke) addStrokePoint(activeStroke, gridPt, .03);
        else {
          const id = crypto.randomUUID();
          setFlow(prev => ({ ...prev, strokes: [...prev.strokes, { id, ...(inSpace ? {space:"world" as const,frame:{angle,tilt,altitude:flow.altitude}} : {}), points: [{ ...gridPt, width: brushWidth }] }] }));
          setActiveStroke(id);
          if (tool === "flowBrush") {
            brushStroke.current = id; brushPointer.current = e.pointerId;
            if (inSpace) { strokeCursor.current=viewPt; setBrushCursor(viewPt); }
            svgRef.current?.setPointerCapture(e.pointerId);
          }
        }
        return;
      }
      const gridPt = getGridCoords(e);
      if (tool==="pen") {
        const first=penPoints[0];
        if (first && penPoints.length>=3) {
          const p=project(...first,0,angle,tilt);
          const screen=new DOMPoint(p.x,p.y).matrixTransform(housesRef.current!.getScreenCTM()!);
          if (Math.hypot(screen.x-e.clientX,screen.y-e.clientY)<10) {extrudePen();return;}
        }
        setPenPoints(prev=>[...prev,[gridPt.x,gridPt.y]]);
        setPenError("");return;
      }
      if (tool === "area") { setDragStart(gridPt); setDragEnd(gridPt); return; }
      if (tool === "district" && !id) { pushHistory(); addHouseAt(gridPt.x, gridPt.y); return; }
      if (tool === "brush" && !id) { pushHistory(); setIsPainting(true); addHouseAt(gridPt.x, gridPt.y); return; }
      if (tool === "eraser") { pushHistory(); setIsPainting(true); eraseHouseAt(e); return; }
      if (id && (tool === "district" || tool === "brush")) { setDraggingDistrictId(id); return; }
      const t = e.target as SVGElement;
      if (t.tagName === "svg" || t.id === "bg-rect") { setIsPanning(true); setPanStart({ x: e.clientX - camera.x, y: e.clientY - camera.y }); }
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (iconGesture.current?.pointer===e.pointerId) { eraseIcons(scenePoint(e.clientX,e.clientY)); return; }
    if (graphicDrag.current) { dragGraphic(e); return; }
    if (isRotating) {
      const r = rotateStartRef.current;
      const dx = e.clientX - r.x;
      const dy = e.clientY - r.y;
      setAngle(r.angle + dx * 0.5);
      setTilt(Math.max(0.5, Math.min(5.0, r.tilt + dy * 0.008)));
      return;
    }
    if (brushPointer.current!==null && brushPointer.current!==e.pointerId) return;
    if (tool==="flowBrush" && spatialBrush && !editWidth && !isPanning) {
      const at=scenePoint(e.clientX,e.clientY);
      setBrushCursor(at);
      if (brushStroke.current) {
        strokeCursor.current=at;
        addStrokePoint(brushStroke.current,brushPoint(at.x,at.y,depthRef.current,angle,tilt,flow.altitude),.06);
        return;
      }
    }
    const gridPt = getGridCoords(e, brushStroke.current ? flow.altitude : 0);
    if (tool==="pen" && !isPanning && penPoints.length) setPenCursor(gridPt);
    if (moveHouse.current) {
      const { id, start, origin } = moveHouse.current;
      changeFootprint(id,{offset:{x:origin.x+gridPt.x-start.x,y:origin.y+gridPt.y-start.y}});
      return;
    }
    if (brushStroke.current) { addStrokePoint(brushStroke.current, gridPt, .15); return; }
    if (dragStart && tool === "area") { setDragEnd(gridPt); return; }
    if (isPainting && tool === "eraser" && eraserTarget==="houses") { eraseHouseAt(e); return; }
    if (isPainting && tool === "brush") { addHouseAt(gridPt.x, gridPt.y); return; }
    if (draggingDistrictId) { setDistricts(prev => prev.map(d => d.id === draggingDistrictId ? { ...d, x: gridPt.x, y: gridPt.y } : d)); return; }
    if (isPanning) { setCamera((prev) => ({ ...prev, x: e.clientX - panStart.x, y: e.clientY - panStart.y })); }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (e.button === 0) {
      if (iconGesture.current?.pointer===e.pointerId) {
        eraseIcons(scenePoint(e.clientX,e.clientY)); iconGesture.current=null;
      }
      graphicDrag.current = null; moveHouse.current = null;
      if (brushStroke.current && brushPointer.current===e.pointerId) {
        const at=scenePoint(e.clientX,e.clientY);
        const end=spatialBrush ? brushPoint(at.x,at.y,depthRef.current,angle,tilt,flow.altitude) : unproject(at.x,at.y,angle,tilt,flow.altitude);
        addStrokePoint(brushStroke.current,end,.015);
        finishStroke();
      }
    }
    if (e.button === 1 || e.button === 0) {
      setIsPanning(false); setDraggingDistrictId(null); setDragStart(null); setDragEnd(null); setIsPainting(false);
    }
    if (e.button === 2) setIsRotating(false);

    if (dragStart && dragEnd && tool === "area") {
      const minX = Math.floor(Math.min(dragStart.x, dragEnd.x));
      const maxX = Math.floor(Math.max(dragStart.x, dragEnd.x));
      const minY = Math.floor(Math.min(dragStart.y, dragEnd.y));
      const maxY = Math.floor(Math.max(dragStart.y, dragEnd.y));
      pushHistory();
      const newTiles = new Set(floorTiles);
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          if (areaMode === "add") newTiles.add(`${x},${y}`); else newTiles.delete(`${x},${y}`);
        }
      }
      setFloorTiles(newTiles);
    }
  };

  function eraseHouseAt(e:React.PointerEvent) {
    const hit = document.elementFromPoint(e.clientX,e.clientY)?.closest("[data-house], [data-marker]");
    const id = hit?.getAttribute("data-house") ?? hit?.getAttribute("data-marker");
    if (id) removeHouse(id);
  }

  function removeHouse(id:string) {
    // Keep the Voronoi site as an empty lot so that deleting one building
    // cannot annex its land to a neighbour. Settle outstanding contact shifts.
    setDistricts(prev=>prev.map(d=>{
      const settled=contactOffsets.has(d.id)?{...d,offset:actualOffset(d)}:d;
      return d.id===id?{...settled,vacant:true,locked:false}:settled;
    }));
    const owned=(g:Graphic)=>!stickerCity(g) && g.anchor.split("/")[0].replace(/-\d+$/,"")===id;
    setGraphics(prev=>prev.filter(g=>!owned(g)));
    if (selectedId===id) setSelectedId(null);
  }

  const handleDeleteDistrict = (e: React.MouseEvent, id: string) => {
    e.preventDefault(); e.stopPropagation();
    if (!districts.some(d => d.id === id)) return;
    pushHistory();
    removeHouse(id);
  };

  function extrudePen() {
    if (!simpleFootprint(penPoints)) {
      setPenError("Замкните контур из трёх или более точек без самопересечений.");
      return;
    }
    const polygon=ensureCCW(penPoints), [x,y]=findInsidePoint(polygon);
    const id=crypto.randomUUID();
    pushHistory();
    setDistricts(prev=>[...prev,{id,x,y,height:globalHeight,roofStyle:"flat",drawn:true,footprint:[{pieceIdx:0,polygon}]}]);
    setSelectedId(id);setTool("select");
  }

  function toggleLock(district:District) {
    const footprint=lots.filter(l=>l.district.id===district.id).map(({pieceIdx,polygon})=>({pieceIdx,polygon}));
    if (!footprint.length) return;
    pushHistory();
    setDistricts(prev=>prev.map(d=>d.id===district.id ?
      {...d,footprint,offset:actualOffset(d),locked:!d.locked} : d));
  }

  const generateRandomCity = () => {
    pushHistory();
    const tilesArray = Array.from(floorTiles);
    for (let i = tilesArray.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [tilesArray[i], tilesArray[j]] = [tilesArray[j], tilesArray[i]];
    }
    const pinned=districts.filter(d=>d.locked);
    const reserved=buildings.filter(b=>b.district.locked).flatMap(b=>streetEnvelope(b.polygon,roadWidth));
    const newDistricts: District[] = [...pinned];
    const targetCount = manualCount ? Number(houseCount) : Math.min(25, Math.floor(tilesArray.length / 3));
    const minDist = 1.2;
    const deferred:string[] = [];
    const addDistrict = (px:number,py:number) => {
      newDistricts.push({ id: crypto.randomUUID(), x:px, y:py, height:1+Math.random()*(2+heightVariation*8),
        roofStyle:Math.random()>.3 ? "pitched" : "flat", ...(manualCount ? {singleLot:true} : {}) });
    };
    for (const t of tilesArray) {
      if (newDistricts.length >= targetCount) break;
      const [tx, ty] = t.split(",").map(Number);
      const px = tx + 0.5, py = ty + 0.5;
      if (reserved.some(poly=>isPointInPolygon(px,py,poly))) continue;
      if (newDistricts.some(d => Math.hypot(d.x - px, d.y - py) < minDist)) {
        if (manualCount) deferred.push(t);
        continue;
      }
      addDistrict(px,py);
    }
    for (const t of deferred) {
      if (newDistricts.length >= targetCount) break;
      const [x,y] = t.split(",").map(Number);
      addDistrict(x+.5,y+.5);
    }
    regenerateAroundPinned(newDistricts.slice(pinned.length),pinned);
  };

  function regenerateAroundPinned(generated:District[],pinned:District[]) {
    if (!pinned.length) {setDistricts(generated);return;}
    const generation=crypto.randomUUID();
    setDistricts([...pinned.map(d=>contactOffsets.has(d.id)?{...d,offset:actualOffset(d)}:d),...generated.map(d=>({...d,generation}))]);
  }

  const applyGlobalHeight = () => { pushHistory(); setDistricts(prev => prev.map(d => ({ ...d, height: globalHeight }))); };
  const applyGlobalRoof = (style: "flat" | "pitched") => { pushHistory(); setDistricts(prev => prev.map(d => ({ ...d, roofStyle: style }))); };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return; pushHistory();
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const size = 24; const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d')!; ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        const newDistricts: District[] = [];
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const i = (y * size + x) * 4;
            if ((0.299 * data[i] + 0.587 * data[i+1] + 0.114 * data[i+2]) < 128) {
              const px = x - size/2 + 0.5, py = y - size/2 + 0.5;
              if (!floorTiles.has(`${Math.floor(px)},${Math.floor(py)}`)) continue;
              newDistricts.push({ id: `img-${Date.now()}-${x}-${y}`, x: px, y: py, height: 2 + Math.random() * 4, roofStyle: "pitched" });
            }
          }
        }
        const reserved=buildings.filter(b=>b.district.locked).flatMap(b=>streetEnvelope(b.polygon,roadWidth));
        regenerateAroundPinned(newDistricts.filter(d=>!reserved.some(poly=>isPointInPolygon(d.x,d.y,poly))),
          districts.filter(d=>d.locked));
      };
      img.src = ev.target?.result as string;
    };
    reader.readAsDataURL(file); e.target.value = "";
  };

  // НОВОЕ: загрузка фоновой картинки
  const handleBgUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target?.result as string;
      const img = new Image();
      img.onload = () => {
        setBgImage(dataUrl);
        setBgAspect(img.width / img.height);
        setShowBg(true);
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const saveProject = () => {
    const data = { houseCount:manualCount && countValid ? Number(houseCount) : null, erasedAtoms:[...erasedAtoms], graphics, cleanView, backgroundColor, trace, traceMode, traceFlow, flow, angle, tilt, camera, districts, houseColors, showOutline, roadWidth, heightVariation, tiles: Array.from(floorTiles) };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = "pridel-city.json"; link.click(); URL.revokeObjectURL(url);
  };

  const loadProject = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target?.result as string);
        if (Array.isArray(data.districts) && !data.districts.every((d:District)=>
          d && (d.footprint===undefined ? !d.drawn && !d.locked : Array.isArray(d.footprint) &&
            d.footprint.length>0 && d.footprint.every(p=>p && Number.isSafeInteger(p.pieceIdx) && simpleFootprint(p.polygon))))) {
          throw Error("Некорректный контур здания");
        }
        setPenPoints([]);setPenError("");
        const restoredFlow = readFlow(data.flow);
        const restoredTraceFlow = readFlow(data.traceFlow ?? {...restoredFlow,strokes:[]});
        const restoredTrace = readTrace(data.trace);
        const restoredGraphics=readGraphics(data.graphics);
        const hidden:unknown = data.erasedAtoms ?? [];
        if (!Array.isArray(hidden) || !hidden.every(id=>typeof id==="string")) throw Error("Некорректный ластик");
        setErasedAtoms(new Set(hidden));
        setHouseCount(Number.isSafeInteger(data.houseCount) && data.houseCount>=0 ? String(data.houseCount) : "");
        setGraphics(restoredGraphics);if (restoredGraphics.length) selectSticker(restoredGraphics[restoredGraphics.length-1]); else setGraphicId("");chooseArt(null);
        setBackgroundColor(isColor(data.backgroundColor)?data.backgroundColor:"#C8EAFF"); setCleanView(data.cleanView === true); setTraceFlow(restoredTraceFlow); setTrace(restoredTrace); setTraceMode(data.traceMode === true);
        pushHistory();
        finishStroke();
        setFlow({ ...restoredFlow, strokes: restoredFlow.strokes.map(stroke => stroke.space !== "screen" ? stroke : {
          ...stroke, space: undefined, points: stroke.points.map(p => ({
            ...unproject(p.x, p.y, Number.isFinite(data.angle) ? data.angle : angle, Number.isFinite(data.tilt) ? data.tilt : tilt), width: p.width,
          })),
        }) });
        if (Number.isFinite(data.angle)) setAngle(data.angle);
        if (Number.isFinite(data.tilt)) setTilt(Math.min(5, Math.max(.5, data.tilt)));
        if (Number.isFinite(data.camera?.x) && Number.isFinite(data.camera?.y) && data.camera.zoom > 0)
          setCamera(data.camera);
        if (Array.isArray(data.districts)) {
          setDistricts(data.districts.map(({ colorOverride, ...d }: District & { colorOverride?: { top?: string } }) => ({
            ...d, depthScale:Number.isFinite(d.depthScale) ? Math.min(3,Math.max(.2,d.depthScale!)) : undefined,
            roofRise:Number.isFinite(d.roofRise) ? Math.min(12,Math.max(.05,d.roofRise!)) : undefined,
            widthScale:d.widthScale && Number.isFinite(d.widthScale) ? Math.min(3,Math.max(.2,d.widthScale)) : undefined, fillColor: d.fillColor ?? colorOverride?.top,
          })));
        }
        const colors = Array.isArray(data.houseColors) ? data.houseColors.filter(isColor) : [];
        setHouseColors(colors.length ? colors : isColor(data.palette?.top) ? [data.palette.top] : DEFAULT_COLORS);
        setShowOutline(data.showOutline !== false);
        if (data.roadWidth) setRoadWidth(data.roadWidth);
        if (data.heightVariation) setHeightVariation(data.heightVariation);
        if (data.tiles) setFloorTiles(new Set(data.tiles));
      } catch { alert("Ошибка формата"); }
    };
    reader.readAsText(file); e.target.value = "";
  };

  if (traceMode) return <TraceEditor flow={traceFlow} setFlow={setTraceFlow} trace={trace} setTrace={setTrace}
    back={() => setTraceMode(false)} save={saveProject} load={loadProject} />;
  const nib = tool==="flowBrush" && spatialBrush && !editWidth && brushCursor
    ? brushPoint(brushCursor.x,brushCursor.y,brushDepth,angle,tilt,flow.altitude) : null;
  const nibFloor = nib && project(nib.x,nib.y,0,angle,tilt);
  const selectedDistrict = districts.find((d) => !d.vacant && d.id === selectedId);

  return (
    <div className="city-editor">
      <aside className="studio-panel">
        <StudioHeader trace={false} switchMode={()=>{ finishStroke(); setTraceMode(true); }}/>
        <section className="tool-section"><h4>Инструменты</h4><div className="tool-grid">
          {([["district","Дом"],["pen","Перо · контур дома"],["brush","Кисть домов"],["select","Выбор"],["eraser","Ластик"],
            ["flowBrush","Кисть иконок"],["flowPoints","Поток по точкам"],["area","Поле"],["graphics","Графика на зданиях"]] as const).map(([key,label])=>
              <button key={key} aria-pressed={tool===key} onClick={()=>setTool(key)}>{label}</button>)}
        </div></section>
        {tool==="pen" && <section className="flow-controls"><h4>Контур основания</h4>
          <p>Поставьте вершины на поле. Замкните контур щелчком по первой точке или вытяните стены кнопкой ниже.</p>
          <label className="flow-range">Высота стен <output>{globalHeight}</output>
            <input aria-label="Высота вытягивания" type="range" min=".5" max="15" step=".1" value={globalHeight} onChange={e=>setGlobalHeight(+e.target.value)}/></label>
          <button disabled={penPoints.length<3} onClick={extrudePen}>Вытянуть стены</button>
          <button disabled={!penPoints.length} onClick={()=>{setPenPoints(p=>p.slice(0,-1));setPenError("");}}>Убрать точку</button>
          {penError && <p role="alert">{penError}</p>}
        </section>}
        {tool==="flowBrush" && <section className="flow-controls"><h4>Кисть иконок</h4>
          <div className="tool-grid">
            <button aria-pressed={spatialBrush} onClick={()=>{finishStroke();setSpatialBrush(true)}}>В пространстве</button>
            <button aria-pressed={!spatialBrush} onClick={()=>{finishStroke();setSpatialBrush(false)}}>По улицам</button>
          </div>
          {spatialBrush && <><label className="flow-range">Глубина кисти <output>{brushDepth.toFixed(1)}</output>
            <input type="range" min="-80" max="80" step=".5" value={brushDepth}
              onChange={e=>{depthRef.current=Number(e.target.value);setBrushDepth(depthRef.current)}}/>
          </label><p>Ведите мышью, удерживая левую кнопку. Колесо во время мазка меняет глубину: вверх — к зрителю, вниз — от зрителя. До мазка используйте Shift + колесо.</p></>}
        </section>}
        {tool==="eraser" && <section className="flow-controls"><h4>Что стирать</h4><div className="tool-grid">
          <button aria-pressed={eraserTarget==="houses"} onClick={()=>setEraserTarget("houses")}>Дома</button>
          <button aria-pressed={eraserTarget==="icons"} onClick={()=>setEraserTarget("icons")}>Иконки потока</button>
        </div></section>}
        {tool==="graphics" && <GraphicPanel placementAngles={placementAngles} setPlacementAngles={setPlacementAngles} lay={laySticker} showMesh={showStickerMesh} setShowMesh={setShowStickerMesh} cityScope={cityScope} setCityScope={setCityScope} includeGround={includeGround} setIncludeGround={setIncludeGround} reproject={reproject} applyCity={art=>place(art)} hasHouses={!!houseShapes.length} mode={mappingMode} setMode={setMappingMode} pending={pendingArt} choose={chooseArt}
          upload={uploadArt} error={graphicError} graphics={graphics} selected={selectedGraphic} undoStart={pushHistory}
          select={id=>{const g=graphics.find(v=>v.id===id); if(g) selectSticker(g); chooseArt(null)}} edit={patch=>setGraphics(prev=>prev.map(g=>g.id===graphicId?{...g,...patch}:g))}
          remove={()=>{pushHistory();setGraphics(prev=>prev.filter(g=>g.id!==graphicId));setGraphicId("")}}
          restore={()=>{if(selectedGraphic){setAngle(selectedGraphic.view.angle);setTilt(selectedGraphic.view.tilt)}}} />}
        <section className="flow-controls" aria-label="Параметры атомов">
          <h4>Атомы потока</h4>
          <label className="flow-range">Размер всех иконок <output>{(flow.size/14).toFixed(2)}×</output>
            <input type="range" min="4" max="64" step=".14" value={flow.size}
              onChange={e=>{const size=Number(e.target.value);setFlow(prev=>({...prev,size}));}}/>
          </label>
          <details open={flowTool}><summary>Положение в пространстве</summary>
            {([["altitude","Высота над улицей",20],["lift","Подъёмы и спуски",10],["thickness","Вертикальный разброс",6]] as const).map(([key,label,max])=>
              <label key={key} className="flow-range">{label} <output>{flow[key].toFixed(1)}</output>
                <input type="range" min="0" max={max} step=".05" value={flow[key]}
                  onChange={e=>{const value=Number(e.target.value);setFlow(prev=>({...prev,[key]:value}));}}/>
              </label>)}
          </details>
        </section>
        <label style={{display:"block",marginBottom:12}}><input type="checkbox" checked={cleanView} onChange={e=>setCleanView(e.target.checked)}/> Цветной фон композиции</label>
        <HexColorInput label="Цвет фона" value={backgroundColor} onChange={color=>{setBackgroundColor(color);setCleanView(true)}}/>
        {flowTool && <section className="flow-controls">
          <label><input type="checkbox" checked={editWidth} onChange={e=>{
            finishStroke(); setWidthPoint(null); setEditWidth(e.target.checked);
          }}/> Править ширину готового потока</label>
          {editWidth && <p>Щёлкните по участку траектории и измените его ширину.</p>}
          <label>{editWidth ? "Ширина участка" : "Ширина кисти"} · {Math.round(selectedWidthPoint?.width ?? brushWidth)}
            <input type="range" min="8" max="240" disabled={editWidth && !selectedWidthPoint}
              value={selectedWidthPoint?.width ?? brushWidth} onChange={e=>changeWidth(+e.target.value)}/></label>
        </section>}
        {flowTool && <FlowControls flow={flow} setFlow={setFlow} pointsMode={tool === "flowPoints"}
          allEditor={<CityInkControls flow={flow} setFlow={setFlow}/>}
          typeEditor={icon=><CityInkControls flow={flow} setFlow={setFlow} icon={icon}/>}
          previewSrc={icon=>cityVariants.find(v=>v.id===cityVariantId(icon.id,cityInk(icon.id,icon.id)))?.src ?? icon.src}
          active={!!activeStroke} finish={finishStroke} />}
        {tool === "area" && (
          <div style={{ marginBottom: 16, padding: 12, background: "#fff3e0", borderRadius: 4 }}>
             <h4 style={{ margin: "0 0 8px 0", fontSize: 12 }}>Размер поля</h4>
             <div style={{ display: "flex", gap: 8 }}>
               <button aria-pressed={areaMode==="add"} onClick={() => setAreaMode("add")} style={{ flex: 1, padding: 6, background: areaMode === "add" ? "#ffb74d" : "#fff", border: "1px solid #ccc" }}>Добавить</button>
               <button aria-pressed={areaMode==="subtract"} onClick={() => setAreaMode("subtract")} style={{ flex: 1, padding: 6, background: areaMode === "subtract" ? "#ffb74d" : "#fff", border: "1px solid #ccc" }}>Вычесть</button>
             </div>
          </div>
        )}

        {selectedDistrict && tool === "select" && (
          <div style={{ marginBottom: 16, padding: 12, background: "#fff9c4", borderRadius: 4 }}>
            <h4 style={{ margin: "0 0 8px 0", fontSize: 12 }}>Выбранное здание</h4>
            <button onClick={()=>{pushHistory();removeHouse(selectedDistrict.id)}}>Удалить дом, оставить участок</button>
            <label><input type="checkbox" checked={!!selectedDistrict.locked} onChange={()=>toggleLock(selectedDistrict)}/> Закрепить при генерации</label>
            {([["widthScale","X · Ширина",.2,3,.05],["depthScale","Y · Глубина",.2,3,.05],
              ["height","Z · Высота стен",.5,15,.1],["roofRise","Высота скатной крыши",.05,12,.05]] as const).map(([key,label,min,max,step])=>{
              if (key==="roofRise" && selectedDistrict.roofStyle!=="pitched") return null;
              const value=selectedDistrict[key] ?? (key==="roofRise" ? ROOF_HEIGHT : 1);
              return <label key={key} className="flow-range">{label} <output>{+value.toFixed(2)}{key.endsWith("Scale")?"×":""}</output>
                <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
                  onPointerDown={pushHistory} onKeyDown={e=>{if(!e.repeat) pushHistory()}}
                  onChange={e=>{
                    const patch={[key]:Number(e.target.value)};
                    if (key==="widthScale" || key==="depthScale") changeFootprint(selectedDistrict.id,patch);
                    else setDistricts(prev=>prev.map(d=>d.id===selectedDistrict.id ? {...d,...patch} : d));
                  }}/>
              </label>;
            })}
            <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
               <button aria-pressed={selectedDistrict.roofStyle==="flat"} onClick={() => setDistricts(prev => prev.map(d => d.id === selectedDistrict.id ? {...d, roofStyle: "flat"} : d))} style={{ flex: 1, padding: 6, background: selectedDistrict.roofStyle === "flat" ? "#f4d03f" : "#eee", border: "1px solid #ccc", fontSize: 11 }}>Плоская</button>
               <button aria-pressed={selectedDistrict.roofStyle==="pitched"} onClick={() => setDistricts(prev => prev.map(d => d.id === selectedDistrict.id ? {...d, roofStyle: "pitched"} : d))} style={{ flex: 1, padding: 6, background: selectedDistrict.roofStyle === "pitched" ? "#f4d03f" : "#eee", border: "1px solid #ccc", fontSize: 11 }}>Скатная</button>
            </div>

            <HexColorInput label="Цвет дома" value={houseColor(selectedDistrict, houseColors)}
              onChange={fillColor => setDistricts(prev => prev.map(d => d.id === selectedDistrict.id ? { ...d, fillColor } : d))} />
            <button disabled={!selectedDistrict.fillColor} onClick={() =>
              setDistricts(prev => prev.map(d => d.id === selectedDistrict.id ? { ...d, fillColor: undefined } : d))
            }>Вернуть цвет из палитры</button>
          </div>
        )}

        <InspectorSection title="Камера" expanded>

          <label style={{ display: "block", marginBottom: 8, fontSize: 12 }}>
            <div>Наклон: {tilt.toFixed(2)}</div>
            <input type="range" min="0.5" max="5.0" step="0.1" value={tilt} onChange={(e) => setTilt(Number(e.target.value))} style={{ width: "100%" }} />
          </label>
          <button onClick={() => { setTilt(0.5); setAngle(45); }} style={{ width: "100%", padding: 6, background: "#2196f3", color: "#fff", border: "none", cursor: "pointer", fontSize: 12 }}>
            Вид строго сверху (90°)
          </button>
          <p style={{ margin: "4px 0 0 0", fontSize: 10, color: "#666" }}>Зажми ПКМ и веди мышью, чтобы вращать камеру.</p>
        </InspectorSection>

        {/* НОВОЕ: Блок "Фон / Подложка" */}
        <InspectorSection title="Подложка">

          <input type="file" accept="image/*" ref={bgInputRef} onChange={handleBgUpload} style={{ display: "none" }} />
          
          <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
            <button onClick={() => bgInputRef.current?.click()} style={{ flex: 1, padding: 6, background: "#e1bee7", border: "1px solid #ce93d8", cursor: "pointer", fontSize: 11 }}>
              {bgImage ? "Заменить" : "Загрузить"}
            </button>
            {bgImage && (
              <>
                <button onClick={() => setShowBg(!showBg)} style={{ flex: 1, padding: 6, background: showBg ? "#ce93d8" : "#eee", border: "1px solid #ccc", cursor: "pointer", fontSize: 11 }}>
                  {showBg ? "Скрыть" : "Показать"}
                </button>
                <button onClick={() => setBgImage(null)} style={{ padding: "6px 8px", background: "#ffcdd2", border: "1px solid #ef9a9a", cursor: "pointer", fontSize: 11, fontWeight: "bold" }} title="Удалить">
                  ×
                </button>
              </>
            )}
          </div>

          {bgImage && (
            <>
              <label style={{ display: "block", marginBottom: 6, fontSize: 11 }}>
                <div>Прозрачность: {(bgOpacity * 100).toFixed(0)}%</div>
                <input type="range" min="0.1" max="1" step="0.05" value={bgOpacity} onChange={(e) => setBgOpacity(Number(e.target.value))} style={{ width: "100%" }} />
              </label>
              <label style={{ display: "block", marginBottom: 6, fontSize: 11 }}>
                <div>Размер: {bgWidth.toFixed(1)}</div>
                <input type="range" min="5" max="60" step="1" value={bgWidth} onChange={(e) => setBgWidth(Number(e.target.value))} style={{ width: "100%" }} />
              </label>
              <label style={{ display: "block", marginBottom: 6, fontSize: 11 }}>
                <div>Сдвиг X: {bgX.toFixed(1)}</div>
                <input type="range" min="-30" max="30" step="0.5" value={bgX} onChange={(e) => setBgX(Number(e.target.value))} style={{ width: "100%" }} />
              </label>
              <label style={{ display: "block", marginBottom: 0, fontSize: 11 }}>
                <div>Сдвиг Y: {bgY.toFixed(1)}</div>
                <input type="range" min="-30" max="30" step="0.5" value={bgY} onChange={(e) => setBgY(Number(e.target.value))} style={{ width: "100%" }} />
              </label>
            </>
          )}
        </InspectorSection>

        <InspectorSection title="Высота и крыши">

          <label style={{ display: "block", marginBottom: 8, fontSize: 12 }}>
            <div>Высота всех: {globalHeight.toFixed(1)}</div>
            <div style={{ display: "flex", gap: 4 }}>
              <input type="range" min="0.5" max="15" step="0.1" value={globalHeight} onChange={(e) => setGlobalHeight(Number(e.target.value))} style={{ flex: 1 }} />
              <button onClick={applyGlobalHeight} style={{ padding: "2px 8px", background: "#e91e63", color: "#fff", border: "none", cursor: "pointer", fontSize: 11 }}>ОК</button>
            </div>
          </label>
          <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
            <button onClick={() => applyGlobalRoof("flat")} style={{ flex: 1, padding: 6, background: "#eee", border: "1px solid #ccc", fontSize: 11 }}>Все плоские</button>
            <button onClick={() => applyGlobalRoof("pitched")} style={{ flex: 1, padding: 6, background: "#eee", border: "1px solid #ccc", fontSize: 11 }}>Все скатные</button>
          </div>
        </InspectorSection>

        <InspectorSection title="Генерация" expanded>

          <label style={{ display: "block", marginBottom: 8, fontSize: 12 }}>
            <div>Разброс высот: {heightVariation.toFixed(2)}</div>
            <input type="range" min="0.1" max="1" step="0.05" value={heightVariation} onChange={(e) => setHeightVariation(Number(e.target.value))} style={{ width: "100%" }} />
          </label>
          <label className="house-count">Количество домов
            <input type="text" inputMode="numeric" placeholder="Авто" value={houseCount} aria-invalid={!countValid}
              onChange={e=>setHouseCount(e.target.value.trim())}/>
          </label>
          {!countValid && <p role="alert">Введите целое число от 0 до {floorTiles.size} или оставьте поле пустым.</p>}
          <button disabled={!countValid} onClick={generateRandomCity} style={{ width: "100%", padding: 8, background: "#27ae60", color: "#fff", border: "none", cursor: "pointer", fontWeight: "bold" }}>
            Случайный город
          </button>
        </InspectorSection>

        <InspectorSection title="Улицы">

          <label style={{ display: "block", marginBottom: 8, fontSize: 12 }}>
            <div>Ширина улиц: {roadWidth.toFixed(1)}</div>
            <input type="range" min="0.2" max="3" step="0.1" value={roadWidth} onChange={(e) => setRoadWidth(Number(e.target.value))} style={{ width: "100%" }} />
          </label>
        </InspectorSection>

        <div style={{ marginBottom: 16 }}>
          <h4 style={{ margin: "0 0 8px 0", fontSize: 12, color: "#888" }}>Палитра домов · {houseColors.length}</h4>
          <div className="house-swatches">
            {houseColors.map((color, i) => (
              <div className="house-swatch" key={i}>
                <HexColorInput label={`Цвет ${i+1}`} value={color} onChange={v=>setHouseColors(previous=>previous.map((c,index)=>index===i?v:c))}/>
                <button aria-label={`Удалить цвет ${i + 1}`} disabled={houseColors.length === 1}
                  onClick={() => setHouseColors(previous => previous.filter((_, index) => index !== i))}>×</button>
              </div>
            ))}
            <button className="add-swatch" aria-label="Добавить цвет"
              onClick={() => setHouseColors(previous => [...previous, "#B8F878"])}>+</button>
          </div>
          <label><input type="checkbox" checked={showOutline} onChange={e => setShowOutline(e.target.checked)} /> Внешняя обводка</label>
        </div>

        <InspectorSection title="Файлы и экспорт" expanded><div className="file-actions">
          <button onClick={() => imgInputRef.current?.click()} style={{ padding: 8, background: "#e1bee7", border: "1px solid #ce93d8", cursor: "pointer" }}>Импорт из фото (силуэт)</button>
          <input type="file" accept="image/*" ref={imgInputRef} onChange={handleImageUpload} style={{ display: "none" }} />
          <button onClick={saveProject} style={{ padding: 8, background: "#e8f5e9", border: "1px solid #a5d6a7", cursor: "pointer" }}>Сохранить (JSON)</button>
          <button onClick={() => fileInputRef.current?.click()} style={{ padding: 8, background: "#fff3e0", border: "1px solid #ffcc80", cursor: "pointer" }}>Загрузить (JSON)</button>
          <input type="file" accept=".json" ref={fileInputRef} onChange={loadProject} style={{ display: "none" }} />
          <button onClick={() => { pushHistory(); setDistricts([]); }} style={{ padding: 8, background: "#ffebee", border: "1px solid #ef9a9a", cursor: "pointer" }}>Очистить дома</button>
          {downloads.picker}
          <button disabled={downloads.busy || flow.icons.some(i=>!iconHulls.has(i.src))} onClick={() => handleExport("composition")}>Скачать {downloads.label} · Вся композиция</button>
          <button disabled={downloads.busy || flow.icons.some(i=>!iconHulls.has(i.src))} onClick={() => handleExport("houses")}>Скачать {downloads.label} · Дома</button>
          <button disabled={downloads.busy || flow.icons.some(i=>!iconHulls.has(i.src))} onClick={() => handleExport("flow")}>Скачать {downloads.label} · Поток иконок</button>
        </div></InspectorSection>
      </aside>

      <main 
        style={{ flex: 1, position: "relative", cursor: isPanning ? "grabbing" : isRotating ? "move" : (tool === "area" || tool === "district" || tool === "brush" || tool === "eraser") ? "crosshair" : "default" }} 
        onWheel={handleWheel}
      >
        <svg
          className={cleanView ? "composition-view" : undefined}
          ref={svgRef}
          data-placing={tool==="graphics" && pendingArt ? mappingMode : undefined}
          viewBox="-500 -500 1000 1000"
          style={{ background:cleanView ? backgroundColor : undefined, width: "100%", height: "100%", userSelect: "none", touchAction: "none" }}
          onPointerDown={(e) => handlePointerDown(e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={e => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) { setBrushCursor(null);setPenCursor(null); handlePointerUp(e); } }}
          onDragOver={e=>{if(e.dataTransfer.types.includes("Files"))e.preventDefault()}}
          onDrop={e=>{
            e.preventDefault();
            const file=e.dataTransfer.files[0]; if(!file) return;
            setTool("graphics");
            const at=scenePoint(e.clientX,e.clientY);
            void uploadArt(file,surfaceAt(at),at);
          }}
          onLostPointerCapture={e=>{
            if(e.target!==e.currentTarget) return;
            if(iconGesture.current?.pointer===e.pointerId) iconGesture.current=null;
            if(brushPointer.current===e.pointerId) finishStroke();
          }}
          onPointerCancel={() => { iconGesture.current=null; graphicDrag.current=null; moveHouse.current = null; finishStroke(); setIsPainting(false); }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <defs>
            <clipPath id="floor-clip">
              {Array.from(floorTiles).map(t => {
                const [x, y] = t.split(",").map(Number);
                const pts = [project(x, y, 0, angle, tilt), project(x+1, y, 0, angle, tilt), project(x+1, y+1, 0, angle, tilt), project(x, y+1, 0, angle, tilt)];
                return <polygon key={`clip-${t}`} points={pts.map(p => `${p.x},${p.y}`).join(" ")} />;
              })}
            </clipPath>
          </defs>

          <rect id="bg-rect" x="-1000" y="-1000" width="2000" height="2000" fill={cleanView ? backgroundColor : "#f8f8f8"} />

          <g transform={`translate(${camera.x}, ${camera.y}) scale(${camera.zoom})`}>
            
            <g className="ui-no-export">
              {Array.from(floorTiles).map(tileStr => {
                const [x, y] = tileStr.split(",").map(Number);
                const pts = [project(x, y, 0, angle, tilt), project(x+1, y, 0, angle, tilt), project(x+1, y+1, 0, angle, tilt), project(x, y+1, 0, angle, tilt)];
                return (
                  <polygon key={`tile-${tileStr}`} points={pts.map(p => `${p.x},${p.y}`).join(" ")} fill="#e0e0e0" stroke="#ccc" strokeWidth={1} />
                );
              })}
            </g>

            {dragStart && dragEnd && tool === "area" && (
              <polygon
                points={[
                  {x: Math.floor(Math.min(dragStart.x, dragEnd.x)), y: Math.floor(Math.min(dragStart.y, dragEnd.y))},
                  {x: Math.floor(Math.max(dragStart.x, dragEnd.x)) + 1, y: Math.floor(Math.min(dragStart.y, dragEnd.y))},
                  {x: Math.floor(Math.max(dragStart.x, dragEnd.x)) + 1, y: Math.floor(Math.max(dragStart.y, dragEnd.y)) + 1},
                  {x: Math.floor(Math.min(dragStart.x, dragEnd.x)), y: Math.floor(Math.max(dragStart.y, dragEnd.y)) + 1}
                ].map(p => {
                  const proj = project(p.x, p.y, 0, angle, tilt); return `${proj.x},${proj.y}`;
                }).join(" ")}
                fill={areaMode === "add" ? "#81c784" : "#e57373"} fillOpacity={0.4} stroke={areaMode === "add" ? "#2e7d32" : "#c62828"} strokeWidth={2}
                style={{ pointerEvents: "none" }}
              />
            )}

{(voronoi || reserves.length>0) && (
  <g className="ui-no-export" clipPath="url(#floor-clip)" style={{ pointerEvents: "none" }}>
                {voronoi && sites.map((_, i) => {
                  const cell = voronoi.cellPolygon(i);
                  if (!cell) return null;
                  const str = cell.map((p: any) => { const pt = project(p[0], p[1], 0, angle, tilt); return `${pt.x},${pt.y}`; }).join(" ");
                  return (
                    <g key={`road-${i}`}>
                      <polygon points={str} fill="#dcedc8" fillOpacity={0.3} />
                      <polygon points={str} fill="none" stroke="#95a5a6" strokeWidth={roadWidth * 24} strokeLinejoin="miter" strokeMiterlimit={10} />
                    </g>
                  );
                })}
                {reserves.map((ring,i)=><polygon key={"reserved-road-"+i} fill="#95a5a6" points={ring.map(([x,y])=>{
                  const p=project(x,y,0,angle,tilt);return p.x+","+p.y;
                }).join(" ")}/> )}
              </g>
            )}

            {/* НОВОЕ: картинка фона на полу */}
            {showBg && bgImage && (() => {
              const w = bgWidth;
              const h = bgWidth / bgAspect;
              const x0 = bgX - w / 2;
              const y0 = bgY - h / 2;
              const p0 = project(x0, y0, 0, angle, tilt);
              const p1 = project(x0 + w, y0, 0, angle, tilt);
              const p3 = project(x0, y0 + h, 0, angle, tilt);
              const a = (p1.x - p0.x) / w;
              const b = (p1.y - p0.y) / w;
              const c = (p3.x - p0.x) / h;
              const d = (p3.y - p0.y) / h;
              return (
<image
  className="ui-no-export"
  href={bgImage}
  x="0" y="0" width={w} height={h}
  transform={`matrix(${a} ${b} ${c} ${d} ${p0.x} ${p0.y})`}
  opacity={bgOpacity}
  style={{ pointerEvents: "none" }}
/>
              );
            })()}

            <g ref={housesRef} id="houses">
            <ArtworkDefs graphics={graphics}/>
            {ground && <g data-surface={ground.key}><SurfacePrint face={ground} graphics={surfaceGraphics} frameId={tool==="graphics" && !showStickerMesh && !pendingArt ? graphicId : undefined} meshId={tool==="graphics" && showStickerMesh && !pendingArt ? graphicId : undefined} start={tool==="graphics" && !pendingArt ? startGrip : undefined}/></g>}
            {houseShapes.map(({ district, key, visible, path, visibilityClip,faceClips }, index) => {
              const fill = houseColor(district, houseColors);
              const clipId = "house-visibility-"+index;
              return (
                <g key={key} data-house={district.id} fill={fill}
                  clipPath={visibilityClip ? "url(#"+clipId+")" : undefined}
                  style={{ pointerEvents: tool === "district" || tool === "brush" ? "none" : "auto" }}
                  onPointerDown={event => {
                    if (tool !== "select" || event.button !== 0) return;
                    event.stopPropagation();
                    pushHistory(); setSelectedId(district.id);
                    moveHouse.current = { id: district.id, start: getGridCoords(event), origin: actualOffset(district) };
                    svgRef.current?.setPointerCapture(event.pointerId);
                  }}
                  onClick={event => {
                    event.stopPropagation();
                    if (tool === "select") setSelectedId(district.id);
                  }}>
                  {visibilityClip && <defs><clipPath id={clipId}><path d={visibilityClip} clipRule="nonzero"/></clipPath></defs>}
                  {visible.map((face,i)=><g key={face.key} data-surface={face.key}
                    clipPath={faceClips?.has(face.key)?"url(#"+clipId+"-f"+i+")":undefined}>
                    {faceClips?.has(face.key) && <defs><clipPath id={clipId+"-f"+i}><path d={faceClips.get(face.key)}/></clipPath></defs>}
                    <polygon data-part={face.part} points={face.vertices.map(p=>p.x+","+p.y).join(" ")} fill={fill} stroke="none" shapeRendering="crispEdges" />
                    <SurfacePrint face={face} graphics={surfaceGraphics} frameId={tool==="graphics" && !showStickerMesh && !pendingArt ? graphicId : undefined} meshId={tool==="graphics" && showStickerMesh && !pendingArt ? graphicId : undefined} start={tool==="graphics" && !pendingArt ? startGrip : undefined}/>
                  </g>)}
                  <path data-part="outline" d={path} fill="none" stroke={showOutline ? "#1A1A1A" : "none"}
                    strokeWidth={1.5} strokeLinejoin="miter" strokeMiterlimit={10} pointerEvents="none" />
                  {tool === "select" && selectedId === district.id &&
                    <path className="ui-no-export" d={path} fill="none" stroke="#D59600" strokeWidth={3} pointerEvents="none" />}
                </g>
              );
            })}
            <SpatialArtwork zoom={camera.zoom} graphics={surfaceGraphics} scene={sceneSurfaces} angle={angle} tilt={tilt} showMesh={showStickerMesh}
              selected={tool==="graphics" && !pendingArt?graphicId:undefined} start={tool==="graphics" && !pendingArt?startGrip:undefined}
              begin={pushHistory} edit={(id,angles)=>setGraphics(prev=>prev.map(g=>g.id===id && selectedGraphic?{...g,pose:{...(g.pose??initialPose(selectedGraphic)),...angles}}:g))}/>
            </g>

            <g ref={flowRef} id="icon-flow" pointerEvents="none">
              <defs>{cityVariants.map(v => <image key={v.id} id={v.id} href={v.src} transform={inkTransforms.get(v.original)}
                x={-.5} y={-.5} width={1} height={1} preserveAspectRatio="xMidYMid meet" />)}</defs>
              {atoms.map(({ id, at, size, angle: rotation, icon, occlusion }, i) => erasedAtoms.has(id) ? null : <g key={id} data-atom={id}>
                {!!occlusion.length && <mask id={"street-cover-"+i} maskUnits="userSpaceOnUse"
                  x={at.x-size} y={at.y-size} width={2*size} height={2*size}>
                  <rect x={at.x-size} y={at.y-size} width={2*size} height={2*size} fill="white"/>
                  {occlusion.map((path,j)=><path key={j} d={path} fill="black" stroke="black" strokeWidth={showOutline?1:0}/>)}
                </mask>}
                <g mask={occlusion.length ? "url(#street-cover-"+i+")" : undefined}><use href={"#"+cityVariantId(icon.id,cityInk(icon.id,id))}
                transform={`translate(${at.x} ${at.y}) rotate(${rotation}) scale(${size})`} /></g></g>)}
            </g>
            {tool==="graphics" && !showStickerMesh && selectedGraphic && !selectedGraphic.pose && stickerMode(selectedGraphic)==="anamorphic" && !pendingArt && anchorFace &&
              <GraphicGizmo graphic={selectedGraphic} face={anchorFace} start={startGrip} />}
            <g className="ui-no-export">
              {brushCursor && nibFloor && <g pointerEvents="none" stroke="#38734e" fill="none">
                <line x1={brushCursor.x} y1={brushCursor.y} x2={nibFloor.x} y2={nibFloor.y} strokeDasharray="3 4"/>
                <circle cx={nibFloor.x} cy={nibFloor.y} r={3}/><circle cx={brushCursor.x} cy={brushCursor.y} r={5}/>
              </g>}
              {tool==="pen" && <g pointerEvents="none" stroke="#3153b6">
                {penCursor && penPoints.length>0 && <polyline fill="none" strokeDasharray="3 3" points={
                  [penPoints[penPoints.length-1],[penCursor.x,penCursor.y]].map(([x,y])=>{const p=project(x,y,0,angle,tilt);return p.x+","+p.y;}).join(" ")}/>}
                <polygon points={penPoints.map(([x,y])=>{const p=project(x,y,0,angle,tilt);return p.x+","+p.y;}).join(" ")}
                  fill="#3153b6" fillOpacity={.12} strokeDasharray="5 3"/>
                {penPoints.map(([x,y],i)=>{const p=project(x,y,0,angle,tilt);
                  return <circle key={i} cx={p.x} cy={p.y} r={i===0?6:4} fill={i===0?"#3153b6":"white"}/>;})}
              </g>}
              {editWidth && selectedWidthPoint && <circle cx={selectedWidthPoint.x} cy={selectedWidthPoint.y} r={5} fill="white" stroke="#38734e" pointerEvents="none"/>}
              {tool === "flowPoints" && projectedStrokes.find(s => s.id === activeStroke)?.points.map((p, i) => {
                return <circle key={i} cx={p.x} cy={p.y} r={4} fill="white" stroke="#38734e" pointerEvents="none" />;
              })}
              {!flowTool && tool!=="graphics" && tool!=="pen" && !(tool==="eraser" && eraserTarget==="icons") && districts.filter(d=>!d.footprint && !d.vacant).map((d) => {
                const proj = project(d.x, d.y, 0, angle, tilt);
                return (
                  <g
                    key={`marker-${d.id}`}
                    data-marker={d.id}
                    onPointerDown={(e) => {
                      if (tool === "district" || tool === "brush") {
                        e.stopPropagation();
                        handlePointerDown(e, d.id);
                      }
                    }}
                    onContextMenu={(e) => handleDeleteDistrict(e, d.id)}
                    style={{ cursor: "grab", pointerEvents: tool==="select" ? "none" : "auto" }}
                  >
                    <circle cx={proj.x} cy={proj.y} r={10} fill="transparent" />
                    <circle cx={proj.x} cy={proj.y} r={5} fill="#fff" stroke="#e74c3c" strokeWidth={2} />
                  </g>
                );
              })}
            </g>
          </g>
        </svg>
      </main>
    </div>
  );
}
