type Vertex = { x: number; y: number; depth: number };
export function depthFace(vertices: Vertex[]) {
  const xs = vertices.map(p => p.x), ys = vertices.map(p => p.y);
  return { vertices, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys),
    bottom: Math.max(...ys), front: Math.max(...vertices.map(p => p.depth)) };
}

// Only the part of a face closer to the camera than the billboard hides it.
export function foregroundPath(x: number, y: number, radius: number, faces: ReturnType<typeof depthFace>[], particleDepth: number) {
  const paths: string[] = [];
  for (const face of faces) {
    if (face.front <= particleDepth || face.left > x + radius || face.right < x - radius ||
        face.top > y + radius || face.bottom < y - radius) continue;
    const clipped: string[] = [];
    let a = face.vertices[face.vertices.length - 1];
    for (const b of face.vertices) {
      if ((a.depth > particleDepth) !== (b.depth > particleDepth)) {
        const t = (particleDepth - a.depth) / (b.depth - a.depth);
        clipped.push([a.x + t*(b.x-a.x), a.y + t*(b.y-a.y)].join(","));
      }
      if (b.depth > particleDepth) clipped.push([b.x,b.y].join(","));
      a = b;
    }
    if (clipped.length >= 3) paths.push("M"+clipped.join("L")+"Z");
  }
  return paths;
}
