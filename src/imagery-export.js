import { geoTiffMetadata, getExportPart, partName, TILE_SIZE } from './imagery-grid.js'
import { mergeGeoTiff } from './mosaic.js'

export async function geoTiffBlob(part, pixels) {
  const { writeArrayBuffer } = await import('geotiff')
  // GeoTIFF.js writes one uncompressed strip after the header. Replace a
  // placeholder pixel with the RGBA bytes instead of converting each byte
  // through an individual DataView on the UI thread.
  const placeholder = new Uint8Array(4)
  const buffer = writeArrayBuffer(placeholder, {
    ...geoTiffMetadata(part),
    SampleFormat: [1, 1, 1, 1],
    StripByteCounts: [pixels.byteLength]
  })
  const header = new Uint8Array(buffer, 0, buffer.byteLength - placeholder.byteLength)
  return new Blob([header, pixels], { type: 'image/tiff' })
}

async function renderPart(part, { loadTile, format, allowMissing, signal, directory }, onTile) {
  const canvas = document.createElement('canvas')
  canvas.width = part.width
  canvas.height = part.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器无法创建导出画布')

  let missing = 0
  let substituted = 0
  let nextTile = 0
  const columns = part.right - part.left + 1

  async function worker() {
    while (!signal.aborted && nextTile < part.total) {
      const index = nextTile++
      const x = index % columns
      const y = Math.floor(index / columns)
      let tile
      try {
        tile = await loadTile(part.left + x, part.top + y)
      } catch {
        // Retry transport errors once. A missing date or HTTP 404 returns null.
        if (!signal.aborted) tile = await loadTile(part.left + x, part.top + y).catch(() => null)
      }
      if (signal.aborted) {
        tile?.image.close()
        return
      }
      if (tile) {
        try {
          ctx.drawImage(tile.image, x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE)
          if (tile.substituted) substituted++
        } finally {
          tile.image.close()
        }
      } else {
        missing++
      }
      onTile()
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(4, part.total) }, worker))
    signal.throwIfAborted()
    if (missing && (!allowMissing || (!directory && missing === part.total))) {
      throw new Error(`${missing}/${part.total} 块瓦片无法加载，该文件未保存。`)
    }

    let blob
    if (format === 'tif') {
      blob = await geoTiffBlob(part, ctx.getImageData(0, 0, part.width, part.height).data)
    } else {
      blob = await new Promise((resolve, reject) => {
        canvas.toBlob(result => result ? resolve(result) : reject(new Error('PNG 编码失败')), 'image/png')
      })
    }
    return { blob, missing, substituted }
  } finally {
    canvas.width = canvas.height = 0
  }
}

export function mosaicVrt(grid) {
  const { width, height, west, north, scale, geographic } = grid
  const lines = [
    `<VRTDataset rasterXSize="${width}" rasterYSize="${height}">`,
    `<SRS>EPSG:${geographic ? 4326 : 3857}</SRS>`,
    `<GeoTransform>${west}, ${scale}, 0, ${north}, 0, ${-scale}</GeoTransform>`
  ]
  for (const [i, color] of ['Red', 'Green', 'Blue', 'Alpha'].entries()) {
    lines.push(`<VRTRasterBand dataType="Byte" band="${i + 1}"><ColorInterp>${color}</ColorInterp>`)
    for (let index = 0; index < grid.partCount; index++) {
      const part = getExportPart(grid, index)
      const x = (part.left - grid.left) * TILE_SIZE
      const y = (part.top - grid.top) * TILE_SIZE
      const size = `xSize="${part.width}" ySize="${part.height}"`
      lines.push(`<SimpleSource>
<SourceFilename relativeToVRT="1">${partName(index, 'tif')}</SourceFilename>
<SourceBand>${i + 1}</SourceBand>
<SrcRect xOff="0" yOff="0" ${size}/>
<DstRect xOff="${x}" yOff="${y}" ${size}/>
</SimpleSource>`)
    }
    lines.push('</VRTRasterBand>')
  }
  lines.push('</VRTDataset>')
  return lines.join('\n')
}

async function hasSavedPart(folder, filename, part, format) {
  try {
    const handle = await folder.getFileHandle(filename)
    const { size } = await handle.getFile()
    // createWritable commits on close. Retry empty files left by interrupted writes.
    return format === 'tif' ? size > part.width * part.height * 4 : size > 0
  } catch (error) {
    if (error.name === 'NotFoundError') return false
    throw error
  }
}

async function writeFile(folder, filename, content) {
  const handle = await folder.getFileHandle(filename, { create: true })
  const stream = await handle.createWritable()
  try {
    await stream.write(content)
    await stream.close()
  } catch (error) {
    await stream.abort().catch(() => {})
    throw error
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export async function exportImagery(options) {
  const { grid, name, format, directory, partIndex, signal, onProgress } = options
  const multi = grid.partCount > 1
  const first = partIndex ?? 0
  const total = directory ? grid.total : getExportPart(grid, first).total
  const end = directory ? grid.partCount : first + 1
  let completed = 0
  let missing = 0
  let substituted = 0
  let reused = 0
  let folder
  if (directory) {
    const policy = [options.nearest ? 'nearest' : 'exact', options.allowMissing ? 'partial' : 'strict']
    const id = [name, grid.left, grid.top, grid.right, grid.bottom, format, ...policy].join('_')
    folder = directory.name === id ? directory : await directory.getDirectoryHandle(id, { create: true })
  }

  for (let index = first; index < end; index++) {
    signal.throwIfAborted()
    const part = getExportPart(grid, index)
    const progress = () => onProgress({ completed, total, part: index + 1, parts: grid.partCount })
    progress()
    const filename = partName(index, format)
    if (folder && await hasSavedPart(folder, filename, part, format)) {
      reused += part.total
      completed += part.total
      progress()
      continue
    }
    const result = await renderPart(part, options, () => {
      completed++
      progress()
    })
    signal.throwIfAborted()
    missing += result.missing
    substituted += result.substituted
    if (folder) {
      await writeFile(folder, filename, result.blob)
    } else {
      const suffix = [substituted ? 'mixed' : '', missing ? 'partial' : ''].filter(Boolean)
      const base = [name, ...suffix].join('_')
      downloadBlob(result.blob, multi ? `${base}_${filename}` : `${base}.${format}`)
    }
  }

  if (folder && format === 'tif') {
    signal.throwIfAborted()
    await writeFile(folder, 'mosaic.vrt', mosaicVrt(grid))
    if (options.merge !== false) {
      const progress = count => onProgress({ merging: true, completed: count, total: grid.partCount })
      progress(0)
      const mosaic = await mergeGeoTiff(folder, grid, signal, progress)
      return { total, missing, substituted, reused, mosaic }
    }
  }
  return { total, missing, substituted, reused }
}
