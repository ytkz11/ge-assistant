export const TILE_SIZE = 256
const MAX_TILES_PER_IMAGE = 256
const MAX_SIDE_TILES = 8192 / TILE_SIZE
const MAX_MERCATOR_LAT = 85.0511287798066
const HALF_WORLD_METRES = Math.PI * 6378137

export function latLngToTile(lat, lng, zoom) {
  const count = 2 ** zoom
  const radians = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat)) * Math.PI / 180
  const x = Math.floor((lng + 180) / 360 * count)
  const y = Math.floor((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * count)
  return {
    x: ((x % count) + count) % count,
    y: Math.max(0, Math.min(count - 1, y))
  }
}

export function latLngToEarthTile(lat, lng, zoom) {
  const count = 2 ** zoom
  const x = Math.floor((lng + 180) / 360 * count)
  const y = count - 1 - Math.floor((lat + 180) / 360 * count)
  return { x: ((x % count) + count) % count, y }
}

export function getExportGrid({ north, south, west, east }, zoom, provider = 'wayback') {
  if (![north, south, west, east].every(Number.isFinite) ||
      north <= south || east <= west || east - west > 360 ||
      !Number.isInteger(zoom) || zoom < 1 || zoom > 21) return null

  const count = 2 ** zoom
  const geographic = provider === 'google'
  if (geographic && (north > 90 || south < -90)) return null
  const top = geographic
    ? Math.floor((180 - north) / 360 * count)
    : latLngToTile(north, west, zoom).y
  const bottom = geographic
    ? Math.min(count - 1, Math.ceil((180 - south) / 360 * count) - 1)
    : latLngToTile(south, west, zoom).y
  // Keep columns unwrapped so selections crossing 180 degrees stay contiguous.
  const left = Math.floor((west + 180) / 360 * count)
  const right = Math.ceil((east + 180) / 360 * count) - 1
  const columns = right - left + 1
  const rows = bottom - top + 1
  if (columns <= 0 || rows <= 0) return null
  // Keep small exports intact, including long, narrow selections.
  const single = columns * rows <= MAX_TILES_PER_IMAGE && Math.max(columns, rows) <= MAX_SIDE_TILES
  const side = Math.floor(Math.sqrt(MAX_TILES_PER_IMAGE))
  const partWidth = single ? columns : Math.min(columns, side)
  const partHeight = single ? rows : Math.min(rows, side)
  const partsAcross = Math.ceil(columns / partWidth)
  const partsDown = Math.ceil(rows / partHeight)
  const halfWorld = geographic ? 180 : HALF_WORLD_METRES
  const scale = 2 * halfWorld / (count * TILE_SIZE)
  return {
    left, right, top, bottom, scale, geographic,
    width: columns * TILE_SIZE, height: rows * TILE_SIZE, total: columns * rows,
    partWidth, partHeight, partsAcross, partsDown, partCount: partsAcross * partsDown,
    west: left * TILE_SIZE * scale - halfWorld,
    north: halfWorld - top * TILE_SIZE * scale
  }
}

// Calculate only the requested part so even a world-sized preview stays cheap.
export function getExportPart(grid, index) {
  if (!Number.isInteger(index) || index < 0 || index >= grid.partCount) {
    throw new RangeError('分片编号无效')
  }
  const dx = index % grid.partsAcross * grid.partWidth
  const dy = Math.floor(index / grid.partsAcross) * grid.partHeight
  const left = grid.left + dx
  const top = grid.top + dy
  const right = Math.min(grid.right, left + grid.partWidth - 1)
  const bottom = Math.min(grid.bottom, top + grid.partHeight - 1)
  const columns = right - left + 1
  const rows = bottom - top + 1
  return {
    left, right, top, bottom, scale: grid.scale, geographic: grid.geographic,
    width: columns * TILE_SIZE, height: rows * TILE_SIZE, total: columns * rows,
    west: grid.west + dx * TILE_SIZE * grid.scale,
    north: grid.north - dy * TILE_SIZE * grid.scale
  }
}

export function partName(index, format) {
  return `part_${String(index + 1).padStart(4, '0')}.${format}`
}

export function geoTiffMetadata(grid) {
  return {
    width: grid.width,
    height: grid.height,
    ModelTiepoint: [0, 0, 0, grid.west, grid.north, 0],
    ModelPixelScale: [grid.scale, grid.scale, 0],
    GTRasterTypeGeoKey: 1,
    ...(grid.geographic
      ? { GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326 }
      : { GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 3857, ProjLinearUnitsGeoKey: 9001 }),
    PhotometricInterpretation: 2,
    BitsPerSample: [8, 8, 8, 8],
    SamplesPerPixel: 4,
    ExtraSamples: [2]
  }
}

export function selectDatedTile(entries, targetDate, nearest = false) {
  const exact = entries.find(entry => entry.date === targetDate)
  if (exact || !nearest) return exact
  const target = Date.parse(targetDate)
  return entries.reduce((best, entry) => {
    const distance = Math.abs(Date.parse(entry.date) - target)
    if (!Number.isFinite(distance)) return best
    const bestDistance = best ? Math.abs(Date.parse(best.date) - target) : Infinity
    return distance < bestDistance || (distance === bestDistance && entry.date < best.date)
      ? entry
      : best
  }, undefined)
}
