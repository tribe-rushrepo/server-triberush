export interface SavedBlueprintRoofAgeItem {
  dx: number;
  dy: number;
  roofAgeMs: number;
}

export interface CompletedBuildingStructure {
  id: number;
  ownerId: string;
  tribeId: string | null;
  enclosedTileKeys: string[];
  wallIds: number[];
  doorIds: number[];
  hp: number;
  maxHp: number;
  lastDamagedAt: number;
  isTownhall: boolean;
  townhallPillarId: number | null;
  cx: number;
  cy: number;
  roofAgeMs?: number;
}
