type Vertex = { x: number; y: number; groundY: number };
export function depthFace(vertices: Vertex[]) {
  const xs = vertices.map(p => p.x), ys = vertices.map(p => p.y);
  return { vertices, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys),
    bottom: Math.max(...ys), front: Math.max(...vertices.map(p => p.groundY)) };
}

// Slice each potentially overlapping face at the billboard's position on the street.
export function foregroundPath(x: number, y: number, radius: number, faces: ReturnType<typeof depthFace>[]) {
  const paths: string[] = [];
  for (const face of faces) {
    if (face.front <= y || face.left > x + radius || face.right < x - radius ||
        face.top > y + radius || face.bottom < y - radius) continue;
    const clipped: string[] = [];
    let a = face.vertices[face.vertices.length - 1];
    for (const b of face.vertices) {
      if ((a.groundY > y) !== (b.groundY > y)) {
        const t = (y - a.groundY) / (b.groundY - a.groundY);
        clipped.push([a.x + t*(b.x-a.x), a.y + t*(b.y-a.y)].join(","));
      }
      if (b.groundY > y) clipped.push([b.x,b.y].join(","));
      a = b;
    }
    if (clipped.length >= 3) paths.push("M"+clipped.join("L")+"Z");
  }
  return paths;
}
