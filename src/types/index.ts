export interface District {
  id: string;
  x: number;
  y: number;
  height: number;
  roofStyle: "flat" | "pitched";
  fillColor?: string;
  offset?: { x: number; y: number };
}
