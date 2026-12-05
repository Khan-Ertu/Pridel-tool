export interface District {
  id: string;
  x: number;
  y: number;
  height: number;
  roofStyle: "flat" | "pitched";
  depthScale?: number;
  roofRise?: number;
  widthScale?: number;
  singleLot?: boolean;
  fillColor?: string;
  offset?: { x: number; y: number };
}
