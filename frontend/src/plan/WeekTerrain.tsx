import { memo } from 'react'

// The approved A drawing uses a fixed coordinate system, stretched to seven columns.
const width = 1120
const step = width / 7
type Point = [number, number]

function contour(knots: Point[]) {
  let segment = 0
  return (x: number) => {
    while (segment < knots.length - 2 && x > knots[segment + 1][0]) segment++
    const [x0, y0] = knots[segment]
    const [x1, y1] = knots[segment + 1]
    const t = (x - x0) / (x1 - x0)
    return y0 + (y1 - y0) * t * t * (3 - 2 * t)
  }
}

function ridges(points: Point[]) {
  // A fixed seed keeps the paper texture stable when the workload changes.
  let seed = 1946
  function noise(scale: number) {
    const grid = Array.from({ length: Math.ceil(width / scale) + 2 }, () => {
      seed = seed * 16807 % 2147483647
      return seed / 2147483647 * 2 - 1
    })
    return (x: number) => {
      const i = Math.floor(x / scale)
      return grid[i] + (grid[i + 1] - grid[i]) * (x / scale - i)
    }
  }

  function layer(knots: Point[], offset: number, roughness: number) {
    const profile = contour(knots)
    const texture = [41, 20, 9, 4, 2, 1].map(noise)
    let path = 'M-2,108'
    for (let x = 0; x <= width; x++) {
      const grain = texture.reduce((sum, f, j) => sum + f(x) * .66 ** j, 0)
      path += 'L' + x + ',' + (profile(x) + offset + roughness * grain).toFixed(2)
    }
    return path + 'L1122,106Z'
  }

  const distant: Point[] = [[0,62],[95,39],[165,59],[200,51],[285,63],[348,34],[400,52],[460,49],
    [529,70],[673,38],[703,57],[820,72],[857,63],[940,88],[1070,57],[1120,61]]
  const main: Point[] = [[0,79], ...points, [width,75]]
  const near: Point[] = [[0,90],[124,65],[179,85],[255,82],[315,90],[544,68],[655,80],[751,59],
    [813,71],[890,95],[960,91],[1059,73],[1120,68]]
  return <>
    {Array.from({ length: 4 }, (_, i) => <path key={i} d={layer(distant, i * 2, 9)} opacity=".32" fill="url(#week-mist)" />)}
    {Array.from({ length: 8 }, (_, i) => <path key={i} d={layer(main, 5 + i * 2.4, 6.3)} opacity={i === 0 ? .4 : .2} fill="url(#week-ink)" />)}
    {Array.from({ length: 3 }, (_, i) => <path key={i} d={layer(near, i, 4)} opacity=".4" fill="url(#week-bronze)" />)}
  </>
}

// Date selection only changes the button. Reuse the terrain until one of the seven heights changes.
export const WeekTerrain = memo(function WeekTerrain({ heights }: { heights: number[] }) {
  const points: Point[] = heights.map((y, i) => [(i + .5) * step, y])
  const empty = heights.every(y => y === 90)
  let curve = 'M' + points[0].join(',')
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]
    const [x, y] = points[i]
    curve += 'C' + (x0 + step / 3) + ',' + y0 + ' ' + (x - step / 3) + ',' + y + ' ' + x + ',' + y
  }
  return <div className={empty ? 'terrain empty' : 'terrain'} aria-hidden="true">
    <svg viewBox="-11.2 0 1142.4 100" preserveAspectRatio="none" fill="none">
      <defs>
        <linearGradient id="week-mist" x2="0" y2="1">
          <stop stopColor="#638985" stopOpacity=".55" /><stop offset=".93" stopColor="#9daea1" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="week-ink" x2="0" y2="1">
          <stop stopColor="#384e4e" stopOpacity=".76" /><stop offset=".55" stopColor="#61807b" stopOpacity=".36" />
          <stop offset="1" stopColor="#90aaa3" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="week-bronze" x2="0" y2="1">
          <stop stopColor="#8c764b" stopOpacity=".47" /><stop offset=".85" stopColor="#e2caa0" stopOpacity="0" />
        </linearGradient>
      </defs>
      {!empty && ridges(points)}
      <path d={curve} stroke="#485e54" opacity=".91" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
    </svg>
  </div>
}, (before, after) => before.heights.every((y, i) => y === after.heights[i]))
