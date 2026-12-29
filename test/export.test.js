import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromArrayBuffer } from 'geotiff'
import { getExportGrid, getExportPart } from '../src/imagery-grid.js'
import { exportImagery, geoTiffBlob, mosaicVrt } from '../src/imagery-export.js'
import { mosaicHeader } from '../src/mosaic.js'

const grid = getExportGrid({ west: 0, east: 91, north: 1, south: 0 }, 7, 'google')

test('edge GeoTIFF strip has the correct origin, byte count and first/last pixels', async () => {
  const part = getExportPart(grid, 2)
  const pixels = new Uint8ClampedArray(part.width * part.height * 4)
  pixels.set([22, 33, 44, 255])
  pixels.set([88, 77, 66, 0], pixels.length - 4)
  const blob = await geoTiffBlob(part, pixels)
  const tiff = await fromArrayBuffer(await blob.arrayBuffer())
  const image = await tiff.getImage()
  assert.deepEqual(image.getOrigin(), [part.west, part.north, 0])
  assert.equal(image.getGeoKeys().GeographicTypeGeoKey, 4326)
  const data = await image.readRasters({ interleave: true })
  assert.equal(data.length, pixels.length)
  assert.deepEqual([...data.slice(0, 4)], [22, 33, 44, 255])
  assert.deepEqual([...data.slice(-4)], [88, 77, 66, 0])

  const vrt = mosaicVrt(grid)
  assert.match(vrt, /rasterXSize="8448" rasterYSize="256"/)
  assert.match(vrt, /<SRS>EPSG:4326<\/SRS>/)
  assert.equal(vrt.match(/part_0003\.tif/g).length, 4)
  assert.match(vrt, /DstRect xOff="8192" yOff="0" xSize="256" ySize="256"/)
})

function mockDirectory(files) {
  return {
    async getDirectoryHandle() { return this },
    async getFileHandle(name, options) {
      if (!files.has(name) && !options?.create) throw new DOMException(name, 'NotFoundError')
      return {
        name,
        async getFile() { return files.get(name) },
        async createWritable() {
          const chunks = []
          return {
            async write(content) { chunks.push(new Blob([content])) },
            async close() { files.set(name, new Blob(chunks)) },
            async abort() { chunks.length = 0 }
          }
        }
      }
    }
  }
}

test('resume produces a standalone tiled TIFF without overwriting an existing mosaic', async () => {
  const files = new Map([['mosaic.tif', new Blob(['existing'])]])
  for (let i = 0; i < grid.partCount; i++) {
    const part = getExportPart(grid, i)
    const pixels = new Uint8Array(part.width * part.height * 4)
    pixels.fill(i + 1)
    pixels.set([10, 20, 30, 0], pixels.length - 4)
    files.set(`part_000${i + 1}.tif`, await geoTiffBlob(part, pixels))
  }
  const progress = []
  const options = {
    grid, name: 'test', format: 'tif', directory: mockDirectory(files),
    signal: new AbortController().signal,
    onProgress(value) { if (value.merging) progress.push(value.completed) }
  }
  const result = await exportImagery(options)
  assert.equal(result.reused, grid.total)
  assert.deepEqual(progress, [0, 1, 2, 3])
  assert.equal(result.mosaic, 'mosaic_1.tif')
  assert.equal(await files.get('mosaic.tif').text(), 'existing')
  const tiff = await fromArrayBuffer(await files.get(result.mosaic).arrayBuffer())
  const image = await tiff.getImage()
  assert.deepEqual([image.getWidth(), image.getHeight()], [8448, 256])
  assert.deepEqual(image.getOrigin(), [grid.west, grid.north, 0])
  assert.equal(image.getGeoKeys().GeographicTypeGeoKey, 4326)
  for (const x of [4096, 8192]) {
    const data = await image.readRasters({ window: [x - 1, 255, x + 1, 256], interleave: true })
    assert.deepEqual([...data], [10, 20, 30, 0, ...Array(4).fill(x / 4096 + 1)])
  }
  const controller = new AbortController()
  await assert.rejects(exportImagery({
    ...options, signal: controller.signal,
    onProgress(value) { if (value.merging && value.completed === 1) controller.abort() }
  }), { name: 'AbortError' })
  assert.equal(files.has('mosaic_2.tif'), false)
  assert.ok(files.has('part_0003.tif'))
})

test('BigTIFF addresses the final tile beyond 4 GiB without allocating the raster', async () => {
  const world = getExportGrid({ west: -180, east: 180, north: 90, south: -90 }, 8, 'google')
  const header = mosaicHeader(world)
  assert.equal(header[2], 43)
  const image = await (await fromArrayBuffer(header.buffer)).getImage()
  const directory = image.getFileDirectory()
  const last = world.total - 1
  assert.equal(await directory.loadValueIndexed('TileOffsets', last), header.length + last * 256 * 256 * 4)
  assert.equal(await directory.loadValueIndexed('TileByteCounts', last), 256 * 256 * 4)
})

test('batch stops on missing data, resumes saved parts, retries and releases canvases', async t => {
  const files = new Map()
  const canvases = []
  const original = globalThis.document
  t.after(() => { globalThis.document = original })
  globalThis.document = {
    createElement() {
      const canvas = {
        getContext: () => ({ drawImage() {} }),
        toBlob: resolve => resolve(new Blob(['png']))
      }
      canvases.push(canvas)
      return canvas
    }
  }
  let closed = 0
  const tile = { image: { close() { closed++ } } }
  const options = {
    grid, name: 'test', format: 'png', directory: mockDirectory(files),
    signal: new AbortController().signal, onProgress() {},
    loadTile: async x => x === grid.left + 16 ? null : tile
  }
  await assert.rejects(exportImagery(options), /1\/16/)
  assert.deepEqual([...files.keys()], ['part_0001.png'])
  assert.equal(closed, 31)

  const controller = new AbortController()
  await assert.rejects(exportImagery({
    ...options, signal: controller.signal,
    loadTile: async () => { controller.abort(); return tile }
  }), { name: 'AbortError' })
  assert.equal(files.size, 1)
  assert.equal(closed, 32)

  let attempts = 0
  let progress
  const result = await exportImagery({
    ...options, allowMissing: false,
    async loadTile(x) {
      assert.ok(x >= grid.left + 16)
      if (attempts++ === 0) throw new Error('timeout')
      return { ...tile, substituted: x === grid.right }
    },
    onProgress(value) { progress = value }
  })
  assert.equal(attempts, 18)
  assert.deepEqual(result, { total: 33, reused: 16, missing: 0, substituted: 1 })
  assert.deepEqual(progress, { completed: 33, total: 33, part: 3, parts: 3 })
  assert.equal(files.size, 3)
  assert.equal(closed, 49)
  assert.ok(canvases.every(canvas => !canvas.width && !canvas.height))
})
