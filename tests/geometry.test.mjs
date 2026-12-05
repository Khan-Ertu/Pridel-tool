import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import polygonClipping from "polygon-clipping";

// Load the same TypeScript geometry modules as the editor, without a DOM.
const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false } });
after(() => vite.close());
const { layoutBuildings } = await vite.ssrLoadModule("/src/lib/buildingContacts.ts");
const { createSurfaceAtlas } = await vite.ssrLoadModule("/src/lib/surfaceAtlas.ts");
const { stickerNodes, movePin, validPins } = await vite.ssrLoadModule("/src/lib/stickerMesh.ts");

const rect = (x, y, w, h) => [[x,y], [x+w,y], [x+w,y+h], [x,y+h]];
const area = ring => Math.abs(ring.reduce((sum, p, i) => {
  const q = ring[(i+1) % ring.length];
  return sum + p[0]*q[1] - p[1]*q[0];
}, 0)) / 2;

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
