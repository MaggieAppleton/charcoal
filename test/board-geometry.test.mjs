import assert from 'node:assert/strict';
import test from 'node:test';
import { generationLocations, imageRects, intersects, placeCopiedGroup, placeImages, toScreen, toWorld, zoomAt } from '../src/board-geometry.ts';

test('zoom keeps the world point under the pointer at either zoom limit', () => {
  const camera = { x: -100, y: 240, zoom: 2 };
  const point = { x: 370, y: 408 };
  const from = toWorld(point, camera);
  for (const zoom of [.001, .5, 2, 10]) {
    const next = toWorld(point, zoomAt(camera, point, zoom));
    assert.ok(Math.abs(next.x - from.x) < 1e-8);
    assert.ok(Math.abs(next.y - from.y) < 1e-8);
  }
  assert.deepEqual(toScreen({ ...from, width: 40, height: 20 }, camera),
    { ...point, width: 80, height: 40 });
});

test('introductory artwork matches the desktop and narrow composition', () => {
  const items = [
    { id: 'layout', seedGroup: 'A', shape: 'tall' },
    { id: 'swatches', seedGroup: 'A', shape: 'square' },
    { id: 'walkers', seedGroup: 'B' },
    { id: 'leaves', seedGroup: 'B' },
    { id: 'grain', seedGroup: 'B', shape: 'tall' },
    ...Array.from({ length: 4 }, (_, index) => ({ id: 's' + index, seedGroup: 'Stream' })),
    ...Array.from({ length: 3 }, (_, index) => ({ id: 'h' + index, seedGroup: 'Hill' })),
  ];
  const wide = imageRects(items, {}, 1408);
  assert.deepEqual({ ...wide.s0, x: Math.round(wide.s0.x * 10) / 10 }, { x: 531.2, y: 72, width: 176, height: 99 });
  assert.deepEqual(wide.h0, { ...wide.s0, y: 215 });
  assert.ok(Math.abs(wide.layout.x - 154.8) < 1e-8);
  assert.ok(Math.abs(wide.layout.width - 123.2) < 1e-8);
  const narrow = imageRects(items, { s0: wide.s0 }, 358);
  assert.deepEqual(narrow.s0, wide.s0);
  assert.equal(narrow.layout.x, 16);
  assert.equal(narrow.layout.y, 60);
  assert.equal(narrow.walkers.x, 184);
  assert.equal(narrow.s3.x, 16);
  assert.ok(narrow.s3.y > narrow.s2.y);
  assert.ok(narrow.h0.y > narrow.s3.y);
});

test('batch placement keeps aspect ratios, wraps and clears occupied rectangles', () => {
  const rects = placeImages([
    { id: 'portrait', width: 200, height: 400 },
    { id: 'square', width: 200, height: 200 },
    { id: 'wide', width: 1000, height: 100 },
    { id: 'last', width: 500, height: 800 },
  ], { x: 100, y: 60 }, [{ x: 70, y: 50.005, width: 110, height: 84.019 }]);
  assert.ok(rects.portrait.y >= 50.005 + 84.019 + 12);
  assert.equal(rects.portrait.width / rects.portrait.height, .5);
  assert.ok(Math.abs(rects.wide.width / rects.wide.height - 10) < 1e-8);
  assert.equal(rects.last.x, 100);
  assert.ok(rects.last.y >= rects.portrait.y + rects.portrait.height + 12);
});

test('generation fills visible free space before using space beyond the viewport', () => {
  const view = { x: -1200, y: 400, width: 360, height: 284 };
  const occupied = [{ ...view, x: view.x + 120, width: 110 }];
  const attachedOffscreen = { x: 340, y: 40, width: 176, height: 120 };
  const sizes = Array.from({ length: 4 }, () => ({ width: 100, height: 120 }));
  const results = generationLocations(sizes, occupied, view, attachedOffscreen);
  assert.equal(results.length, sizes.length);
  for (const [index, result] of results.entries()) {
    assert.ok(result.x >= view.x && result.x + result.width <= view.x + view.width);
    assert.ok(result.y >= view.y && result.y + result.height <= view.y + view.height);
    assert.deepEqual({ width: result.width, height: result.height }, sizes[index]);
    assert.ok(![...occupied, ...results.slice(0, index)].some(rect => intersects(rect, result)));
  }
});

test('generation at a full viewport clears the nearby edge without overlap', () => {
  const view = { x: 250, y: -900, width: 310, height: 150 };
  const [result] = generationLocations([{ width: 140, height: 90 }], [view], view);
  assert.ok(!intersects(result, view));
  assert.equal(result.y, view.y - result.height - 12);
});

test('placeCopiedGroup centers cross-board groups and preserves relative layout and sizes', () => {
  const source = [
    { x: 100, y: 80, width: 140, height: 100 },
    { x: 270, y: 120, width: 180, height: 120 },
  ];
  const view = { x: 0, y: 0, width: 1000, height: 600 };
  const placed = placeCopiedGroup(source, [], view, false);
  assert.equal(placed.length, 2);
  // Group bounding box: width = (270+180)-100 = 350, height = (120+120)-80 = 160
  // Centered in 1000x600 -> origin (325, 220)
  assert.deepEqual(placed[0], { x: 325, y: 220, width: 140, height: 100 });
  assert.deepEqual(placed[1], { x: 495, y: 260, width: 180, height: 120 });
  // Relative vector and sizes preserved exactly
  assert.equal(placed[1].x - placed[0].x, source[1].x - source[0].x);
  assert.equal(placed[1].y - placed[0].y, source[1].y - source[0].y);
});

test('placeCopiedGroup avoids existing obstacles on another board while keeping group intact', () => {
  const source = [
    { x: 0, y: 0, width: 100, height: 80 },
    { x: 120, y: 20, width: 100, height: 80 },
  ];
  const view = { x: 0, y: 0, width: 1000, height: 600 };
  const obstacle = { x: 400, y: 240, width: 200, height: 120 };
  const placed = placeCopiedGroup(source, [obstacle], view, false);
  const groupBox = {
    x: placed[0].x,
    y: placed[0].y,
    width: placed[1].x + placed[1].width - placed[0].x,
    height: placed[1].y + placed[1].height - placed[0].y,
  };
  assert.ok(!intersects(groupBox, obstacle));
  assert.equal(placed[1].x - placed[0].x, 120);
  assert.equal(placed[1].y - placed[0].y, 20);
});

test('placeCopiedGroup offsets same-board pastes in view and cascades on repeat', () => {
  const source = [
    { x: 100, y: 100, width: 120, height: 90 },
    { x: 240, y: 140, width: 100, height: 80 },
  ];
  const view = { x: 0, y: 0, width: 1000, height: 600 };
  const first = placeCopiedGroup(source, source, view, true);
  assert.deepEqual(first[0], { x: 124, y: 124, width: 120, height: 90 });
  assert.deepEqual(first[1], { x: 264, y: 164, width: 100, height: 80 });

  const second = placeCopiedGroup(source, [...source, ...first], view, true);
  assert.deepEqual(second[0], { x: 148, y: 148, width: 120, height: 90 });
  assert.deepEqual(second[1], { x: 288, y: 188, width: 100, height: 80 });
});

test('placeCopiedGroup centers same-board paste when original group is off-screen', () => {
  const source = [{ x: -1200, y: -900, width: 160, height: 100 }];
  const view = { x: 100, y: 100, width: 800, height: 500 };
  const [placed] = placeCopiedGroup(source, source, view, true);
  assert.deepEqual(placed, { x: 420, y: 300, width: 160, height: 100 });
});
