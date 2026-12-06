import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import polygonClipping from "polygon-clipping";

// Load the same TypeScript geometry modules as the editor, without a DOM.
const vite = await createServer({ configFile: false, cacheDir: "node_modules/.vite-geometry-tests",
  server: { middlewareMode: true, hmr: false } });
after(() => vite.close());
const { layoutBuildings } = await vite.ssrLoadModule("/src/lib/buildingContacts.ts");
const { createSurfaceAtlas } = await vite.ssrLoadModule("/src/lib/surfaceAtlas.ts");
const { stickerNodes, movePin, validPins } = await vite.ssrLoadModule("/src/lib/stickerMesh.ts");
const { orderHouses,frontHouseFace,visibleSticker } = await vite.ssrLoadModule("/src/lib/houseVisibility.ts");
const { rotateWorld, turnOnAxis } = await vite.ssrLoadModule("/src/lib/stickerPose.ts");
const { surfaceMesh,groundSurface } = await vite.ssrLoadModule("/src/lib/surfaceGraphics.ts");
const { simpleFootprint,freeFootprints,streetEnvelope } = await vite.ssrLoadModule("/src/lib/footprint.ts");
const { drapeBindings } = await vite.ssrLoadModule("/src/lib/drapeSheet.ts");
const { initialFlow, readFlow, scatter } = await vite.ssrLoadModule("/src/lib/iconFlow.ts");

test("flow icon frequency changes the seeded mix and survives a project round trip", () => {
  const flow = initialFlow();
  flow.icons = flow.icons.slice(0,3);
  const stroke = {id:"frequency", points:[{x:0,y:0},{x:6000,y:0}]};
  const original = scatter(stroke,flow,[]);
  flow.icons = flow.icons.map((icon,i)=>({...icon,frequency:[0,1,3][i]}));
  const weighted = scatter(stroke,readFlow(JSON.parse(JSON.stringify(flow))),[]);
  assert.deepEqual(weighted.map(a=>a.at),original.map(a=>a.at));
  assert.ok(weighted.every(a=>a.icon.frequency>0));
  const share = weighted.filter(a=>a.icon.frequency===3).length / weighted.length;
  assert.ok(Math.abs(share-.75)<.04);
  for (const icon of flow.icons) icon.frequency=0;
  assert.deepEqual(scatter(stroke,flow,[]),[]);
});

const rect = (x, y, w, h) => [[x,y], [x+w,y], [x+w,y+h], [x,y+h]];
const area = ring => Math.abs(ring.reduce((sum, p, i) => {
  const q = ring[(i+1) % ring.length];
  return sum + p[0]*q[1] - p[1]*q[0];
}, 0)) / 2;

test("a long facade occludes by its depth at the overlap, in both camera directions", () => {
  const planA=[[-8,-7],[8,9],[8,11],[-8,-5]],planB=rect(6,2,2,2);
  for (const angle of [-45,135]) {
    function house(key,plan) {
      const yaw=(angle+45)*Math.PI/180;
      const edges=plan.flatMap((p,i)=>{
        const q=plan[(i+1)%plan.length];
        return (q[1]-p[1])*Math.sin(yaw)-(q[0]-p[0])*Math.cos(yaw)>1e-8 ? [i] : [];
      });
      return {key,surfaces:surfaceMesh(key,plan,6,plan[0],0,edges,angle,1)};
    }
    const a=house("A",planA), b=house("B",planB);
    const expected=angle===-45 ? ["B","A"] : ["A","B"];
    for (const input of [[a,b],[b,a]]) assert.deepEqual(orderHouses(input).map(h=>h.key),expected);
    let samples=0;
    for (let x=-300;x<300;x+=6) for (let y=-360;y<200;y+=19) {
      const p={x,y};
      if (!frontHouseFace(a.surfaces,p) || !frontHouseFace(b.surfaces,p)) continue;
      assert.equal(frontHouseFace([...a.surfaces,...b.surfaces],p).house,expected[1]);
      samples++;
    }
    assert.ok(samples>10);
  }
});

test("a pen can enclose a concave lot, and generation excludes a pinned island", () => {
  assert.equal(simpleFootprint([[0,0],[5,0],[5,1],[1,1],[1,5],[0,5]]),true);
  assert.equal(simpleFootprint([[0,0],[3,3],[3,0],[0,3]]),false);
  const island=rect(2,2,2,2), free=freeFootprints(rect(0,0,8,8),[island]);
  assert.ok(Math.abs(free.reduce((sum,p)=>sum+area(p),0)-60)<1e-10);
  for (const polygon of free) {
    assert.ok(simpleFootprint(polygon));
    assert.deepEqual(polygonClipping.intersection([polygon],[island]),[]);
  }
});

test("the sheet pays the full wall height before its overhang reaches the ground", () => {
  const view={angle:0,tilt:1}, faces=surfaceMesh("A",rect(-2,-2,4,4),3,[0,0],0,[1,2],0,1);
  const roof=faces.at(-1), ground=groundSurface([],view);
  const at={x:0,y:-120};
  const sheet=drapeBindings([faces],ground,roof,at,512);
  const all=[...faces,ground];
  function materialAt(faceName,local) {
    const face=sheet.find(b=>b.face===faceName);
    const patch=face.patches.find(p=>p.polygon.every(([x,y],i)=>{
      const [u,v]=p.polygon[(i+1)%p.polygon.length];
      return (u-x)*(local[1]-y)-(v-y)*(local[0]-x)>=-1e-8;
    }));
    assert.ok(patch,"uncovered "+faceName);
    const [a,b,c,d,e,f]=patch.chart;
    return [a*local[0]+c*local[1]+e,b*local[0]+d*local[1]+f];
  }
  for(const binding of sheet) for(const patch of binding.patches) {
    const original=all.find(f=>f.key===binding.face).chart;
    for (const [x,y] of [[1,0],[0,1],[1,1]]) {
      const length=m=>Math.hypot(m[0]*x+m[2]*y,m[1]*x+m[3]*y);
      assert.ok(Math.abs(length(original)-length(patch.chart))<1e-6);
    }
  }
  const floor=materialAt("ground",[.2,3]);
  assert.ok(Math.abs(floor[0]-6.4)<1e-6 && Math.abs(floor[1]-192)<1e-6);
  assert.ok(!drapeBindings([faces],undefined,roof,at).some(b=>b.face==="ground"));
});

test("one city sheet crosses two roofs and returns to the street at its accumulated length", () => {
  const ground=groundSurface([],{angle:0,tilt:1});
  const blocks=[0,4].map(x=>surfaceMesh(String(x),rect(x,-1,2,2),2,[x+1,0],0,[1,2],0,1));
  const sheet=drapeBindings(blocks,ground,ground,{x:(-3-.2)*24,y:(-3+.2)*12},1024,true);
  for(const [name,x,climbed] of [["0/roof",1,2],["ground",3,4],["4/roof",5,6],["ground",7,8]]) {
    const binding=sheet.find(b=>b.face===name);
    const point=name==="ground"?[x,.2]:[-.1,.6]; // roof frame uses corners 0,1,2
    const found=binding?.patches.some(({chart:[a,b,c,d,e,f],polygon})=>{
      const [u,v]=point;
      return polygon.every(([s,t],i)=>{
        const [p,q]=polygon[(i+1)%polygon.length];
        return (p-s)*(v-t)-(q-t)*(u-s)>=-1e-8;
      }) && Math.abs(a*u+c*v+e-(x+climbed)*32)<1e-4 && Math.abs(b*u+d*v+f-.2*32)<1e-4;
    });
    assert.ok(found,"missing material at "+name+" x="+x);
  }
});

test("world rotation preserves length and a wall covers only the part behind it", () => {
  for (const axis of ["x","y","z"]) {
    const vector=[2,3,5],rotated=rotateWorld(vector,{x:0,y:0,z:0,[axis]:90});
    assert.ok(Math.abs(Math.hypot(...rotated)-Math.hypot(...vector))<1e-10);
    assert.ok(Math.abs(rotated["xyz".indexOf(axis)]-vector["xyz".indexOf(axis)])<1e-10);
    assert.notDeepEqual(rotated,vector);
    const initial={x:22,y:-34,z:17};
    const expected=rotateWorld(rotateWorld(vector,initial),{x:0,y:0,z:0,[axis]:38});
    const composed=rotateWorld(vector,turnOnAxis(initial,axis,38));
    assert.ok(composed.every((value,i)=>Math.abs(value-expected[i])<1e-10));
  }
  const face=fn=>({visible:true,vertices:rect(0,0,10,10).map(([x,y])=>({x,y,depth:fn(x)}))});
  const rings=visibleSticker(face(x=>x-5),[face(()=>0)]);
  assert.equal(rings.length,1);
  assert.ok(Math.abs(area(rings[0])-50)<.02);
  assert.ok(rings[0].every(([x])=>x>=4.998));
});

test("resizing preserves the edited house and separates a chain of neighbouring walls", () => {
  const lots = Array.from({length: 16}, (_, i) => ({
    pieceIdx: 0, district: {id: String(i)}, polygon: rect(2.1*(i%4), 2.1*Math.floor(i/4), 2, 2)
  }));
  for (const edited of lots) {
    const districts = lots.map(lot => lot === edited ? {...lot.district, widthScale: 3, depthScale: 2} : lot.district);
    const {buildings, offsets} = layoutBuildings(lots, districts, edited.district.id);
    assert.ok(offsets.size > 0 && !offsets.has(edited.district.id));
    const grown = buildings.find(b => b.district.id === edited.district.id);
    assert.ok(Math.abs(area(grown.polygon) - 24) < 1e-8);
    for (const [i,a] of buildings.entries()) for (const b of buildings.slice(0,i))
      assert.deepEqual(polygonClipping.intersection([a.polygon],[b.polygon]), []);
  }
});

test("walls use the concave footprint and reserve the path of a fast drag", () => {
  const lots = [{district:{id:"a"},pieceIdx:0,polygon:[[0,0],[4,0],[4,1],[1,1],[1,4],[0,4]]},
    {district:{id:"b"},pieceIdx:0,polygon:rect(1.2,1.2,1,1)}];
  assert.equal(layoutBuildings(lots,lots.map(l=>l.district)).offsets.size,0);
  lots[0].polygon = rect(-4,1.2,2,2);
  const districts = [{id:"a",offset:{x:12,y:0}},lots[1].district];
  assert.ok(layoutBuildings(lots,districts,"a",{x:12,y:0}).offsets.has("b"));
});

test("closed corners and disconnected buildings cannot claim the same ink twice", () => {
  const claim = createSurfaceAtlas();
  const first = rect(0,0,10,10), hole = rect(2,2,2,2);
  assert.equal(claim([[first,hole]]), null);
  const throughHole = claim([[first]]);
  assert.equal(throughHole.length,1);
  assert.equal(area(throughHole[0]),4);
  const extra = claim([[rect(5,0,10,10)]]);
  assert.equal(area(extra[0]),50);
  assert.deepEqual(claim([[rect(1,1,13,8)]]),[]);
});

test("a dragged pin stops before a triangle turns inside out", () => {
  const pins = movePin(stickerNodes,12,{x:1,y:.7});
  assert.ok(validPins(pins));
  assert.notDeepEqual(pins[12],stickerNodes[12]);
  assert.ok(pins[12].x < .5);
  for (const [i,p] of stickerNodes.entries()) if (i !== 12) assert.deepEqual(pins[i],p);
});

test("reserved streets follow concave pen lots and change width", () => {
  const lot=[[0,0],[6,0],[6,2],[2,2],[2,6],[0,6]];
  for(const width of [.2,1,3]) {
    const envelope=streetEnvelope(lot,width);
    assert.equal(envelope[0].length,lot.length);
    assert.ok(envelope[0].some(([x,y])=>x===-width && y===-width));
    const corner=freeFootprints(rect(-5,-5,5,5),envelope);
    assert.equal(corner.length,1);
    assert.equal(corner[0].length,6);
    assert.ok(corner[0].some(([x,y])=>x===-width && y===-width));
    const plots=freeFootprints(rect(-6,-6,20,20),envelope);
    const strip=rect(2,2,.99*width,4);
    for(const plot of plots) assert.deepEqual(polygonClipping.intersection([plot],[strip]),[]);
    assert.equal(Math.max(...envelope[0].map(p=>p[0])),6+width);
  }
});

test("open ground has a single continuous chart beyond the field", () => {
  const floor=groundSurface([],{angle:23,tilt:1});
  assert.deepEqual(drapeBindings([],floor,floor,{x:9000,y:-8000}),[{face:"ground",chart:floor.chart}]);
});
