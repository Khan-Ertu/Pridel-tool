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
  footprint?: {pieceIdx:number; polygon:[number,number][]}[];
  locked?: boolean;
  drawn?: boolean;
  generation?: string;
  vacant?: boolean;
  fillColor?: string;
  offset?: { x: number; y: number };
}
