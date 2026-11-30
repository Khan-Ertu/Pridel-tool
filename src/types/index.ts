export interface District {
  id: string;
  x: number;
  y: number;
  height: number;
  roofStyle: "flat" | "pitched";
  singleLot?: boolean;
  fillColor?: string;
  offset?: { x: number; y: number };
}
