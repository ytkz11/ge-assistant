import { getExportPart, partName, TILE_SIZE } from './imagery-grid.js'

const TILE_BYTES = TILE_SIZE ** 2 * 4
const SHORT = 3, LONG = 4, DOUBLE = 12, LONG8 = 16

// Classic TIFF has 32-bit offsets. BigTIFF also widens the directory entry
// counts and inline values. All offsets in this writer are little endian.
export function mosaicHeader(grid) {
  const { total, width, height, geographic, scale, west, north } = grid
  const big = 1024 + total * (TILE_BYTES + 8) >= 2 ** 32
  const word = big ? 8 : 4
  const headerSize = Math.ceil((1024 + total * (word + 4)) / 8) * 8
  if (!Number.isSafeInteger(headerSize + total * TILE_BYTES)) throw new Error('影像超出文件偏移范围')
  const view = new DataView(new ArrayBuffer(headerSize))
  const short = (offset, value) => view.setUint16(offset, value, true)
  const long = (offset, value) => view.setUint32(offset, value, true)
  const pointer = big ? (offset, value) => view.setBigUint64(offset, BigInt(value), true) : long
  const ifd = big ? 16 : 8
  short(0, 0x4949)
  short(2, big ? 43 : 42)
  if (big) short(4, 8)
  pointer(big ? 8 : 4, ifd)

  // Entries are sorted by tag. The zero-initialized next IFD pointer ends
  // the directory. Reserve the first KiB for the directory and GeoTIFF keys.
  let entries = 0
  let extra = 512
  function tag(id, type, count) {
    const pos = ifd + (big ? 8 : 2) + entries++ * (4 + 2 * word)
    short(pos, id)
    short(pos + 2, type)
    pointer(pos + 4, count)
    const slot = pos + 4 + word
    const size = count * (type === SHORT ? 2 : type === LONG ? 4 : 8)
    if (size <= word) return slot
    const offset = extra
    pointer(slot, offset)
    extra += Math.ceil(size / 8) * 8
    return offset
  }
  function field(id, type, values) {
    const start = tag(id, type, values.length)
    values.forEach((value, index) => {
      if (type === SHORT) short(start + index * 2, value)
      else if (type === LONG) long(start + index * 4, value)
      else view.setFloat64(start + index * 8, value, true)
    })
  }

  field(256, LONG, [width])
  field(257, LONG, [height])
  field(258, SHORT, [8, 8, 8, 8])
  field(259, SHORT, [1]) // uncompressed
  field(262, SHORT, [2]) // RGB
  field(277, SHORT, [4])
  field(284, SHORT, [1]) // interleaved
  field(322, LONG, [TILE_SIZE])
  field(323, LONG, [TILE_SIZE])
  const offsets = tag(324, big ? LONG8 : LONG, total)
  const counts = tag(325, LONG, total)
  field(338, SHORT, [2]) // unassociated alpha
  field(33550, DOUBLE, [scale, scale, 0])
  field(33922, DOUBLE, [0, 0, 0, west, north, 0])
  field(34735, SHORT, [
    1, 1, 0, geographic ? 3 : 4,
    1024, 0, 1, geographic ? 2 : 1,
    1025, 0, 1, 1,
    ...(geographic ? [2048, 0, 1, 4326] : [3072, 0, 1, 3857, 3076, 0, 1, 9001])
  ])
  if (big) pointer(ifd, entries)
  else short(ifd, entries)

  // Write parts sequentially to disk, but index their tiles in global row order.
  let position = headerSize
  for (let i = 0; i < grid.partCount; i++) {
    const part = getExportPart(grid, i)
    for (let y = part.top; y <= part.bottom; y++) {
      for (let x = part.left; x <= part.right; x++) {
        const index = (y - grid.top) * (width / TILE_SIZE) + x - grid.left
        pointer(offsets + index * word, position)
        long(counts + index * 4, TILE_BYTES)
        position += TILE_BYTES
      }
    }
  }
  return new Uint8Array(view.buffer)
}

// The app saves each part as a single uncompressed RGBA strip. Check it
// before copying so a truncated or unrelated file cannot shift later tiles.
async function readPart(file, part) {
  const { fromArrayBuffer } = await import('geotiff')
  const tiff = await fromArrayBuffer(await file.slice(0, 4096).arrayBuffer())
  const image = await tiff.getImage()
  const dir = image.getFileDirectory()
  const offsets = dir.getValue('StripOffsets')
  const bytes = part.width * part.height * 4
  const [x, y] = image.getOrigin()
  const [dx, dy] = image.getResolution()
  const keys = image.getGeoKeys()
  if (image.getWidth() !== part.width || image.getHeight() !== part.height ||
      image.getSamplesPerPixel() !== 4 || !dir.getValue('BitsPerSample').every(n => n === 8) ||
      dir.getValue('Compression') !== 1 || dir.getValue('PlanarConfiguration') !== 1 ||
      offsets?.length !== 1 || dir.getValue('StripByteCounts')[0] !== bytes ||
      file.size !== offsets[0] + bytes || dx !== part.scale || dy !== -part.scale ||
      Math.abs(x - part.west) > dx / 100 || Math.abs(y - part.north) > dx / 100 ||
      (part.geographic ? keys.GeographicTypeGeoKey !== 4326 : keys.ProjectedCSTypeGeoKey !== 3857)) {
    throw new Error('分片数据或坐标不匹配，请移走该分片后重试。')
  }
  return new Uint8Array(await file.slice(offsets[0]).arrayBuffer())
}

async function newMosaicFile(folder) {
  for (let n = 0; ; n++) {
    const name = n ? `mosaic_${n}.tif` : 'mosaic.tif'
    try {
      const handle = await folder.getFileHandle(name)
      if ((await handle.getFile()).size === 0) return handle
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error
      return folder.getFileHandle(name, { create: true })
    }
  }
}

export async function mergeGeoTiff(folder, grid, signal, onProgress) {
  signal.throwIfAborted()
  const output = await newMosaicFile(folder)
  const stream = await output.createWritable()
  try {
    await stream.write(mosaicHeader(grid))
    // Repack only one row of 256-pixel tiles at a time (at most 4 MiB).
    const row = new Uint8Array(grid.partWidth * TILE_BYTES)
    for (let i = 0; i < grid.partCount; i++) {
      signal.throwIfAborted()
      const part = getExportPart(grid, i)
      const handle = await folder.getFileHandle(partName(i, 'tif'))
      const data = await readPart(await handle.getFile(), part)
      const stride = part.width * 4
      const lineBytes = TILE_SIZE * 4
      for (let top = 0; top < part.height; top += TILE_SIZE) {
        signal.throwIfAborted()
        let dest = 0
        for (let x = 0; x < stride; x += lineBytes) {
          for (let y = top; y < top + TILE_SIZE; y++) {
            const source = y * stride + x
            row.set(data.subarray(source, source + lineBytes), dest)
            dest += lineBytes
          }
        }
        await stream.write(row.subarray(0, dest))
      }
      onProgress(i + 1)
    }
    signal.throwIfAborted()
    await stream.close()
    return output.name
  } catch (error) {
    await stream.abort().catch(() => {})
    throw error
  }
}
