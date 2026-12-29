<template>
  <Teleport to="body">
    <div v-if="visible" class="modal-overlay" @click.self="$emit('cancel')">
      <div class="modal">
        <div class="modal-header">
          <h3>下载影像</h3>
          <button class="close-btn" @click="$emit('cancel')">&times;</button>
        </div>

        <div class="modal-body">
          <div class="region-info">
            <label class="label">选择区域</label>
            <div class="coords">
              <span>北: {{ bounds.north.toFixed(6) }}</span>
              <span>南: {{ bounds.south.toFixed(6) }}</span>
              <span>西: {{ bounds.west.toFixed(6) }}</span>
              <span>东: {{ bounds.east.toFixed(6) }}</span>
            </div>
          </div>

          <div class="zoom-section">
            <label class="label">选择缩放级别</label>
            <div class="zoom-slider-row">
              <input
                type="range"
                :min="minZoom"
                :max="maxZoom"
                v-model.number="selectedZoom"
                class="zoom-slider"
              />
              <span class="zoom-value">{{ selectedZoom }}</span>
            </div>

            <div ref="zoomTable" class="zoom-table">
              <div class="zoom-row header">
                <span>级别</span>
                <span>瓦片数</span>
                <span>像素尺寸</span>
                <span>RGBA 大小</span>
              </div>
              <div
                v-for="z in zoomRange"
                :key="z"
                class="zoom-row"
                :class="{ active: z === selectedZoom }"
                @click="selectedZoom = z"
              >
                <span>{{ z }}</span>
                <span>{{ getTileCount(z) }}</span>
                <span>{{ getImageSize(z) }}</span>
                <span>{{ getFileSize(z) }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="export-options">
          <label>导出格式
            <select v-model="format">
              <option value="tif">GeoTIFF (EPSG:{{ provider === 'google' ? 4326 : 3857 }})</option>
              <option value="png">PNG</option>
            </select>
          </label>
          <label v-if="provider === 'google' && selectedDate">
            <input v-model="nearest" type="checkbox" /> 用最接近的日期替补缺失日期
          </label>
          <label><input v-model="allowMissing" type="checkbox" /> 允许缺失瓦片保留透明</label>
          <p v-if="!grid" role="status">选区无效，请重新框选。</p>
          <div v-else-if="grid.partCount > 1" class="parts" role="status">
            <strong>{{ selectedZoom }} 级 · {{ grid.total }} 块瓦片 · {{ grid.partsAcross }} 列 × {{ grid.partsDown }} 行</strong>
            <p>按原分辨率导出 {{ grid.partCount }} 个分片，{{ format === 'tif' ? '文件合计约' : '未压缩约' }} {{ getFileSize(selectedZoom) }}。</p>
            <label v-if="supportsDirectory">
              <input type="checkbox" v-model="saveAll" /> 自动保存到文件夹
            </label>
            <template v-if="useDirectory">
              <label v-if="format === 'tif'">
                <input type="checkbox" v-model="merge" /> 下载后合并为一个完整的 TIFF
              </label>
              <p v-if="format === 'tif' && merge">合并后生成独立的 mosaic.tif，保留分片共需约 {{ getFileSize(selectedZoom, 2) }}。已有分片可用相同参数选择原任务文件夹，直接合并。</p>
              <p v-else-if="format === 'tif'">仅保留分片和 mosaic.vrt 索引。</p>
              <p>请保持页面打开。中断后可选择原文件夹续传。</p>
            </template>
            <template v-else>
              <p v-if="!supportsDirectory">当前浏览器仅支持逐片下载。批量保存请用桌面版 Chrome 或 Edge 打开 HTTPS 页面。</p>
              <label>下载第 <input type="number" v-model.number="partNumber" min="1" :max="grid.partCount" /> 片（从左到右，逐行编号）</label>
            </template>
          </div>
        </div>

        <div class="modal-footer">
          <button class="btn cancel" @click="$emit('cancel')">取消</button>
          <button class="btn confirm" @click="confirm" :disabled="loading || !canStart">
            {{ loading ? '下载中...' : useDirectory ? '选择文件夹并下载' : '开始下载' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { getExportGrid } from '../imagery-grid'

const props = defineProps({
  visible: { type: Boolean, default: false },
  bounds: { type: Object, default: () => ({ north: 0, south: 0, west: 0, east: 0 }) },
  provider: { type: String, default: 'google' },
  selectedDate: { type: String, default: null },
  loading: { type: Boolean, default: false }
})

const emit = defineEmits(['cancel', 'confirm'])

const selectedZoom = ref(18)
const zoomTable = ref(null)
const format = ref('tif')
const merge = ref(true)
const nearest = ref(false)
const allowMissing = ref(false)
const grid = computed(() => getExportGrid(props.bounds, selectedZoom.value, props.provider))
const supportsDirectory = typeof window.showDirectoryPicker === 'function'
const saveAll = ref(supportsDirectory)
const partNumber = ref(1)
const useDirectory = computed(() => grid.value?.partCount > 1 && saveAll.value)
const canStart = computed(() => grid.value && (grid.value.partCount === 1 || useDirectory.value ||
  (Number.isInteger(partNumber.value) && partNumber.value >= 1 && partNumber.value <= grid.value.partCount)))
const minZoom = 1
const maxZoom = computed(() => props.provider === 'wayback' ? 20 : 21)

const zoomRange = computed(() => {
  const range = []
  for (let z = minZoom; z <= maxZoom.value; z++) {
    range.push(z)
  }
  return range
})

watch(() => props.visible, visible => {
  if (!visible) return
  selectedZoom.value = Math.min(selectedZoom.value, maxZoom.value)
})
watch(grid, () => { partNumber.value = 1 })
watch([zoomTable, selectedZoom], ([table]) => {
  const row = table?.querySelector('.active')
  if (row) table.scrollTop = row.offsetTop - (table.clientHeight - row.offsetHeight) / 2
}, { flush: 'post' })

function getTileCount(z) {
  return `${getExportGrid(props.bounds, z, props.provider)?.total ?? '—'} 块`
}

function getImageSize(z) {
  const candidate = getExportGrid(props.bounds, z, props.provider)
  return candidate ? `${candidate.width} × ${candidate.height}` : '—'
}

function getFileSize(z, copies = 1) {
  const candidate = getExportGrid(props.bounds, z, props.provider)
  if (!candidate) return '—'
  const bytes = candidate.width * candidate.height * 4 * copies
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`
  } else if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  } else {
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`
  }
}

function confirm() {
  if (!canStart.value || props.loading) return
  emit('confirm', {
    zoom: selectedZoom.value,
    bounds: props.bounds,
    format: format.value,
    merge: merge.value,
    partIndex: useDirectory.value ? null : partNumber.value - 1,
    nearest: props.provider === 'google' && nearest.value,
    allowMissing: allowMissing.value
  })
}
</script>

<style scoped>
.export-options { display: grid; gap: 8px; padding: 12px 18px; color: #e0e0e0; font-size: 14px; }
.parts { display: grid; gap: 6px; background: #16213e; padding: 12px; border-radius: 6px; line-height: 1.5; }
.parts strong { color: #61caff; }
.parts p { font-size: 13px; color: #ccd5e5; }
.parts input[type="number"] { width: 84px; padding: 3px; }
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  z-index: 10002;
  display: flex;
  align-items: center;
  justify-content: center;
}

.modal {
  background: #1a1a2e;
  color: #e0e0e0;
  border-radius: 12px;
  width: 480px;
  max-width: 90vw;
  max-height: 92vh;
  overflow-y: auto;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
  border: 1px solid #333;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid #333;
}

.modal-header h3 {
  margin: 0;
  font-size: 16px;
  color: #00aaff;
}

.close-btn {
  background: none;
  border: none;
  color: #888;
  font-size: 24px;
  cursor: pointer;
  padding: 0 4px;
}

.close-btn:hover {
  color: #fff;
}

.modal-body {
  padding: 20px;
}

.label {
  display: block;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: #888;
  margin-bottom: 8px;
  font-weight: 600;
}

.region-info {
  margin-bottom: 20px;
}

.coords {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  font-family: monospace;
  font-size: 12px;
  color: #ccc;
  background: #16213e;
  padding: 10px;
  border-radius: 6px;
}

.zoom-section {
  margin-top: 16px;
}

.zoom-slider-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}

.zoom-slider {
  flex: 1;
  accent-color: #00aaff;
  height: 4px;
}

.zoom-value {
  font-size: 20px;
  font-weight: 700;
  color: #00aaff;
  min-width: 32px;
  text-align: center;
  font-family: monospace;
}

.zoom-table {
  position: relative;
  max-height: clamp(110px, 24vh, 240px);
  overflow-y: auto;
  border: 1px solid #333;
  border-radius: 6px;
}

.zoom-row {
  display: grid;
  grid-template-columns: 12% 25% 39% 24%;
  overflow-wrap: anywhere;
  padding: 8px 12px;
  font-size: 12px;
  border-bottom: 1px solid #2a2a3e;
  cursor: pointer;
  transition: background 0.1s;
}

.zoom-row:last-child {
  border-bottom: none;
}

.zoom-row:hover {
  background: #1a3a5c;
}

.zoom-row.active {
  background: rgba(0, 170, 255, 0.15);
  color: #00aaff;
}

.zoom-row.header {
  background: #16213e;
  font-weight: 600;
  color: #888;
  cursor: default;
  position: sticky;
  top: 0;
}

.zoom-row.header:hover {
  background: #16213e;
}

.modal-footer {
  position: sticky;
  bottom: 0;
  background: #1a1a2e;
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 16px 20px;
  border-top: 1px solid #333;
}

.btn {
  padding: 10px 20px;
  border: none;
  border-radius: 6px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
}

.btn.cancel {
  background: #333;
  color: #ccc;
}

.btn.cancel:hover {
  background: #444;
}

.btn.confirm {
  background: linear-gradient(135deg, #2d8a4e, #34c759);
  color: #fff;
}

.btn.confirm:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(52, 199, 89, 0.3);
}

.btn.confirm:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-height: 850px) {
  .modal-header, .modal-footer { padding: 10px 18px; }
  .modal-body { padding: 10px 18px 0; }
  .region-info { margin-bottom: 10px; }
  .zoom-section { margin-top: 10px; }
  .zoom-slider-row { margin-bottom: 8px; }
  .zoom-table { max-height: 140px; }
  .zoom-row { padding: 6px 10px; }
  .parts { padding: 10px; gap: 4px; }
}
</style>
