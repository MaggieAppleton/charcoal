export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type Camera = Point & { zoom: number };
export type BoardImage = {
  id: string;
  name: string;
  width: number;
  height: number;
  url: string;
  originalUrl: string;
  generationId?: string;
  seedGroup?: 'A' | 'B' | 'Stream' | 'Hill';
  shape?: 'square' | 'tall';
  candidate?: boolean;
  kept?: boolean;
  seen?: boolean;
  needsReview?: number;
  reviewStatus?: 'pending' | 'done' | 'failed';
  hasArea?: boolean;
};
export type BoardMark = {
  id: string;
  kind: 'pen' | 'arrow' | 'rect' | 'ellipse' | 'note' | 'prompt';
  points: Point[];
  text?: string;
  promptBlock?: true;
  metaphor?: import('./MetaphorCard').MetaphorData;
};
export const DEFAULT_CAMERA: Camera = { x: 0, y: 0, zoom: 1 };

export const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const between = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
});
export const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width &&
  a.y < b.y + b.height && b.y < a.y + a.height;
export const toWorld = (point: Point, camera: Camera): Point => ({
  x: (point.x - camera.x) / camera.zoom, y: (point.y - camera.y) / camera.zoom,
});
export const toScreen = (rect: Rect, camera: Camera): Rect => ({
  x: rect.x * camera.zoom + camera.x, y: rect.y * camera.zoom + camera.y,
  width: rect.width * camera.zoom, height: rect.height * camera.zoom,
});
export function zoomAt(camera: Camera, point: Point, zoom: number): Camera {
  const world = toWorld(point, camera);
  const z = clamp(zoom, .12, 6);
  return { x: point.x - world.x * z, y: point.y - world.y * z, zoom: z };
}

// A closest clear position touches a viewport edge, an obstacle edge, or the
// preferred position on each axis. Sweep those x positions and clear y spans.
export function nearestFreeRect(rect: Rect, occupied: Rect[], gap: number, view?: Rect): Rect | undefined {
  const minX = view?.x ?? -Infinity, maxX = view ? view.x + view.width - rect.width : Infinity;
  const minY = view?.y ?? -Infinity, maxY = view ? view.y + view.height - rect.height : Infinity;
  if (minX > maxX || minY > maxY) return;
  const preferredX = clamp(rect.x, minX, maxX), preferredY = clamp(rect.y, minY, maxY);
  const blockers = occupied.map(other => ({
    left: other.x - rect.width - gap, right: other.x + other.width + gap,
    top: other.y - rect.height - gap, bottom: other.y + other.height + gap,
  })).filter(other => other.left < maxX && other.right > minX && other.top < maxY && other.bottom > minY);
  const starts = [...blockers].sort((a, b) => a.top - b.top);
  const ends = [...blockers].sort((a, b) => b.bottom - a.bottom);
  const columns = new Set([preferredX, ...(view ? [minX, maxX] : []), ...blockers.flatMap(other => [other.left, other.right])]);
  let best: Rect | undefined, bestDistance = Infinity;
  for (const x of columns) {
    if (x < minX || x > maxX || Math.abs(x - rect.x) >= bestDistance) continue;
    let below = preferredY, above = preferredY;
    for (const other of starts) {
      if (below <= other.top) break;
      if (below < other.bottom && x > other.left && x < other.right) below = other.bottom;
    }
    for (const other of ends) {
      if (above >= other.bottom) break;
      if (above > other.top && x > other.left && x < other.right) above = other.top;
    }
    for (const y of [above, below]) {
      const cost = Math.hypot(x - rect.x, y - rect.y);
      if (y < minY || y > maxY || cost >= bestDistance) continue;
      best = { ...rect, x, y };
      bestDistance = cost;
    }
  }
  return best;
}

export function generationLocations(sizes: Array<Pick<Rect, 'width' | 'height'>>, occupied: Rect[], view: Rect, source?: Rect, gap = 12): Rect[] {
  const placed = [...occupied];
  const widest = Math.max(0, ...sizes.map(size => size.width));
  const columns = Math.max(1, Math.floor((view.width + gap) / (widest + gap)));
  const rowWidth = sizes.slice(0, columns).reduce((width, size) => width + size.width + gap, -gap);
  const rowHeight = Math.max(0, ...sizes.map(size => size.height));
  const blockHeight = Math.ceil(sizes.length / columns) * (rowHeight + gap) - gap;
  const origin = source && intersects(source, view)
    ? { x: source.x + source.width + gap, y: source.y }
    : { x: view.x + Math.max(0, (view.width - rowWidth) / 2), y: view.y + Math.max(0, (view.height - blockHeight) / 2) };
  let next = origin;
  return sizes.map(size => {
    const preferred = { ...size,
      x: size.width > view.width ? view.x + (view.width - size.width) / 2 : clamp(next.x, view.x, view.x + view.width - size.width),
      y: size.height > view.height ? view.y + (view.height - size.height) / 2 : clamp(next.y, view.y, view.y + view.height - size.height),
    };
    const visible = nearestFreeRect(preferred, placed, gap, view);
    const rect = visible ?? nearestFreeRect(preferred, placed, gap)!;
    placed.push(rect);
    next = visible ? { x: rect.x + rect.width + gap, y: rect.y } : origin;
    return rect;
  });
}

function seedRects(items: BoardImage[], width: number) {
  const narrow = width <= 640;
  const tile = narrow ? (width - 44) / 3 : clamp(width * .15, 108, 176);
  const column = narrow ? (width - 42) / 2 : tile * .7;
  const referencesWidth = column * 2 + 10;
  const groupGap = narrow ? 36 : clamp(width * .09, 40, 120);
  const rows = ['Stream', 'Hill'].map(group => items.filter(item => item.seedGroup === group));
  const rowsWidth = Math.max(0, ...rows.map(row => row.length * (tile + 6) - 6));
  const x = narrow ? 16 : Math.max(48, (width - referencesWidth - groupGap - rowsWidth) / 2);
  const y = narrow ? 60 : 72;
  const result: Record<string, Rect> = {};
  const columnEnds = ['A', 'B'].map((group, index) => {
    let top = y;
    for (const item of items.filter(item => item.seedGroup === group)) {
      const height = column * (item.shape === 'tall' ? 4 / 3 : item.shape === 'square' ? 1 : 9 / 16);
      result[item.id] = { x: x + index * (column + 10), y: top, width: column, height };
      top += height + 10;
    }
    return top - 10;
  });
  let top = narrow ? Math.max(...columnEnds) + groupGap : y;
  const rowLeft = narrow ? x : x + referencesWidth + groupGap;
  const height = tile * 9 / 16;
  for (const row of rows) {
    for (const [i, item] of row.entries()) {
      const rowIndex = narrow ? Math.floor(i / 3) : 0;
      const columnIndex = narrow ? i % 3 : i;
      result[item.id] = {
        x: rowLeft + columnIndex * (tile + 6), y: top + rowIndex * (height + 6),
        width: tile, height,
      };
    }
    const lineCount = narrow ? Math.ceil(row.length / 3) : Number(row.length > 0);
    if (lineCount) top += lineCount * (height + 6) - 6 + (narrow ? 28 : 44);
  }
  return result;
}

export function imageRects(items: BoardImage[], positions: Record<string, Rect>, width: number) {
  const seeds = seedRects(items, width);
  const current = Object.fromEntries(items.flatMap(item => positions[item.id] ? [[item.id, positions[item.id]]] : []));
  const unplaced = items.filter(item => !item.seedGroup && !current[item.id]);
  const occupied = Object.values({ ...seeds, ...current });
  const fallback = placeImages(unplaced, { x: 48, y: 72 }, occupied);
  return { ...seeds, ...fallback, ...current };
}

export function placeImages(
  items: Array<Pick<BoardImage, 'id' | 'width' | 'height'>>,
  origin: Point,
  occupied: Rect[] = [],
) {
  const result: Record<string, Rect> = {};
  const placed = [...occupied];
  let top = origin.y;
  for (let start = 0; start < items.length; start += 3) {
    let left = origin.x;
    let bottom = top;
    for (const item of items.slice(start, start + 3)) {
      const scale = Math.min(176 / item.width, 180 / item.height);
      const rect = { x: left, y: top, width: item.width * scale, height: item.height * scale };
      while (true) {
        const overlap = placed.find(other =>
          rect.x < other.x + other.width + 12 && other.x < rect.x + rect.width + 12 &&
          rect.y < other.y + other.height + 12 && other.y < rect.y + rect.height + 12);
        if (!overlap) break;
        rect.y = overlap.y + overlap.height + 12;
      }
      result[item.id] = rect;
      placed.push(rect);
      left += rect.width + 12;
      bottom = Math.max(bottom, rect.y + rect.height);
    }
    top = bottom + 12;
  }
  return result;
}

export function placeCopiedGroup(
  rects: Rect[],
  occupied: Rect[],
  view: Rect,
  sameBoard: boolean,
  offsetStep = 24,
  gap = 12,
): Rect[] {
  if (!rects.length) return [];
  const minX = Math.min(...rects.map(rect => rect.x));
  const minY = Math.min(...rects.map(rect => rect.y));
  const maxX = Math.max(...rects.map(rect => rect.x + rect.width));
  const maxY = Math.max(...rects.map(rect => rect.y + rect.height));
  const group: Rect = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };

  let target: Point;
  if (sameBoard && intersects(group, view)) {
    let step = 1;
    const isTaken = (dx: number, dy: number) =>
      rects.some(rect => occupied.some(other =>
        Math.abs(other.x - (rect.x + dx)) < 2 && Math.abs(other.y - (rect.y + dy)) < 2 &&
        Math.abs(other.width - rect.width) < 2 && Math.abs(other.height - rect.height) < 2));
    while (step < 20 && isTaken(step * offsetStep, step * offsetStep)) {
      const nextGroup = { ...group, x: group.x + (step + 1) * offsetStep, y: group.y + (step + 1) * offsetStep };
      if (!intersects(nextGroup, view)) break;
      step++;
    }
    target = { x: group.x + step * offsetStep, y: group.y + step * offsetStep };
  } else {
    const preferred: Rect = {
      x: view.x + (view.width - group.width) / 2,
      y: view.y + (view.height - group.height) / 2,
      width: group.width,
      height: group.height,
    };
    const clear = occupied.length
      ? nearestFreeRect(preferred, occupied, gap, view) ?? nearestFreeRect(preferred, occupied, gap) ?? preferred
      : preferred;
    target = { x: clear.x, y: clear.y };
  }

  const dx = target.x - group.x;
  const dy = target.y - group.y;
  return rects.map(rect => ({ x: rect.x + dx, y: rect.y + dy, width: rect.width, height: rect.height }));
}
