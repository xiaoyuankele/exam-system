# 今日任务 · 首页 V1.0

**归档日**　2026-12-16。**页面**　`/`。**状态**　已实现，桌面插画与图文关系获认可，整页视觉尚未定稿。[分项评价](../reviews/2026-12-16-home.md) · [素材档案](../originals/study-landscape.md) · [设计索引](../README.md)

这是首次建立的视觉基线。V1.0 用于标识首页设计，软件交付提交为 `c0ce208c4b5686e3ff934e8990411f94ae2b1301`。横幅图自 `d7c2d1d` 起沿用。字体、用色、图像文件与响应式裁切可以分别追溯。

## 如何找回这一版

| 对象 | 代码位置 | 此版特征 |
| --- | --- | --- |
| 原画 | [study-landscape.jpg](../../frontend/public/study-landscape.jpg) | 右侧松石，左侧雾白，图中不含任务文字 |
| 文字与操作 | [Planner.tsx](../../frontend/src/plan/Planner.tsx) 的 `landscape` 区域 | 当天标题、完成标准、开始任务及题库入口叠加在画面上 |
| 桌面 | [plan.css](../../frontend/src/plan/plan.css) 的 `.landscape::before` | `cover`，定位 `right 36%`。左侧浅色渐变到横幅宽度的 74% 处完全透明，标题最大宽度 62% |
| 窄屏 | 同文件的 760 和 520 像素断点 | 小于等于 760 像素时定位 `65% center`，小于等于 520 像素时改为 `68% center`，标题最大宽度 93%，另设渐变和次按钮底色 |
| 全站用色 | [styles.css](../../frontend/src/styles.css) 与 [shell.css](../../frontend/src/shell.css) | 当时采用松绿与暖白。该组合属于待调整项 |

从仓库根目录执行以下命令，可把历史图像和样式提取到新的临时目录，不改动当前页面。将原图摘要与[素材档案](../originals/study-landscape.md)核对。仅需恢复图像时保留现有代码，若需要旧裁切，只比较上述选择器和断点。实际替换另由前端按确认范围执行。

```sh
out=$(mktemp -d) &&
git show c0ce208:frontend/public/study-landscape.jpg > "$out/study-landscape.jpg" &&
git show c0ce208:frontend/src/plan/plan.css > "$out/plan.css" &&
shasum -a 256 "$out/study-landscape.jpg"
```

## 本机对照

截图来自隔离演示数据，保存在 `.local-data/previews/2026-12-16/`。按文件名定位，不要求其他电脑具备这些文件。截图用于核对画面，版本恢复以 Git 内的代码与素材为准。

| 画面 | 截图 | 像素宽 × 高 | 对照条件 |
| --- | --- | --- | --- |
| 首页早期样张 | `sample-home.png` | 1440 × 1000 | 同一组示例任务，侧栏尚无查找入口。该样张的精确提交未核实 |
| 首页交付样张 | `final-home.png` | 1440 × 1000 | 主任务“弄清两期比重的变化”，今日完成 1/4，计时未启动 |
| 手机首页 | `final-phone-home.png` | 390 × 844 | 同一任务，核对松枝、标题、次按钮和底部导航。与早期手机样张文件内容相同 |
| 知识地图 | `final-topic.png` | 1440 × 1000 | 两期比重变化方向，已展开参考，等待自评 |
| 课程与讲义 | `final-read.png` | 1440 × 1000 | 第 2 页，正文检索与课段速记入口 |
| 每周回顾 | `final-week.png` | 1440 × 970 | 同期对照与每日投入，选中周三 |
| 全局查找 | `final-search.png` | 1440 × 950 | 关键词“比重”，分组结果展开 |

其他模块的截图作为同期参照，不表示这些页面沿用了首页的评价。具体改版时，为涉及的页面建立各自的候选记录。需要重看两张图时可用[本机对照命令](../templates.md)。
