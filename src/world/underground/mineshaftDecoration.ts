import type {
  MineshaftBeamSegment,
  MineshaftRailSegment,
  MineshaftWebSpot
} from './mineshaftGenerator.js';

export type MineshaftWallSide = 'n' | 's' | 'w' | 'e';
export type MineshaftPropKind = 'crate' | 'ore_crate' | 'barrel' | 'plank_stack';
export type MineshaftMinecartVariant = 'coal' | 'iron' | 'derailed';

export interface MineshaftTorchSpot {
  readonly x: number;
  readonly y: number;
  readonly wallSide: MineshaftWallSide;
}

export interface MineshaftCrateProp {
  readonly x: number;
  readonly y: number;
  readonly kind?: MineshaftPropKind;
  readonly angle?: number;
}

export interface MineshaftMinecartProp {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly variant: MineshaftMinecartVariant;
  readonly radius: number;
}

export interface PopulateMineshaftDecorationsInput {
  readonly cols: number;
  readonly rows: number;
  readonly tileSize: number;
  readonly grid: readonly number[];
  readonly depthMap: readonly number[];
  readonly entryCol: number;
  readonly entryRow: number;
  readonly spawnX: number;
  readonly spawnY: number;
  readonly exitX: number;
  readonly exitY: number;
  readonly rawRails: readonly MineshaftRailSegment[];
  readonly rawBeams: readonly MineshaftBeamSegment[];
  readonly chestPositions: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly rockPositions: ReadonlyArray<{ readonly x: number; readonly y: number; readonly radius: number }>;
  readonly rng: () => number;
}

export interface PopulatedMineshaftDecorations {
  readonly rails: MineshaftRailSegment[];
  readonly beams: MineshaftBeamSegment[];
  readonly torches: MineshaftTorchSpot[];
  readonly webs: MineshaftWebSpot[];
  readonly crates: MineshaftCrateProp[];
  readonly minecarts: MineshaftMinecartProp[];
}

const WALL_PRIORITY: readonly MineshaftWallSide[] = ['n', 'w', 'e', 's'];
const PROP_KINDS: readonly MineshaftPropKind[] = ['crate', 'ore_crate', 'barrel', 'plank_stack'];
const CART_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5], [0.38, 0.5], [0.62, 0.5], [0.5, 0.38], [0.5, 0.62], [0.36, 0.36], [0.64, 0.64]
];

export function populateMineshaftDecorations(
  input: PopulateMineshaftDecorationsInput
): PopulatedMineshaftDecorations {
  const {
    cols, rows, tileSize: ts, grid, depthMap, entryCol, entryRow,
    spawnX, spawnY, exitX, exitY, rawRails, rawBeams, chestPositions, rockPositions, rng
  } = input;

  const isSolid = (c: number, r: number): boolean =>
    c < 0 || c >= cols || r < 0 || r >= rows || grid[r * cols + c] === 0;
  const isOpen = (c: number, r: number): boolean => !isSolid(c, r);
  const keyOf = (c: number, r: number): string => `${c}:${r}`;
  const wallSolid = (c: number, r: number, side: MineshaftWallSide): boolean =>
    side === 'n' ? isSolid(c, r - 1) : side === 's' ? isSolid(c, r + 1) : side === 'w' ? isSolid(c - 1, r) : isSolid(c + 1, r);

  const farFromAll = (
    x: number,
    y: number,
    pts: ReadonlyArray<{ readonly x: number; readonly y: number; readonly radius?: number }>,
    minD: number,
    extraRadPad: number = 0
  ): boolean => {
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const req = extraRadPad > 0 && p.radius ? Math.max(minD, p.radius + extraRadPad) : minD;
      if (Math.hypot(x - p.x, y - p.y) < req) return false;
    }
    return true;
  };

  // 1. Deduplicate & filter beams so every beam anchors into solid rock on BOTH opposite sides
  const beamByCell = new Map<string, MineshaftBeamSegment>();
  for (const bm of rawBeams) {
    if (!isOpen(bm.col, bm.row) || (bm.col === entryCol && bm.row === entryRow)) continue;
    const anchored = bm.horiz
      ? isSolid(bm.col, bm.row - 1) && isSolid(bm.col, bm.row + 1)
      : isSolid(bm.col - 1, bm.row) && isSolid(bm.col + 1, bm.row);
    if (anchored && !beamByCell.has(keyOf(bm.col, bm.row))) beamByCell.set(keyOf(bm.col, bm.row), bm);
  }
  const beams = Array.from(beamByCell.values());

  // 2. Deduplicate rails by (col, row) & ensure continuous entry-corridor rail line into first junction/room
  const railByCell = new Map<string, MineshaftRailSegment>();
  for (let c = entryCol + 1; c < cols - 1; c++) {
    const v = grid[entryRow * cols + c];
    if (v === 0) break;
    railByCell.set(keyOf(c, entryRow), { col: c, row: entryRow, horiz: true, broken: false });
    if (v === 2) break;
  }
  for (const rl of rawRails) {
    if (!isOpen(rl.col, rl.row) || (rl.col === entryCol && rl.row === entryRow)) continue;
    const k = keyOf(rl.col, rl.row);
    if (!railByCell.has(k)) railByCell.set(k, rl);
  }
  const rails = Array.from(railByCell.values());

  // 3. Place 1-3 ruined minecarts (radius 26) prioritizing dead-end/side spurs clear >= 86px of spawn/exit/chests/rocks
  const minecarts: MineshaftMinecartProp[] = [];
  const desiredCarts = 2 + (rng() < 0.48 ? 1 : 0);
  const cartCells: Array<{ c: number; r: number; score: number; rail: MineshaftRailSegment | undefined }> = [];
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      if (!isOpen(c, r) || (c <= entryCol + 1 && r === entryRow)) continue;
      const deg = (isOpen(c, r - 1) ? 1 : 0) + (isOpen(c, r + 1) ? 1 : 0) + (isOpen(c - 1, r) ? 1 : 0) + (isOpen(c + 1, r) ? 1 : 0);
      const rail = railByCell.get(keyOf(c, r));
      const score = rng() * 1.4 + (deg === 1 ? 8 : deg === 2 && r !== entryRow ? 4.2 : 0) + (rail ? 2.6 : 0) + (rail?.broken ? 1.4 : 0) + ((depthMap[r * cols + c] || 0) >= 3 ? 1.5 : 0);
      cartCells.push({ c, r, score, rail });
    }
  }
  cartCells.sort((a, b) => b.score - a.score);

  for (let i = 0; i < cartCells.length && minecarts.length < desiredCarts; i++) {
    const { c, r, rail } = cartCells[i];
    for (const [ox, oy] of CART_OFFSETS) {
      const mx = Math.round((c + ox) * ts);
      const my = Math.round((r + oy) * ts);
      if ((isSolid(c, r - 1) && my < r * ts + 36) || (isSolid(c, r + 1) && my > (r + 1) * ts - 36)) continue;
      if ((isSolid(c - 1, r) && mx < c * ts + 36) || (isSolid(c + 1, r) && mx > (c + 1) * ts - 36)) continue;
      if (Math.hypot(mx - spawnX, my - spawnY) < 92 || Math.hypot(mx - exitX, my - exitY) < 92) continue;
      if (!farFromAll(mx, my, chestPositions, 92) || !farFromAll(mx, my, rockPositions, 92, 34) || !farFromAll(mx, my, minecarts, 160)) continue;

      const depth = depthMap[r * cols + c] || 0;
      const variant: MineshaftMinecartVariant = !rail || rail.broken || (minecarts.length === 2 && rng() < 0.6)
        ? 'derailed'
        : depth >= 6 && rng() < 0.62 ? 'iron' : rng() < 0.55 ? 'coal' : 'iron';
      const baseAngle = rail ? (rail.horiz ? 0 : Math.PI * 0.5) : rng() < 0.5 ? 0 : Math.PI * 0.5;
      const jitter = variant === 'derailed' ? (rng() < 0.5 ? 1 : -1) * (0.28 + rng() * 0.34) : (rng() * 2 - 1) * 0.06;
      minecarts.push({ x: mx, y: my, angle: Math.round((baseAngle + jitter) * 100) / 100, variant, radius: 26 });
      break;
    }
  }

  // 4. Place 6-12 smartly spaced wall-mounted miner torches (MINESHAFT ONLY)
  const torches: MineshaftTorchSpot[] = [];
  const tryTorch = (c: number, r: number, minSpacing: number): boolean => {
    if (!isOpen(c, r) || (r === entryRow && (c === entryCol || c === entryCol + 1))) return false;
    const hasBeam = beamByCell.has(keyOf(c, r));
    const shift = rng() < 0.5 ? -28 : 28;
    for (const side of WALL_PRIORITY) {
      if (!wallSolid(c, r, side)) continue;
      const tx = Math.round(side === 'w' ? c * ts + 14 : side === 'e' ? (c + 1) * ts - 14 : (c + 0.5) * ts + (hasBeam ? shift : 0));
      const ty = Math.round(side === 'n' ? r * ts + 14 : side === 's' ? (r + 1) * ts - 14 : (r + 0.5) * ts + (hasBeam ? shift : 0));
      if (!farFromAll(tx, ty, torches, minSpacing) || !farFromAll(tx, ty, chestPositions, 54)) continue;
      if (!farFromAll(tx, ty, rockPositions, 54) || !farFromAll(tx, ty, minecarts, 50)) continue;
      torches.push({ x: tx, y: ty, wallSide: side });
      return true;
    }
    return false;
  };

  for (const [lc, lr] of [[entryCol + 2, entryRow], [entryCol + 3, entryRow], [entryCol + 2, entryRow - 1], [entryCol + 2, entryRow + 1]] as const) {
    if (tryTorch(lc, lr, ts * 2.85)) break;
  }

  const torchCells: Array<{ c: number; r: number; weight: number }> = [];
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      if (!isOpen(c, r) || (r === entryRow && (c === entryCol || c === entryCol + 1))) continue;
      const hasN = wallSolid(c, r, 'n');
      if (!hasN && !wallSolid(c, r, 'w') && !wallSolid(c, r, 'e') && !wallSolid(c, r, 's')) continue;
      torchCells.push({ c, r, weight: (hasN ? 2.5 : 1) + (grid[r * cols + c] === 2 ? 0.8 : 0) + rng() * 1.6 });
    }
  }
  torchCells.sort((a, b) => b.weight - a.weight);
  for (let i = 0; i < torchCells.length && torches.length < 12; i++) tryTorch(torchCells[i].c, torchCells[i].r, ts * 2.85);
  if (torches.length < 6) {
    for (let i = 0; i < torchCells.length && torches.length < 7; i++) tryTorch(torchCells[i].c, torchCells[i].r, ts * 2.55);
  }

  // 5. Place varied crates/barrels/plank stacks tucked along chamber walls/corners clear of rails & obstacles
  const crates: MineshaftCrateProp[] = [];
  for (let r = 1; r < rows - 1 && crates.length < 14; r++) {
    for (let c = 1; c < cols - 1 && crates.length < 14; c++) {
      const cellVal = grid[r * cols + c];
      if (cellVal === 0 || (c <= entryCol + 1 && Math.abs(r - entryRow) <= 1) || railByCell.has(keyOf(c, r))) continue;
      if (rng() >= (cellVal === 2 ? 0.56 : 0.16)) continue;
      const sides = WALL_PRIORITY.filter((s) => wallSolid(c, r, s));
      if (sides.length === 0) continue;
      const side = sides[Math.floor(rng() * sides.length)];
      const inset = 34 + rng() * 14;
      const along = 0.24 + rng() * 0.52;
      const px = Math.round(side === 'w' ? c * ts + inset : side === 'e' ? (c + 1) * ts - inset : (c + along) * ts);
      const py = Math.round(side === 'n' ? r * ts + inset : side === 's' ? (r + 1) * ts - inset : (r + along) * ts);
      if (Math.hypot(px - spawnX, py - spawnY) < 108 || Math.hypot(px - exitX, py - exitY) < 108) continue;
      if (!farFromAll(px, py, chestPositions, 72) || !farFromAll(px, py, rockPositions, 62, 32)) continue;
      if (!farFromAll(px, py, minecarts, 64) || !farFromAll(px, py, torches, 42) || !farFromAll(px, py, crates, 56)) continue;
      crates.push({
        x: px,
        y: py,
        kind: PROP_KINDS[Math.floor(rng() * PROP_KINDS.length)],
        angle: Math.round(((rng() * 2 - 1) * 0.24) * 100) / 100
      });
    }
  }

  // 6. Place cobwebs ONLY in concave corners touching at least one (preferring two) solid rock cells
  const webs: MineshaftWebSpot[] = [];
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      if (!isOpen(c, r) || (c === entryCol && r === entryRow)) continue;
      const counts = [
        (isSolid(c - 1, r) ? 1 : 0) + (isSolid(c, r - 1) ? 1 : 0),
        (isSolid(c + 1, r) ? 1 : 0) + (isSolid(c, r - 1) ? 1 : 0),
        (isSolid(c - 1, r) ? 1 : 0) + (isSolid(c, r + 1) ? 1 : 0),
        (isSolid(c + 1, r) ? 1 : 0) + (isSolid(c, r + 1) ? 1 : 0)
      ];
      let added = 0;
      for (let corner = 0 as 0 | 1 | 2 | 3; corner < 4 && added < 2; corner = (corner + 1) as 0 | 1 | 2 | 3) {
        if ((counts[corner] === 2 && rng() < 0.44) || (counts[corner] === 1 && added === 0 && rng() < 0.09)) {
          webs.push({ col: c, row: r, corner });
          added++;
        }
      }
    }
  }

  return { rails, beams, torches, webs, crates, minecarts };
}
