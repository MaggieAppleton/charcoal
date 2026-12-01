import {generationLocations, intersects, nearestFreeRect, type Point, type Rect} from './board-geometry'

export const METAPHOR_SIZE = {
  brief: {width: 144, height: 36},
  option: {width: 224, height: 96},
}

const gap = 20
const runHeight = (count: number) => count * (METAPHOR_SIZE.option.height + gap) - gap

export function briefLocation(view: Rect, obstacles: Rect[]): Point {
  const width = METAPHOR_SIZE.brief.width + 2 * gap + METAPHOR_SIZE.option.width
  const height = runHeight(3)
  const group = nearestFreeRect({x: view.x + (view.width - width)/2,
    y: view.y + (view.height - height)/2, width, height}, obstacles, gap, view)
  if (group) return {x: group.x, y: group.y + (height - METAPHOR_SIZE.brief.height)/2}
  const [{x,y}] = generationLocations([METAPHOR_SIZE.brief], obstacles, view, undefined, gap)
  return {x,y}
}

export function optionLocations(source: Rect, count: number, obstacles: Rect[], view?: Rect): Point[] {
  const height = runHeight(count)
  const width = METAPHOR_SIZE.option.width
  const preferred = view && !intersects(source, view)
    ? {x: view.x + (view.width - width)/2, y: view.y + (view.height - height)/2}
    : {x: source.x + source.width + 2 * gap, y: source.y + (source.height - height)/2}
  const column = nearestFreeRect({...preferred, width, height}, obstacles, gap, view)
  if (!column && view) {
    const sizes = Array.from({length: count}, () => METAPHOR_SIZE.option)
    return generationLocations(sizes, obstacles, view, source, gap).map(({x,y}) => ({x,y}))
  }
  return Array.from({length: count}, (_,index) => ({
    x: column!.x, y: column!.y + index * (METAPHOR_SIZE.option.height + gap),
  }))
}

export function promptLocation(option: Rect, size: Rect, obstacles: Rect[]): Point {
  const {x,y} = nearestFreeRect({...size, x: option.x + option.width + 2 * gap, y: option.y}, obstacles, gap)!
  return {x,y}
}

export function metaphorWire(source: Rect, option: Rect) {
  const center = (r: Rect) => ({x: r.x + r.width/2, y: r.y + r.height/2})
  const a = center(source), b = center(option)
  const dx = b.x - a.x, dy = b.y - a.y
  const horizontal = Math.abs(dx) >= (source.width + option.width)/2 || Math.abs(dy) < (source.height + option.height)/2
  if (horizontal) {
    const side = Math.sign(dx) || 1
    const start = a.x + side * source.width/2, end = b.x - side * option.width/2
    const mid = (start + end)/2
    return `M ${start} ${a.y} C ${mid} ${a.y}, ${mid} ${b.y}, ${end} ${b.y}`
  }
  const side = Math.sign(dy)
  const start = a.y + side * source.height/2, end = b.y - side * option.height/2
  const mid = (start + end)/2
  return `M ${a.x} ${start} C ${a.x} ${mid}, ${b.x} ${mid}, ${b.x} ${end}`
}
