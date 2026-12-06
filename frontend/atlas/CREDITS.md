# 疆域图与界面素材

游戏里的工业区、农业区和行政商业区使用 A 内核中的地区 ID。地图借用一座实际岛屿的山脊、河谷和海岸作为地形。三区分界、铁路、产业符号及其布置服务于虚构设定。图上的设施只作定位，玩家看到的指标均由当前对局提供。

## 地图

- 底图采用美国地质调查局《美国国家地图集》2013 年发布的 100 米 Natural Earth 地表覆盖与晕渲，以及同一地图集的陆海遮罩。该系列由制图师 Tom Patterson 为国家地图集制作，两份数据均属公有领域。以阿尔伯斯等积投影裁切波多黎各主岛一带，再将真实地形分成离散色阶。[原始栅格数据](https://purl.stanford.edu/sn039yv2317) · [配准陆海遮罩](https://purl.stanford.edu/qm804ff1967) · [作者的制图与使用说明](https://shadedrelief.com/NE_100m/)
- 海底深度分带来自 Natural Earth 的 1:1000 万水深面数据。主要作者是 Tom Patterson、Nathaniel Vaughn Kelso，数据属公有领域。[海深图层](https://www.naturalearthdata.com/downloads/10m-physical-vectors/10m-bathymetry/) · [使用条款](https://www.naturalearthdata.com/about/terms-of-use/)
- 河流取自 USGS National Hydrography Dataset 的波多黎各区域流线，选取河级至少为四的线段。公路取自美国人口普查局 2024 年 TIGER/Line 主次道路中的主干道。这些美国联邦政府制图产品属公有领域。图层均投影到与底图相同的坐标系后栅格化。[水系服务](https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/5) · [道路数据](https://www2.census.gov/geo/tiger/TIGER2024/PRISECROADS/)
- 厂房、仓储、街屋和市政建筑组合使用 pixel32 发布的 CC0 等距像素画，本作裁切了画块并统一了油墨色调。工厂烟囱、农庄与港口的附加符号使用 Carbon 按本作用途绘制的像素图谱。[Pixel City](https://opengameart.org/content/pixel-city) · [Municipal Buildings](https://opengameart.org/content/pixel-city-municipal-buildings)

原生图幅为 793 × 496 像素，以最近邻放大并无损导出，放大后仍保留阶梯状水岸、栏杆和窗格。地区可点选的陆地轮廓取自同一张陆海遮罩。游戏运行时从本地加载素材。

## 界面与地图控件

- 像素按钮和铭牌的九宫格采用 Kenney Vleugels 与 Lynn Evers 的 Pixel UI Pack，本作重配面板、按钮与按下状态的颜色。原素材采用 CC0。[素材与许可](https://kenney.nl/assets/pixel-ui-pack)
- 本地发行的 Leaflet 1.9.4 提供地图平移、缩放、投影和命中检测，采用 BSD 2-Clause 许可。完整声明位于同目录的 `leaflet/LICENSE.txt`。[Leaflet 项目](https://leafletjs.com/) · [原版许可](https://github.com/Leaflet/Leaflet/blob/v1.9.4/LICENSE)
