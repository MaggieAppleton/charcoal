import { useRef, useState } from 'react';
import type { PointerEvent, RefObject } from 'react';
import { between, distance, intersects, toWorld, zoomAt } from './board-geometry.js';
import type { BoardMark, Camera, Point, Rect } from './board-geometry.js';
import { hitMark, markRect } from './board-marks.js';

export type BoardTool = 'select' | 'hand' | 'erase' | BoardMark['kind'];
export type MarkChanges = Map<string,{mark:BoardMark;index:number}|null>;
export type BoardPatch = {
  positions?: Record<string, Rect>;
  camera?: Camera;
  annotations?: BoardMark[];
  markChanges?: MarkChanges;
  markPoints?: Record<string, Point[]>;
};

type Gesture =
  | { kind: 'pan'; original: Camera }
  | { kind: 'move'; image?: string; mark?: string; origins: Record<string, Rect>; marks: string[] }
  | { kind: 'resize'; image: string }
  | { kind: 'marquee' }
  | { kind: 'erase'; ids: Set<string> }
  | { kind: 'draw'; mark: BoardMark };

type PointerGesture = {
  pointer: number;
  screen: Point;
  camera: Camera;
  world: Point;
  lastWorld: Point;
  moved: boolean;
  gesture: Gesture;
  shift: boolean;
};

type Preview = {
  camera?: Camera;
  positions?: Record<string, Rect>;
  marks?: BoardMark[];
  marquee?: Rect;
  drawing?: BoardMark;
};
type Options = {
  viewport: RefObject<HTMLDivElement | null>;
  readCamera: () => Camera;
  tool: BoardTool;
  space: RefObject<boolean>;
  marks: BoardMark[];
  positions: Record<string, Rect>;
  imageSelection: Set<string>;
  markSelection: string[];
  onCommit: (patch: BoardPatch) => void;
  onErase: (ids: string[]) => void;
  onPreviewCamera: (camera: Camera | null) => void;
  onCommitCamera: (camera: Camera) => void;
  onSelectImage: (id: string, additive: boolean) => void;
  onActive: (id: string | null) => void;
  onSelectMarks: (ids: string[]) => void;
  onMarqueeImages: (ids: string[], additive: boolean) => void;
  onNewText: (mark: BoardMark) => void;
  onClickMetaphor: (id: string) => void;
};

function selectGesture(
  element: Element, point: Point, shift: boolean, opts: Options, camera: Camera,
): Gesture {
  const resize = (element.closest('[data-board-resize]') as HTMLElement | null)?.dataset.boardResize;
  if (resize) return { kind: 'resize', image: resize };
  const selected = Array.from(opts.imageSelection).filter(id => opts.positions[id]);
  const card = element.closest<HTMLElement>('[data-board-metaphor]')?.dataset.boardMetaphor;
  const mark = card ? opts.marks.find(item => item.id === card) : opts.marks.findLast(item => hitMark(item, point, 6 / camera.zoom));
  if (mark) return {
    kind: 'move', mark: mark.id,
    origins: Object.fromEntries((opts.markSelection.includes(mark.id) ? selected : []).map(id => [id, opts.positions[id]])),
    marks: opts.markSelection.includes(mark.id) ? opts.markSelection : [mark.id],
  };
  const tile = element.closest<HTMLElement>('[data-board-image], [data-board-pending-job]');
  const image = tile?.dataset.boardImage ?? tile?.dataset.boardPendingJob;
  if (image && opts.positions[image]) return {
    kind: 'move', image,
    origins: Object.fromEntries((selected.includes(image) ? selected : [image]).map(id => [id, opts.positions[id]])),
    marks: shift || selected.includes(image) ? opts.markSelection : [],
  };
  return { kind: 'marquee' };
}

function startGesture(event: PointerEvent, screen: Point, opts: Options): PointerGesture {
  const camera = opts.readCamera();
  const world = toWorld(screen, camera);
  let gesture: Gesture;
  if (event.button === 1 || opts.space.current || opts.tool === 'hand') {
    gesture = { kind: 'pan', original: camera };
  } else if (opts.tool === 'erase') {
    gesture = { kind: 'erase', ids: new Set() };
  } else if (opts.tool !== 'select') {
    gesture = { kind: 'draw', mark: { id: crypto.randomUUID(), kind: opts.tool, points: [world] } };
  } else {
    gesture = selectGesture(event.target as Element, world, event.shiftKey, opts, camera);
    if (gesture.kind === 'marquee' && event.pointerType === 'touch' && !event.shiftKey) {
      gesture = { kind: 'pan', original: camera };
    }
  }
  return { pointer: event.pointerId, screen, camera, world, lastWorld: world, moved: false, gesture, shift: event.shiftKey };
}

function eraseAlong(opts: Options, ids: Set<string>, start: Point, end: Point, camera: Camera) {
  const step = 6 / camera.zoom;
  const n = Math.min(128, Math.max(1, Math.ceil(distance(start, end) / step)));
  for (let i = 0; i <= n; i++) {
    const progress = i / n;
    const point = { x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress };
    for (const mark of opts.marks) {
      if (mark.kind !== 'prompt' && !ids.has(mark.id) && hitMark(mark, point, step)) ids.add(mark.id);
    }
  }
}

function gesturePreview(active: PointerGesture, screen: Point, opts: Options): Preview {
  const { gesture, camera } = active;
  const point = toWorld(screen, camera);
  const dx = point.x - active.world.x, dy = point.y - active.world.y;
  const moved = active.moved ||= distance(screen, active.screen) > 4;
  const previous = active.lastWorld;
  active.lastWorld = point;
  switch (gesture.kind) {
    case 'pan':
      return moved ? { camera: {
        ...gesture.original,
        x: gesture.original.x + screen.x - active.screen.x,
        y: gesture.original.y + screen.y - active.screen.y,
      } } : {};
    case 'move': {
      if (!moved) return {};
      const positions: Record<string, Rect> = {};
      for (const [id, rect] of Object.entries(gesture.origins)) {
        positions[id] = { ...rect, x: rect.x + dx, y: rect.y + dy };
      }
      return {
        positions,
        marks: opts.marks.map(mark => gesture.marks.includes(mark.id)
          ? { ...mark, points: mark.points.map(p => ({ x: p.x + dx, y: p.y + dy })) }
          : mark),
      };
    }
    case 'resize': {
      const rect = opts.positions[gesture.image];
      if (!moved || !rect) return {};
      const axis = Math.abs(dx) >= Math.abs(dy) ? dx : dy * rect.width / rect.height;
      const width = Math.max(32, rect.width + axis);
      return { positions: { [gesture.image]: { ...rect, width, height: width * rect.height / rect.width } } };
    }
    case 'marquee':
      return moved ? { marquee: between(active.world, point) } : {};
    case 'erase':
      eraseAlong(opts, gesture.ids, previous, point, camera);
      return { marks: opts.marks.filter(mark => !gesture.ids.has(mark.id)) };
    case 'draw': {
      const { mark } = gesture;
      if (mark.kind === 'note' || mark.kind === 'prompt') return { drawing: mark };
      if (mark.kind === 'pen') {
        if (distance(mark.points.at(-1)!, point) * camera.zoom >= 1 && mark.points.length < 12000) {
          mark.points.push(point);
        }
      } else {
        mark.points = [active.world, point];
      }
      return { drawing: { ...mark, points: [...mark.points] } };
    }
  }
}

const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function useBoardGestures(options: Options) {
  const [preview, setPreview] = useState<Preview>({});
  const current = useRef<PointerGesture | null>(null);
  const contacts = useRef(new Map<number, Point>());
  const pinch = useRef<{ camera: Camera; start: Point; span: number; ids: number[]; latest: Camera } | null>(null);
  const clientPoint = (event: PointerEvent): Point => {
    const bounds = options.viewport.current!.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 && event.button !== 1) return;
    const element = event.target as Element;
    if (element.closest('button:not([data-board-image], [data-board-resize], [data-board-metaphor], [data-board-pending-job]), textarea, input, .ctx')) return;
    const screen = clientPoint(event);
    if (event.pointerType === 'touch') {
      contacts.current.set(event.pointerId, screen);
      if (contacts.current.size === 2) {
        const [a, b] = [...contacts.current.values()];
        const camera = options.readCamera();
        pinch.current = {
          camera, start: midpoint(a, b), span: Math.max(1, distance(a, b)),
          ids: [...contacts.current.keys()], latest: camera,
        };
        current.current = null;
        setPreview({});
      }
    }
    if (!pinch.current && !current.current) {
      current.current = startGesture(event, screen, options);
      const wanted = current.current.gesture.kind;
      if (wanted === 'draw' || wanted === 'erase') setPreview(gesturePreview(current.current, screen, options));
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.button === 1) event.preventDefault();
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (pinch.current && contacts.current.has(event.pointerId)) {
      contacts.current.set(event.pointerId, clientPoint(event));
      const state = pinch.current;
      const [a, b] = state.ids.map(id => contacts.current.get(id)!);
      const center = midpoint(a, b);
      const next = zoomAt(state.camera, state.start, state.camera.zoom * distance(a, b) / state.span);
      state.latest = { ...next, x: next.x + center.x - state.start.x, y: next.y + center.y - state.start.y };
      options.onPreviewCamera(state.latest);
    } else if (current.current?.pointer === event.pointerId) {
      const point = clientPoint(event);
      if (contacts.current.has(event.pointerId)) contacts.current.set(event.pointerId, point);
      const next = gesturePreview(current.current, point, options);
      if (next.camera) options.onPreviewCamera(next.camera);
      else if (current.current.gesture.kind !== 'pan') setPreview(next);
    }
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    contacts.current.delete(event.pointerId);
    if (pinch.current) {
      if (!pinch.current.ids.includes(event.pointerId)) return;
      if (cancelled) options.onPreviewCamera(null);
      else options.onCommitCamera(pinch.current.latest);
      pinch.current = null;
      setPreview({});
      return;
    }
    const active = current.current;
    if (!active || active.pointer !== event.pointerId) return;
    current.current = null;
    setPreview({});
    if (cancelled) {
      if (active.gesture.kind === 'pan') options.onPreviewCamera(null);
      return;
    }
    const { gesture } = active;
    const final = gesturePreview(active, clientPoint(event), options);
    const patch: BoardPatch = {};
    if (final.camera) { options.onCommitCamera(final.camera); return; }
    if (final.positions && Object.keys(final.positions).length) {
      patch.positions = final.positions;
    }
    if (final.marks && gesture.kind === 'move' && gesture.marks.length) {
      patch.markPoints = Object.fromEntries(final.marks.filter(mark => gesture.marks.includes(mark.id)).map(mark => [mark.id, mark.points]));
    }
    if (gesture.kind === 'erase') {
      const erased = options.marks.filter(mark => gesture.ids.has(mark.id)).map(mark => mark.id);
      if (erased.length) options.onErase(erased);
      return;
    }
    if (patch.positions || patch.annotations || patch.markPoints) {
      options.onCommit(patch);
      return;
    }
    const mark = final.drawing;
    if (mark && (active.moved || mark.kind === 'pen' || mark.kind === 'note' || mark.kind === 'prompt')) {
      if (mark.kind === 'note' || mark.kind === 'prompt') options.onNewText(mark);
      else options.onCommit({ annotations: [...options.marks, mark] });
      options.onSelectMarks([mark.id]);
      return;
    }
    if (final.marquee) {
      const rect = final.marquee;
      options.onSelectMarks(options.marks.filter(mark => intersects(markRect(mark), rect)).map(mark => mark.id));
      options.onMarqueeImages(Object.keys(options.positions).filter(id => intersects(options.positions[id], rect)), active.shift);
      return;
    }
    if (gesture.kind === 'move') {
      if (gesture.mark) {
        const id = gesture.mark;
        const next = !active.shift ? [id] : options.markSelection.includes(id)
          ? options.markSelection.filter(selected => selected !== id) : [...options.markSelection, id];
        options.onActive(null);
        options.onSelectMarks(next);
        if (!active.shift && options.marks.some(mark => mark.id === id && mark.metaphor)) options.onClickMetaphor(id);
      } else if (!active.shift) {
        options.onSelectMarks([]);
      }
      if (gesture.image) options.onSelectImage(gesture.image, active.shift);
    } else if (gesture.kind === 'marquee' || gesture.kind === 'pan') {
      options.onSelectMarks([]);
      options.onMarqueeImages([], false);
      options.onActive(null);
    }
  }

  return {
    preview, onPointerDown, onPointerMove,
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => finish(event),
    onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finish(event, true),
  };
}
