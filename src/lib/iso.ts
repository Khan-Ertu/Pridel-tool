export const TILE_W = 48;
export const TILE_H = 24;
export const TILE_Z = 40;

export type WorldPoint = { x: number; y: number; z: number };

// Invert the camera on a plane perpendicular to its viewing ray. Depth is
// measured in world units from the plane through (0, 0, altitude).
export function brushPoint(screenX: number, screenY: number, depth: number,
  angle: number, tilt: number, altitude: number): WorldPoint {
  const phi = (angle + 45) * Math.PI / 180;
  const ground = TILE_H / (Math.SQRT2 * tilt), height = verticalScale(tilt);
  const norm = Math.hypot(ground, height);
  const down = (screenY + height * altitude) / norm;
  const forward = (ground * down + height * depth) / norm;
  const right = screenX * Math.SQRT2 / TILE_W;
  return { x: right * Math.cos(phi) + forward * Math.sin(phi),
    y: -right * Math.sin(phi) + forward * Math.cos(phi),
    z: altitude + (ground * depth - height * down) / norm };
}

function verticalScale(tilt: number) {
  return TILE_Z * Math.min(1, Math.max(0, (tilt - 0.5) * 2));
}

export function project(x: number, y: number, z: number, angle: number, tilt: number = 1) {
  const rad = (angle * Math.PI) / 180;
  const rx = x * Math.cos(rad) - y * Math.sin(rad);
  const ry = x * Math.sin(rad) + y * Math.cos(rad);

  const screenX = (rx - ry) * (TILE_W / 2);

  const heightScale = verticalScale(tilt);
  const screenY = (rx + ry) * (TILE_H / 2) / tilt - z * heightScale;
  // The camera axis is perpendicular to screen Y in the (ground distance, height) plane.
  const groundDistance = (rx + ry) / Math.SQRT2;
  const depth = groundDistance * heightScale + z * TILE_H / (Math.SQRT2 * tilt);
  return { x: screenX, y: screenY, depth };
}

export function unproject(screenX: number, screenY: number, angle: number, tilt: number = 1, z = 0) {
  const rad = (angle * Math.PI) / 180;
  const isoX = screenX / (TILE_W / 2);
  const isoY = ((screenY + z * verticalScale(tilt)) / (TILE_H / 2)) * tilt;
  const rx = (isoX + isoY) / 2;
  const ry = (isoY - isoX) / 2;
  const cos = Math.cos(-rad);
  const sin = Math.sin(-rad);
  const x = rx * cos - ry * sin;
  const y = rx * sin + ry * cos;
  return { x, y };
}

export function getDepth(x: number, y: number, z: number, angle: number) {
  const rad = (angle * Math.PI) / 180;
  const rx = x * Math.cos(rad) - y * Math.sin(rad);
  const ry = x * Math.sin(rad) + y * Math.cos(rad);
  return rx + ry + z;
}
