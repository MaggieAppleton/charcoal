import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { Icon } from './Icon.js';
import { DEFAULT_CAMERA, clamp, imageRects, toScreen, toWorld, zoomAt } from './board-geometry.js';
import type { BoardImage, BoardMark, Camera, Point, Rect } from './board-geometry.js';
import { useBoardCamera } from './board-camera.js';
import { useBoardGestures } from './board-gestures.js';
import type { BoardPatch, BoardTool, MarkChanges } from './board-gestures.js';
import { BoardMarkArt, flattenReference, markRect, unionRects } from './board-marks.js';
import { BoardToolbar, TOOLS } from './BoardToolbar.js';
import { PendingHalftone } from './PendingHalftone.js';
import { promptBlockLabel } from './prompt-blocks.js';
import { PinIcon } from './PinnedImages';
import {MetaphorCard, type MetaphorStatus} from './MetaphorCard';
import type {createBoardHistory} from './board-history';
import {metaphorWire} from './metaphor-layout';
import './board.css';

type BoardAction = { undo: () => void; redo: () => void };

export type BoardHandle = {
  clientToWorld: (clientX: number, clientY: number) => Point;
  getImageRect: (id: string) => Rect | undefined;
  getSelectedImages: () => Array<{ id: string; name: string; rect: Rect }>;
  selectImages: (ids: string[]) => void;
  clearSelection: () => void;
  locate: (id: string) => void;
  focusImage: (id: string) => void;
  focus: () => void;
  finishWheel: () => void;
  center: () => Point;
  placement: () => {view: Rect; obstacles: Rect[]};
  locateGroup: (ids: string[]) => void;
};
type JobCard = { id: string; label: string; status: string; rect: Rect; onOpen: () => void; onDelete?: () => BoardAction };
type BoardProps = {
  items: BoardImage[];
  positions: Record<string, Rect>;
  savedPositions: Record<string, Rect>;
  deletedImageIds?: string[];
  pinnedIds?: string[];
  onTogglePin?: (id: string) => void;
  camera: Camera;
  annotations: BoardMark[];
  history: ReturnType<typeof createBoardHistory>;
  promptBlockIds?: string[];
  metaphorStatus: Record<string,MetaphorStatus>;
  selectedMetaphor: string | null;
  onSelectMetaphor: (id: string) => void;
  onTogglePromptBlock: (id: string) => void;
  attachments: string[];
  active: string | null;
  target: string | null;
  highlighted: string | null;
  disabled?: boolean;
  jobs?: JobCard[];
  onChange: (patch: BoardPatch) => void;
  onToggle: (id: string) => void;
  onActive: (id: string | null) => void;
  onHighlight: (id: string | null) => void;
  onEdit: (id: string) => void;
  onDelete: (ids: string[], markIds: string[]) => BoardAction;
  onReview: (id: string) => void;
  onFlatten: (file: File, point: Point) => void | Promise<void>;
  onAttachMany: (ids: string[]) => void;
  onDetachMany: (ids: string[]) => void;
};

type BoardStyle = CSSProperties & { [property: `--${string}`]: string | number };
const boxStyle = (rect: Rect): BoardStyle => ({ left: rect.x, top: rect.y, width: rect.width, height: rect.height });

export const Board = forwardRef<BoardHandle, BoardProps>(function Board(props, ref) {
  const {
    items, positions, savedPositions, deletedImageIds, annotations, attachments, camera, active, target, highlighted, disabled = false, jobs = [],
    promptBlockIds, onTogglePromptBlock, pinnedIds = [], onTogglePin,
    onChange, onToggle, onActive, onHighlight, onEdit, onDelete, onReview, onFlatten,
  } = props;
  const view = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const navigation = useBoardCamera(view, content, camera, next => onChange({ camera: next }), disabled);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<{id: string; tile: HTMLButtonElement} | null>(null);
  const space = useRef(false);
  const history = useSyncExternalStore(props.history.subscribe, props.history.snapshot);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [tool, setTool] = useState<BoardTool>('select');
  const [menu, setMenu] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [marks, setMarks] = useState<string[]>([]);
  const [canvasSelection, setCanvasSelection] = useState<Set<string>>(() => new Set());
  const [noteDraft, setNoteDraft] = useState<{ id: string; text?: string; newMark?: BoardMark } | null>(null);
  const [flattening, setFlattening] = useState(false);
  const [error, setError] = useState('');
  const pinned = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const rects = useMemo(() => {
    const layout = size.width ? imageRects(items, positions, size.width)
      : Object.fromEntries(items.flatMap(item => positions[item.id] ? [[item.id, positions[item.id]]] : []));
    for (const id of deletedImageIds ?? []) delete layout[id];
    return layout;
  }, [items, positions, size.width, deletedImageIds]);
  const pendingRects = Object.fromEntries(jobs.filter(job => job.status === 'pending')
    .map(job => [job.id, positions[job.id] ?? job.rect]));
  const moveRects = { ...rects, ...pendingRects };
  const candidatesByRun = new Map(items.flatMap(item => item.generationId && rects[item.id] ? [[item.generationId, item.id]] : []));
  const selection = new Set([...canvasSelection].map(id => pendingRects[id] ? id : candidatesByRun.get(id) ?? id)
    .filter(id => moveRects[id]));

  useLayoutEffect(() => {
    const previous = pendingFocus.current;
    if (!previous || previous.tile.isConnected) return;
    pendingFocus.current = null;
    if (document.activeElement !== document.body) return;
    const result = candidatesByRun.get(previous.id);
    const next = result ? tiles.current.get(result) : view.current;
    next?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    const node = view.current!;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  function commit(patch: BoardPatch) {
    const {annotations: nextMarks, ...rest} = patch;
    const previous = {
      positions: patch.positions && Object.fromEntries(Object.keys(patch.positions).map(id => [id, savedPositions[id]])),
      markPoints: patch.markPoints && Object.fromEntries(annotations.filter(mark => patch.markPoints?.[mark.id]).map(mark => [mark.id, mark.points])),
    };
    const markChanges: MarkChanges = new Map();
    const previousMarks: MarkChanges = new Map();
    if (nextMarks) {
      const before = new Map(annotations.map((mark,index) => [mark.id, {mark,index}]));
      const after = new Map(nextMarks.map((mark,index) => [mark.id, {mark,index}]));
      for (const id of new Set([...before.keys(), ...after.keys()])) {
        if (before.get(id)?.mark === after.get(id)?.mark) continue;
        markChanges.set(id, after.get(id) ?? null);
        previousMarks.set(id, before.get(id) ?? null);
      }
    }
    if (previous.positions || previous.markPoints || nextMarks) {
      props.history.record({
        undo: { ...previous, markChanges: nextMarks ? previousMarks : undefined },
        redo: { positions: patch.positions, markPoints: patch.markPoints, markChanges: nextMarks ? markChanges : undefined },
      });
    }
    onChange({ ...rest, ...(nextMarks && { markChanges }), ...(patch.positions && { positions: { ...savedPositions, ...patch.positions } }) });
  }

  function replay(direction: 'undo'|'redo') {
    const change = props.history.take(direction);
    if (!change) return;
    if (typeof change === 'function') {
      view.current?.focus({ preventScroll: true });
      change();
      return;
    }
    const patch: BoardPatch = {};
    if (change.positions) {
      const restored = { ...savedPositions };
      for (const [id, rect] of Object.entries(change.positions)) {
        if (rect) restored[id] = rect;
        else delete restored[id];
      }
      patch.positions = restored;
    }
    if (change.markChanges) patch.markChanges = change.markChanges;
    if (change.markPoints) patch.markPoints = change.markPoints;
    onChange(patch);
  }

  function selectImage(id: string, additive = false) {
    const resolved = pendingRects[id] ? id : candidatesByRun.get(id) ?? id;
    const next = additive ? new Set(selection) : new Set<string>();
    if (additive && next.has(resolved)) next.delete(resolved);
    else if (moveRects[resolved]) next.add(resolved);
    setCanvasSelection(next);
    if (!additive) setMarks([]);
    const only = next.size === 1 ? next.values().next().value : undefined;
    onActive(only && rects[only] ? only : null);
    if (next.has(resolved)) tiles.current.get(resolved)?.focus({ preventScroll: true });
  }

  function editNewText(mark: BoardMark) {
    setTool('select');
    setMarks([mark.id]);
    setNoteDraft({ id: mark.id, newMark: mark });
  }

  const gesture = useBoardGestures({
    viewport: view, readCamera: navigation.read, tool, space, marks: annotations, positions: moveRects,
    onPreviewCamera: navigation.preview, onCommitCamera: navigation.commit,
    imageSelection: selection, markSelection: marks,
    onCommit: patch => {
      if (patch.positions) {
        const moved = Object.fromEntries(Object.entries(patch.positions)
          .filter(([id]) => moveRects[id] || candidatesByRun.has(id)));
        patch = {...patch, positions: Object.keys(moved).length ? moved : undefined};
      }
      if (patch.positions || patch.markPoints || patch.annotations) commit(patch);
    },
    onSelectImage: selectImage, onActive,
    onErase: ids => {
      props.history.record(onDelete([], ids));
      setMarks(selected => selected.filter(id => !ids.includes(id)));
    },
    onSelectMarks: ids => {
      if (ids.length) setCanvasSelection(new Set());
      setMarks(ids);
      if (ids.length) view.current?.focus({ preventScroll: true });
    },
    onMarqueeImages: (ids, additive) => {
      const next = additive ? new Set([...selection, ...ids]) : new Set(ids);
      setCanvasSelection(next);
      const only = next.size === 1 ? next.values().next().value : undefined;
      onActive(only && rects[only] ? only : null);
      if (next.size) view.current?.focus({ preventScroll: true });
    },
    onNewText: editNewText,
    onClickMetaphor: props.onSelectMetaphor,
  });
  const boardMarks = gesture.preview.marks ?? annotations;
  const displayMarks = noteDraft?.newMark ? [...boardMarks, noteDraft.newMark] : boardMarks;
  const sources = new Map(displayMarks.filter(mark => mark.metaphor?.kind === 'brief').map(mark => [mark.id, markRect(mark)]));
  function boardRect(id: string, generationId?: string) {
    const saved = moveRects[id];
    const preview = gesture.preview.positions?.[id];
    const generation = generationId && gesture.preview.positions?.[generationId];
    return preview ?? (saved && generation ? { ...saved, x: generation.x, y: generation.y } : saved);
  }

  function safeBottom() {
    const node = view.current;
    if(!node)return size.height;
    const c = node.parentElement?.querySelector('.composer')?.getBoundingClientRect();
    const b = node.getBoundingClientRect();
    return c ? c.top - b.top : b.height;
  }

  function locate(id: string, always = true) {
    const block = annotations.find(mark => mark.id === id);
    const world = moveRects[id] ?? (block && markRect(block));
    if (!world || !size.width) return;
    const current = navigation.read();
    const rect = toScreen(world, current);
    const bottom = safeBottom();
    const dx = rect.width > size.width - 40 ? (size.width - rect.width) / 2 - rect.x
      : clamp(rect.x, 20, size.width - rect.width - 20) - rect.x;
    const dy = rect.height > bottom - 72 ? Math.max(28, (bottom - rect.height) / 2) - rect.y
      : clamp(rect.y, 40, bottom - rect.height - 52) - rect.y;
    if (dx || dy) navigation.commit({ ...current, x: current.x + dx, y: current.y + dy });
    if (always) setFlash(id);
  }

  useImperativeHandle(ref, () => ({
    clientToWorld(clientX, clientY) {
      const bounds = view.current!.getBoundingClientRect();
      return toWorld({ x: clientX - bounds.left, y: clientY - bounds.top }, navigation.read());
    },
    getImageRect(id) { return boardRect(id); },
    getSelectedImages() {
      return items.flatMap(item => {
        if (!selection.has(item.id)) return [];
        const rect = boardRect(item.id, item.generationId);
        return rect ? [{ id: item.id, name: item.name, rect: { ...rect } }] : [];
      });
    },
    selectImages(ids) {
      const next = new Set(ids);
      setCanvasSelection(next);
      setMarks([]);
      onActive(ids.length === 1 ? ids[0] : null);
      requestAnimationFrame(() => {
        const target = ids.length === 1 ? tiles.current.get(ids[0]) ?? view.current : view.current;
        target?.focus({ preventScroll: true });
      });
    },
    clearSelection() {
      setCanvasSelection(new Set());
      setMarks([]);
      onActive(null);
      view.current?.focus({ preventScroll: true });
    },
    locate,
    placement() {
      const camera = navigation.read();
      return {
        view: {...toWorld({x: 72, y: 52}, camera), width: Math.max(1,size.width - 96)/camera.zoom,
          height: Math.max(1,safeBottom() - 72)/camera.zoom},
        obstacles: [...Object.values(rects), ...jobs.map(job => boardRect(job.id) ?? job.rect)],
      };
    },
    locateGroup(ids) {
      const bounds = unionRects(annotations.filter(mark => ids.includes(mark.id)).map(markRect));
      if (!bounds) return;
      const width = Math.max(1, size.width - 96), height = Math.max(1, safeBottom() - 76);
      const current = navigation.read();
      const screen = toScreen(bounds, current);
      if (current.zoom >= .8 && screen.x >= 56 && screen.y >= 44 &&
        screen.x + screen.width <= size.width - 12 && screen.y + screen.height <= safeBottom() - 12) return;
      const zoom = clamp(Math.min(1, width/bounds.width, height/bounds.height), .12, 1);
      navigation.commit({zoom, x: 72 + (width-bounds.width*zoom)/2 - bounds.x*zoom,
        y: 52 + (height-bounds.height*zoom)/2 - bounds.y*zoom});
    },
    focusImage(id) { tiles.current.get(id)?.focus({ preventScroll: true }); },
    focus() { view.current?.focus({ preventScroll: true }); },
    finishWheel: navigation.finishWheel,
    center() { return toWorld({ x: size.width / 2, y: safeBottom() / 2 }, navigation.read()); },
  }));

  useLayoutEffect(() => {
    if (disabled || !active || !view.current) return;
    const node = view.current;
    const bar = [...node.querySelectorAll<HTMLElement>('.ctx')].find(el => el.dataset.tile === active);
    if (!bar) return;
    const over = bar.getBoundingClientRect().bottom - node.getBoundingClientRect().top + 12 - safeBottom();
    const current = navigation.read();
    if (over > 0) navigation.commit({ ...current, y: current.y - over });
  }, [active, disabled, size.width, Boolean(onTogglePin)]);

  useEffect(() => {
    if (!flash) return;
    const time = window.setTimeout(() => setFlash(null), 720);
    return () => window.clearTimeout(time);
  }, [flash]);

  useEffect(() => {
    const clearSpace = () => { space.current = false; };
    window.addEventListener('keyup', clearSpace);
    window.addEventListener('blur', clearSpace);
    return () => {
      window.removeEventListener('keyup', clearSpace);
      window.removeEventListener('blur', clearSpace);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if ((event.target as Element).closest('.board-controls')) return;
      setMenu(false);
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [menu]);

  function changeZoom(zoom: number) {
    navigation.commit(zoomAt(navigation.read(), { x: size.width / 2, y: safeBottom() / 2 }, zoom));
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const element = event.target as HTMLElement;
    if (element.closest('textarea,input,[contenteditable]')) return;
    const key = event.key.toLowerCase();
    if (tool === 'prompt' && key === 'enter' && element === view.current) {
      event.preventDefault();
      const point = toWorld({ x: size.width / 2 - 100, y: safeBottom() / 2 - 60 }, navigation.read());
      editNewText({ id: crypto.randomUUID(), kind: 'prompt', points: [point] });
      return;
    }
    if (key === 'escape') {
      if (menu) setMenu(false);
      else if (noteDraft) cancelNote();
      else if (tool !== 'select') setTool('select');
      else { setCanvasSelection(new Set()); setMarks([]); onActive(null); }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && key === 'z') {
      event.preventDefault();
      replay(event.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && key === 'y') {
      event.preventDefault();
      replay('redo');
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    if ((key === 'delete' || key === 'backspace') && !event.repeat && !event.altKey && !menu) {
      const jobId = element.closest<HTMLElement>('[data-board-job]')?.dataset.boardJob;
      if (jobId) {
        event.preventDefault();
        const job = jobs.find(job => job.id === jobId);
        if (job) deleteJob(job);
        return;
      }
      const selectedMarks = new Set(marks);
      const markIds = annotations.filter(mark => selectedMarks.has(mark.id)).map(mark => mark.id);
      const imageIds = [...selection].filter(id => rects[id]);
      if (imageIds.length || markIds.length) {
        event.preventDefault();
        props.history.record(onDelete(imageIds, markIds));
        if (imageIds.length) setCanvasSelection(new Set());
        if (markIds.length) {
          setMarks([]);
          if (noteDraft && selectedMarks.has(noteDraft.id)) setNoteDraft(null);
        }
        view.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (key === ' ' && element === view.current) { event.preventDefault(); space.current = true; return; }
    if (key === '+' || key === '=') { event.preventDefault(); changeZoom(navigation.read().zoom * 1.25); return; }
    if (key === '-') { event.preventDefault(); changeZoom(navigation.read().zoom / 1.25); return; }
    if (key === '0') { event.preventDefault(); navigation.commit(DEFAULT_CAMERA); return; }
    const direction = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
    if (direction && !element.closest('button:not([data-board-image], [data-board-resize], [data-board-metaphor], [data-board-pending-job])')) {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 2;
      const [dx, dy] = direction.map(value => value * step);
      const metaphor = annotations.find(mark => mark.id === element.dataset.boardMetaphor);
      if (metaphor) {
        commit({ markPoints: { [metaphor.id]: metaphor.points.map(point => ({x:point.x+dx,y:point.y+dy})) } });
        return;
      }
      const id = element.dataset.boardImage ?? element.dataset.boardResize ?? element.dataset.boardPendingJob;
      const rect = id ? moveRects[id] : undefined;
      if (id && rect) {
        const width = Math.max(32, rect.width + dx + dy);
        const update = !pendingRects[id] && (event.altKey || element.dataset.boardResize)
          ? { ...rect, width, height: rect.height * width / rect.width }
          : { ...rect, x: rect.x + dx, y: rect.y + dy };
        commit({ positions: { [id]: update } });
      } else {
        const current = navigation.read();
        navigation.commit({ ...current, x: current.x - dx * 10, y: current.y - dy * 10 });
      }
      return;
    }
    if (event.altKey) return;
    const choice = TOOLS.find(item => item.key.toLowerCase() === key);
    if (choice) { event.preventDefault(); setTool(choice.id); }
  }

  function deleteJob(job: JobCard) {
    if (!job.onDelete) return;
    props.history.record(job.onDelete());
    view.current?.focus({ preventScroll: true });
  }

  const selectedImages = items.filter(item => selection.has(item.id));
  const selectedIds = selectedImages.map(item => item.id);
  const unattachedSelected = selectedIds.filter(id => !attachments.includes(id));
  const groupBounds = useMemo(() => {
    if (selectedImages.length < 2) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const item of selectedImages) {
      const world = boardRect(item.id, item.generationId);
      if (!world) continue;
      const r = toScreen(world, camera);
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      if (r.x + r.width > maxX) maxX = r.x + r.width;
      if (r.y + r.height > maxY) maxY = r.y + r.height;
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }, [selectedImages, camera, rects, gesture.preview.positions]);

  const visualMarks = annotations.filter(mark => !mark.metaphor && mark.kind !== 'prompt' && marks.includes(mark.id));

  async function flatten() {
    if (flattening) return;
    setFlattening(true);
    setError('');
    try {
      const { file, point } = await flattenReference(selectedImages, rects, visualMarks);
      await onFlatten(file, point);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The canvas reference could not be attached.');
    } finally {
      setFlattening(false);
    }
  }

  function cancelNote() {
    if (noteDraft?.newMark) setMarks(previous => previous.filter(id => id !== noteDraft.id));
    setNoteDraft(null);
    view.current?.focus({ preventScroll: true });
  }

  const editedMark = noteDraft?.newMark ?? annotations.find(mark => mark.id === noteDraft?.id);
  const emptyPromptBlock = editedMark?.kind === 'prompt' && !(noteDraft?.text ?? editedMark.text)?.trim();

  function saveNote() {
    if (!noteDraft || emptyPromptBlock) return;
    const { id, text, newMark } = noteDraft;
    if (newMark) commit({ annotations: [...annotations, { ...newMark, text }] });
    else if (text !== undefined) commit({ annotations: annotations.map(mark => mark.id === id ? { ...mark, text } : mark) });
    setNoteDraft(null);
    view.current?.focus({ preventScroll: true });
  }

  const hasGroup = visualMarks.length > 0 || selectedImages.length > 1;
  const surface: BoardStyle = { '--board-width': `${size.width}px`, '--board-height': `${size.height}px` };
  return <div
    ref={view} className="board board-canvas" aria-label="Canvas" role="region" tabIndex={disabled ? -1 : 0}
    inert={disabled || undefined} data-tool={tool} onKeyDown={keyboard} style={surface}
    onPointerDown={event => {
      navigation.finishWheel();
      if (!(event.target as Element).closest('.board-controls')) gesture.onPointerDown(event);
    }}
    onPointerMove={gesture.onPointerMove}
    onPointerUp={gesture.onPointerUp} onPointerCancel={gesture.onPointerCancel}
    onLostPointerCapture={gesture.onPointerCancel}
  >
    <div className="board-content" ref={content}>
    {items.filter(item => boardRect(item.id)).map(item => {
      const rect = toScreen(boardRect(item.id, item.generationId)!, camera);
      const index = attachments.indexOf(item.id);
      const inPrompt = index >= 0;
      const selected = selection.has(item.id);
      const isActive = item.id === active && selected && selectedImages.length === 1 && !disabled;
      const needsReview = item.needsReview ?? 0;
      const unavailable = item.reviewStatus === 'failed';
      const pending = item.reviewStatus === 'pending';
      const reviewState = pending ? 'pending' : unavailable ? 'unavailable' : needsReview ? 'warn' : 'pass';
      const reviewStatus = pending ? 'Checking against your style' : unavailable ? 'Checks unavailable' : needsReview ? `${needsReview} ${needsReview === 1 ? 'check' : 'checks'} to look at` : 'All checks passed';
      const toolbarHalf = Math.min(size.width - 16, (item.candidate ? 104 : 0) + 70 + (onTogglePin ? 30 : 0) + 8) / 2;
      const ctxLeft = clamp(rect.width / 2, 8 + toolbarHalf - rect.x, size.width - 8 - toolbarHalf - rect.x);
      const label = item.name + (inPrompt ? `, image ${index + 1}` : '');
      return <div className={`tile board-tile${selected ? ' sel' : ''}${isActive ? ' active' : ''}${highlighted === item.id ? ' hl' : ''}${flash === item.id ? ' flash' : ''}`}
        key={item.id} data-id={item.id} style={boxStyle(rect)}
        onPointerEnter={inPrompt ? () => onHighlight(item.id) : undefined}
        onPointerLeave={inPrompt ? () => onHighlight(null) : undefined}>
        <button type="button" ref={element => { if (element) tiles.current.set(item.id, element); else tiles.current.delete(item.id); }}
          className="board-tile-hit" aria-label={label} data-tip={item.name} aria-pressed={selected} data-board-image={item.id}
          onFocus={event => { if (event.currentTarget.matches(':focus-visible')) locate(item.id, false); }}
          onClick={event => { if (event.detail === 0) selectImage(item.id, event.shiftKey); }}>
          <img src={item.url} alt="" draggable={false} decoding="async" />
        </button>
        {inPrompt && (tool === 'select'
          ? <button type="button" className="n board-prompt-index" tabIndex={-1}
            aria-label={`Remove prompt image ${index + 1}`} data-tip="Remove from prompt"
            onClick={() => onToggle(item.id)}>{index + 1}</button>
          : <span className="n" aria-hidden="true">{index + 1}</span>)}
        {tool === 'select' && <button type="button"
          className={`board-prompt-toggle${inPrompt ? ' attached' : ''}`}
          aria-label={inPrompt ? `Remove ${item.name} from prompt` : `Add ${item.name} to prompt`}
          aria-pressed={inPrompt}
          data-tip={inPrompt ? 'Remove from prompt' : 'Add to prompt'}
          onClick={() => onToggle(item.id)}>
          <Icon name={inPrompt ? 'check' : 'plus'} />
        </button>}
        {item.kept ? <span className="mark kept" aria-label="Kept" role="img" data-tip="Kept"><Icon name="check" /></span>
          : item.id === target && item.hasArea && <span className="mark area" aria-label="Has an edit area" role="img" data-tip="Has an edit area"><Icon name="brush" /></span>}
        {item.candidate && !item.seen && <span className="dot" role="img" aria-label="New result" data-tip="New result" />}
        {pinned.has(item.id) && <span className="board-pinned-mark" role="img" aria-label="Pinned" data-tip="Pinned"><PinIcon /></span>}
        {isActive && <div className="ctx image-actions" role="toolbar" aria-label={item.name} data-tile={item.id} style={{ left: ctxLeft, maxWidth: Math.max(0, size.width - 16) }}>
          {item.candidate && <button type="button" className="btn lead review-action" data-review={reviewState}
            aria-label={`Review, ${reviewStatus}`} data-tip={reviewStatus} onClick={() => onReview(item.id)}>
            <Icon name="eye" />Review
            <span className="review-status" aria-hidden="true">
              {reviewState === 'pass' ? <Icon name="check" /> : reviewState === 'pending' ? <span className="review-spinner" /> : reviewState === 'warn' ? needsReview : '!'}
            </span>
          </button>}
          <button type="button" className="btn lead" data-tip="Paint an area to change, or sketch notes" onClick={() => onEdit(item.id)}>
            <Icon name="brush" />Edit
          </button>
          {onTogglePin && <button type="button" className="btn icon" aria-pressed={pinned.has(item.id)}
            aria-label={`${pinned.has(item.id) ? 'Unpin' : 'Pin'} ${item.name}`} data-tip={pinned.has(item.id) ? 'Unpin image' : 'Pin image'}
            onClick={() => onTogglePin(item.id)}><PinIcon /></button>}
        </div>}
        {selected && tool === 'select' && <button type="button" className="board-resize" data-board-resize={item.id} aria-label={`Resize ${item.name}`} data-tip="Resize (arrow keys)" />}
      </div>;
    })}
    {jobs.map(job => {
      const pending = job.status === 'pending';
      const selected = pending && selection.has(job.id);
      const rect = pending ? boardRect(job.id) ?? job.rect : job.rect;
      return <div key={job.id} className={selected ? 'board-job-tile board-job-selected' : 'board-job-tile'}
        data-board-job={job.id} style={boxStyle(toScreen(rect, camera))}>
        <button type="button" className={pending ? 'board-job board-job-pending' : 'board-job'} title={pending ? undefined : job.status}
          ref={element => {
            if (element && pending) tiles.current.set(job.id, element);
            else tiles.current.delete(job.id);
          }}
          data-board-pending-job={pending ? job.id : undefined}
          aria-pressed={pending ? selected : undefined}
          aria-label={pending ? `Pending image: ${job.label}` : undefined} aria-busy={pending || undefined}
          onFocus={pending ? event => {
            pendingFocus.current = {id: job.id, tile: event.currentTarget};
            if (event.currentTarget.matches(':focus-visible')) locate(job.id, false);
          } : undefined}
          onBlur={pending ? event => {
            if (event.relatedTarget && pendingFocus.current?.tile === event.currentTarget) pendingFocus.current = null;
          } : undefined}
          onClick={pending ? event => {
            if (event.detail === 0) selectImage(job.id, event.shiftKey);
          } : job.onOpen}>
        {pending ? <PendingHalftone /> : <><Icon name="doc" /><span>{job.label}</span><small>{job.status}</small></>}
        </button>
        {job.onDelete && <button type="button" className="btn icon board-job-delete" aria-label={`Remove ${job.label} from canvas`}
          data-tip="Remove from canvas (⌫)" onClick={() => deleteJob(job)}><Icon name="trash" /></button>}
      </div>;
    })}
    <svg className="board-drawings" aria-hidden="true">
      <g transform={`translate(${camera.x},${camera.y}) scale(${camera.zoom})`}>
        {displayMarks.map(mark => {
          const sourceId = mark.metaphor?.briefId;
          const source = sourceId && sources.get(sourceId);
          return source && <path key={mark.id} className="metaphor-wire" data-metaphor-wire={mark.id}
            data-selected={props.selectedMetaphor === mark.id || props.selectedMetaphor === sourceId || undefined}
            d={metaphorWire(source, markRect(mark))}/>;
        })}
        {displayMarks.map(mark => <BoardMarkArt mark={mark} key={mark.id} />)}
        {gesture.preview.drawing && <BoardMarkArt mark={gesture.preview.drawing} />}
      </g>
    </svg>
    {displayMarks.map(mark => {
      if (mark.metaphor) {
        const bounds = markRect(mark);
        const rect = toScreen(bounds, camera);
        const selected = props.selectedMetaphor === mark.id || marks.includes(mark.id);
        return <div key={mark.id} className="board-mark metaphor-canvas-card"
          data-metaphor-id={mark.id} data-metaphor-kind={mark.metaphor.kind}
          style={{...boxStyle(rect),width:bounds.width,height:bounds.height,transform:`scale(${camera.zoom})`}}>
          <MetaphorCard id={mark.id} data={mark.metaphor} selected={selected}
            status={props.metaphorStatus[mark.id]} onOpen={() => {
              setMarks([mark.id]); setCanvasSelection(new Set()); onActive(null); props.onSelectMetaphor(mark.id);
            }}/>
        </div>;
      }
      const isPrompt = mark.kind === 'prompt';
      const selected = marks.includes(mark.id), isNote = mark.kind === 'note' || isPrompt;
      const linked = isPrompt && !!promptBlockIds?.includes(mark.id);
      const textLabel = isPrompt ? `Prompt block: ${promptBlockLabel(mark.text ?? '')}`
        : mark.text ? `Note: ${mark.text}` : 'Empty note';
      if (!(selected || isNote)) return null;
      const rect = toScreen(markRect(mark), camera);
      const editing = noteDraft?.id === mark.id && isNote;
      const showEdit = isNote && selected && !editing
        && rect.x < size.width && rect.x + rect.width > 0 && rect.y < size.height && rect.y + rect.height > 0;
      const style: BoardStyle = {
        ...(!editing && boxStyle(rect)),
        ...(isNote && {
          '--note-x': `${rect.x}px`, '--note-y': `${rect.y}px`,
          '--note-width': `${rect.width}px`, '--note-height': `${rect.height}px`,
        }),
        '--mark-zoom': editing ? clamp(camera.zoom, 1, 1.25) : camera.zoom,
      };
      return <div key={mark.id} className={`board-mark${isNote ? ' board-note' : ''}${selected ? ' board-mark-selected' : ''}${editing ? ' board-note-editing' : ''}${isPrompt ? ' board-prompt-block' : ''}${flash === mark.id ? ' flash' : ''}`}
        style={style}
        onDoubleClick={isPrompt && tool === 'select' && !editing ? () => {
          setMarks([mark.id]); setNoteDraft({ id: mark.id });
        } : undefined}>
        {isNote && (editing
          ? <textarea aria-label={isPrompt ? "Prompt text" : "Note"} autoFocus value={noteDraft.text ?? mark.text ?? ''}
            onChange={event => setNoteDraft({ ...noteDraft, text: event.currentTarget.value })}
            onKeyDown={event => {
              if (event.key === 'Escape') { event.stopPropagation(); cancelNote(); }
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') saveNote();
            }} />
          : <button type="button" className="board-note-text" aria-label={textLabel}
            onFocus={isPrompt ? event => {
              if (event.currentTarget.matches(':focus-visible')) locate(mark.id, false);
            } : undefined}
            onClick={event => {
              if (event.detail === 0) { setMarks([mark.id]); setNoteDraft({ id: mark.id }); }
            }}>{mark.text}</button>)}
        {isPrompt && !editing && (tool === 'select' || linked) && <button type="button"
          className={`board-prompt-toggle${linked ? ' attached' : ''}`}
          aria-label={linked ? 'Remove from prompt' : 'Add to prompt'}
          data-tip={linked ? 'Remove from prompt' : 'Add to prompt'}
          aria-pressed={linked} onDoubleClick={event => event.stopPropagation()}
          onClick={() => onTogglePromptBlock(mark.id)}><Icon name={linked ? 'check' : 'plus'} /></button>}
        {showEdit && <button type="button" className="btn icon board-note-action"
          aria-label={isPrompt ? `Edit prompt block: ${promptBlockLabel(mark.text ?? '')}` : 'Edit note'}
          data-tip={isPrompt ? 'Edit prompt block' : 'Edit note'}
          onClick={() => setNoteDraft({ id: mark.id })}><Icon name="pen" /></button>}
        {editing && <button type="button" className="btn primary board-note-action" disabled={emptyPromptBlock} onClick={saveNote}>Done</button>}
      </div>;
    })}
    {groupBounds && tool === "select" && !disabled && !gesture.preview.positions && <div
      className="ctx board-group-ctx"
      role="toolbar"
      aria-label={`${selectedImages.length} selected images`}
      style={{
        left: clamp(groupBounds.maxX, 180, Math.max(180, size.width - 12)),
        top: clamp(groupBounds.minY - 8, 56, Math.max(56, size.height - 96)),
      }}>
      {unattachedSelected.length > 0 ? <button type="button" className="btn lead"
        onClick={() => props.onAttachMany(unattachedSelected)}>
        <Icon name="plus" />Add to prompt
      </button> : <button type="button" className="btn lead" onClick={() => props.onDetachMany(selectedIds)}>
        <Icon name="x" />Remove from prompt
      </button>}
    </div>}
    {gesture.preview.marquee && <div className="board-marquee" style={boxStyle(toScreen(gesture.preview.marquee, camera))} />}
    </div>
    <BoardToolbar tool={tool} onTool={setTool} menu={menu} onMenu={setMenu}
      zoom={camera.zoom} canUndo={history.undo.length > 0} canRedo={history.redo.length > 0} hasGroup={hasGroup} flattening={flattening}
      onUndo={() => replay('undo')} onRedo={() => replay('redo')}
      onZoom={factor => changeZoom(navigation.read().zoom * factor)} onReset={() => navigation.commit(DEFAULT_CAMERA)}
      onFlatten={flatten} error={error} onDismissError={() => setError('')} />
  </div>;
});
