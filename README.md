# GE Satellite Assistant

在浏览器中查看 Esri Wayback 历史影像，并按选区导出 Esri Wayback 或 Google Earth Time Machine 影像。地图支持 OpenStreetMap 底图和高德中文地名叠加。

[在线使用](https://ytkz.tech/ge-assistant/)

## 选择影像源

| 影像源 | 如何选择日期 | 地图预览 | GeoTIFF 坐标系 |
| --- | --- | --- | --- |
| **Esri Wayback**（默认） | 点击「加载 Wayback 发布目录」，选择一个发布版本。实际拍摄时间随位置变化。 | 可切换版本并调节历史图层透明度。 | EPSG:3857（Web Mercator） |
| **Google Earth** | 将目标移到地图中心，缩放至所需级别，点击「查询地图中心的历史日期」。结果对应当前中心瓦片与缩放级别。 | 地图作为选区底图，所选日期用于导出。 | EPSG:4326（WGS 84） |

## 框选下载

1. 选定 Wayback 发布版本或 Google Earth 历史日期。
2. 点击「框选下载」，用鼠标或触屏在地图上拖出矩形。
3. 点击「选择下载参数」，检查瓦片数和像素尺寸，选择导出缩放级别与格式。**GeoTIFF** 包含地理参考，可在 GIS 软件中按坐标打开。**PNG** 保存图像像素。两种格式均按覆盖选区的整块瓦片拼接。
4. 小范围点击「开始下载」即可保存单张影像。默认要求全部瓦片加载成功。勾选「允许缺失瓦片保留透明」可导出有部分覆盖的影像。Google Earth 还可启用最近日期替补。

### 大范围下载

超过 256 块瓦片或单边超过 8192 像素时，程序保留选定级别，按最多 16 × 16 块瓦片自动分片。下载窗口显示分片数量和未压缩大小。请预留足够的磁盘空间。

1. 在桌面版 Chrome 或 Edge 中通过 HTTPS 或本地开发地址打开页面。勾选「自动保存到文件夹」，点击「选择文件夹并下载」，选择保存位置。程序会创建任务子文件夹，按从左到右、从上到下的顺序逐片写入。请保持页面打开。
2. 可点击「停止」中断下载。瓦片加载失败时，默认在当前分片停止，已完成的分片保留。使用相同选区、影像源、日期、级别、格式和缺失处理选项，重新选择原来的上级文件夹即可跳过已保存的分片。若需重下某片，请先移走对应文件。
3. 批量导出 GeoTIFF 默认将全部分片合并为一个独立的 `mosaic.tif`，保留原始分辨率、地理坐标和透明通道。大于 4 GiB 的影像自动使用 BigTIFF。合并完成后可单独复制该文件。如果同名文件已存在，新文件会自动编号。PNG 按编号保存。

合并期间请保持页面打开。合并文件和分片共需约两倍的未压缩空间。**已下载过分片**时，用相同参数选择原任务文件夹或其上级目录，即可复用已有分片进行合并。若希望节省空间，取消勾选「下载后合并为一个完整的 TIFF」，即可仅保存分片和 `mosaic.vrt` 索引。该索引依赖同目录的分片文件。

浏览器不支持选择文件夹时，或取消勾选「自动保存到文件夹」后，可以指定分片编号逐片下载。

如需精确恢复选区，可在网址末尾加上 `#bbox=西经度,南纬度,东经度,北纬度`，使用十进制度，东经和北纬取正值。例如 `#bbox=0,22.013,0.248,22.185`。打开链接后仍需选择日期和导出参数。

### 影像日期与瓦片字样

Google Earth 的日期查询针对地图中心的一块瓦片。较大的选区或不同导出级别可能包含缺少该日期的瓦片。

Google Earth 导出通过 Time Machine 索引获取原始影像瓦片。Google Maps 底图用于定位，导出会保留数据源瓦片中已有的标记。如果浏览器无法访问 Google Earth 历史服务，可以尝试 Esri Wayback，或通过本地 Vite 开发代理使用 Google Earth。

## 开发与部署

项目使用 Vue 3、Vite、Leaflet 和 GeoTIFF.js。推荐使用 Node.js 22。

```sh
npm ci
npm test
npm run dev
```

本地开发地址为 [http://localhost:3000/ge-assistant/](http://localhost:3000/ge-assistant/)。运行 `npm run build` 会将静态文件输出到 `dist/`。

GitHub Actions 在拉取请求上运行测试和构建，推送到 `master` 后自动发布到 GitHub Pages。仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。

## 参考项目

Google Earth 历史瓦片查询、下载和原生坐标系的实现参考 [GEHistoricalImagery](https://github.com/Mbucari/GEHistoricalImagery)。
