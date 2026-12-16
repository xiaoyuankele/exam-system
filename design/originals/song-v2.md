# V2 · 素材清单

2026-12-16 · [版本](../versions/song-v2.md) · [参考与许可](../references/song-v2.md)

## 图像

沿用 [V1 山水画](study-landscape.md)，不改动现有 JPEG。以下五张是使用内置 Image Gen 为本项目独立创作的素材。PNG 原件、概念稿和完整提示词保存在本机 `.local-data/design/2026-12-16/song-v2/`，提示词文件为 `prompts.md`。用系统图像工具等比缩小、编码为 JPEG 供网页使用。

| 文件 | 原始像素 | 网页像素 | 设计意图 |
| --- | --- | --- | --- |
| [night.jpg](../../frontend/public/art/night.jpg) | 1024 × 1536 | 633 × 950 | 黛色夜山、淡金山线与远鸟。放在桌面导航下部，顶端留暗色过渡。 |
| [paper.jpg](../../frontend/public/art/paper.jpg) | 1254 × 1254 | 640 × 640 | 均匀浅绢纹理，轻叠在暖色底上，保留长文可读性。 |
| [cranes.jpg](../../frontend/public/art/cranes.jpg) | 2172 × 724 | 960 × 320 | 双鹤越过远山，轻薄的云雾与知识地图页首衔接。 |
| [bamboo.jpg](../../frontend/public/art/bamboo.jpg) | 2172 × 724 | 960 × 320 | 竹枝上落一只小雀，借疏密衬托章节题签。 |
| [ridges.jpg](../../frontend/public/art/ridges.jpg) | 2172 × 724 | 1008 × 336 | 淡黛远山、松亭和舟影，为内页留出水平延展的空间。 |

桌面侧栏书印沿用 Lucide 的打开书本图标。浏览器页签的[书签图标](../../frontend/public/art/book.svg)为本项目手绘的独立矢量图形，将翻开的书页和书签简化到 32 像素。夜山也用于独立计时区和课程媒体区。墨竹复用于学习中心、课程列表和复盘目录。淡黛山水用于计划、题库、时间与统计。各处通过样式控制留白与裁切。

## 本机字库

使用 FontTools 4.62.1 从 Google Fonts 的 OFL 源文件制作两个重命名子集。字库内嵌完整授权，保留上游作者与版权。实际文件以 [theme.css](../../frontend/src/theme.css) 的声明为准。动态标题和长文继续走完整中文系统字体。

- [Study Brush](../../frontend/public/art/study-brush.woff2) 源自 Ma Shan Zheng 2.003，字重 400，包含品牌及固定题签所需的 133 个汉字。[授权](../../frontend/public/art/study-brush-OFL.txt)。上游 TTF 的 Git 文件对象为 `11bbfb9867d70612158229d037e7a5f622bd0e38`。
- [Study Figures](../../frontend/public/art/study-figures.woff2) 源自 Bodoni Moda 2.005，字重 500，光学字号 6，数字使用等宽字形，另保留常用分隔符。用 16、22、26、56px 比较四种配置后，选取在周历和计数器中保留细笔画的版本。[授权](../../frontend/public/art/study-figures-OFL.txt)。上游可变字体的 Git 文件对象为 `c5d582f8003ae692761dd8e9ce69de23cb9fea53`。
