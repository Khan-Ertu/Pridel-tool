import ClipperLib from "clipper-lib";

type Pair=[number,number];

// Return the newly claimed contours, or null when the whole input was free.
export function createSurfaceAtlas() {
  // Snap independently unfolded copies of a common edge to a subpixel grid.
  // Non-zero winding unions the earlier claims, including holes in the floor.
  const precision=100000;
  const taken:{paths:ClipperLib.Paths;bounds:ClipperLib.IntRect}[]=[];
  return (polygons:Pair[][][]):Pair[][]|null=>{
    const paths=polygons.flatMap(p=>p.map((ring,index)=>{
      const path=ring.map(([x,y])=>({X:Math.round(x*precision),Y:Math.round(y*precision)}));
      if (ClipperLib.Clipper.Orientation(path)!==(index===0)) path.reverse();
      return path;
    }));
    const box=ClipperLib.JS.BoundsOfPaths(paths);
    const conflicts=taken.filter(({bounds:b})=>b.right>box.left && b.left<box.right && b.bottom>box.top && b.top<box.bottom);
    taken.push({paths,bounds:box});
    if (!conflicts.length) return null;
    const clip=new ClipperLib.Clipper();
    clip.AddPaths(paths,ClipperLib.PolyType.ptSubject,true);
    for (const other of conflicts) clip.AddPaths(other.paths,ClipperLib.PolyType.ptClip,true);
    const free:ClipperLib.Paths=[];
    clip.Execute(ClipperLib.ClipType.ctDifference,free,ClipperLib.PolyFillType.pftNonZero,ClipperLib.PolyFillType.pftNonZero);
    return free.map(ring=>ring.map(({X,Y})=>[X/precision,Y/precision]));
  };
}
