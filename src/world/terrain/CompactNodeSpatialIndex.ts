/**
 * Zero-Array Intrusive TypedArray Spatial Hash for Static/Relocatable World Nodes.
 *
 * Replaces `Map<number, Node[]>` (which held ~56,000 JS Arrays and ~225,000 GC object
 * references across 45k bushes + 10k trees + 4.6k rocks) with flat `Int32Array` linked
 * lists stored outside V8's object pointer graph, dramatically cutting Major GC pause times.
 *
 * Each node occupies exactly ONE cell (`Math.floor(x / cellSize)`), and `query3x3`
 * inspects the 9 surrounding cells into a reusable scratch array (covering >= 512px radius
 * with zero allocations and zero duplicate node pointers).
 */
export class CompactNodeSpatialIndex<T extends { id: number; x: number; y: number }> {
  private readonly cellSize: number;
  private readonly gridCols: number;
  private readonly nodes: ReadonlyArray<T>;
  private readonly cellHead: Map<number, number> = new Map();
  private nextIdx: Int32Array = new Int32Array(0);
  private nodeCellKey: Int32Array = new Int32Array(0);
  private capacity = 0;
  private readonly queryScratch: T[] = [];

  constructor(nodes: ReadonlyArray<T>, worldSize: number, cellSize: number) {
    this.nodes = nodes;
    this.cellSize = cellSize;
    this.gridCols = Math.ceil(worldSize / cellSize);
  }

  public clear(): void {
    this.cellHead.clear();
    this.nextIdx = new Int32Array(0);
    this.nodeCellKey = new Int32Array(0);
    this.capacity = 0;
    this.queryScratch.length = 0;
  }

  private ensureCapacity(index: number): void {
    if (index < this.capacity) return;
    const nextCap = Math.max(256, this.capacity * 2, index + 1);
    const grownNext = new Int32Array(nextCap);
    grownNext.fill(-1, this.capacity);
    if (this.capacity > 0) grownNext.set(this.nextIdx);
    const grownCell = new Int32Array(nextCap);
    grownCell.fill(-1, this.capacity);
    if (this.capacity > 0) grownCell.set(this.nodeCellKey);
    this.nextIdx = grownNext;
    this.nodeCellKey = grownCell;
    this.capacity = nextCap;
  }

  private computeCellKey(x: number, y: number): number {
    const cx = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / this.cellSize)));
    const cy = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / this.cellSize)));
    return cy * this.gridCols + cx;
  }

  public insert(node: T, nodeIndex: number): void {
    this.ensureCapacity(nodeIndex);
    const key = this.computeCellKey(node.x, node.y);
    const prevHead = this.cellHead.get(key);
    this.nextIdx[nodeIndex] = prevHead !== undefined ? prevHead : -1;
    this.nodeCellKey[nodeIndex] = key;
    this.cellHead.set(key, nodeIndex);
  }

  public relocate(node: T): void {
    let idx = node.id - 1;
    if (idx < 0 || idx >= this.nodes.length || this.nodes[idx].id !== node.id) {
      idx = this.nodes.indexOf(node);
    }
    if (idx < 0 || idx >= this.capacity) return;
    const oldKey = this.nodeCellKey[idx];
    const newKey = this.computeCellKey(node.x, node.y);
    if (oldKey === newKey) return;

    // Unlink from old cell singly-linked list
    if (oldKey >= 0) {
      let cur = this.cellHead.get(oldKey);
      let prev = -1;
      while (cur !== undefined && cur >= 0) {
        if (cur === idx) {
          const nxt = this.nextIdx[cur];
          if (prev === -1) {
            if (nxt >= 0) this.cellHead.set(oldKey, nxt);
            else this.cellHead.delete(oldKey);
          } else {
            this.nextIdx[prev] = nxt;
          }
          break;
        }
        prev = cur;
        cur = this.nextIdx[cur];
      }
    }

    // Link into new cell head
    const prevHead = this.cellHead.get(newKey);
    this.nextIdx[idx] = prevHead !== undefined ? prevHead : -1;
    this.nodeCellKey[idx] = newKey;
    this.cellHead.set(newKey, idx);
  }

  public query3x3(x: number, y: number): ReadonlyArray<T> {
    const out = this.queryScratch;
    out.length = 0;
    const cx0 = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / this.cellSize)));
    const cy0 = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / this.cellSize)));
    const minCx = Math.max(0, cx0 - 1);
    const maxCx = Math.min(this.gridCols - 1, cx0 + 1);
    const minCy = Math.max(0, cy0 - 1);
    const maxCy = Math.min(this.gridCols - 1, cy0 + 1);

    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowBase = cy * this.gridCols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        let idx = this.cellHead.get(rowBase + cx);
        while (idx !== undefined && idx >= 0) {
          out.push(this.nodes[idx]);
          idx = this.nextIdx[idx];
        }
      }
    }
    return out;
  }

  public collectInRect(cx: number, cy: number, halfPx: number, pad = 96): T[] {
    const out: T[] = [];
    const reach = halfPx + pad;
    const minCx = Math.max(0, Math.floor((cx - reach) / this.cellSize));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((cx + reach) / this.cellSize));
    const minCy = Math.max(0, Math.floor((cy - reach) / this.cellSize));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((cy + reach) / this.cellSize));

    for (let cyCell = minCy; cyCell <= maxCy; cyCell++) {
      const rowBase = cyCell * this.gridCols;
      for (let cxCell = minCx; cxCell <= maxCx; cxCell++) {
        let idx = this.cellHead.get(rowBase + cxCell);
        while (idx !== undefined && idx >= 0) {
          const node = this.nodes[idx];
          if (Math.abs(node.x - cx) <= reach && Math.abs(node.y - cy) <= reach) {
            out.push(node);
          }
          idx = this.nextIdx[idx];
        }
      }
    }
    return out;
  }
}
