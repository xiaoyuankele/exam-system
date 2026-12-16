# 备考手记 · 宋韵 V2

2026-12-16 · P-11、P-12、R-14、Q-33 · 基于 [V1.0](home-v1.md)，上一版代码为 `ec6ed99`。用户同意先自由优化一版。此页保留当时的设计方案和实现依据。文字用色与字体已收到[本人反馈](../reviews/2026-12-16-song-v2.md#本人反馈)（Q-35、Q-36），尚未调整。

**已实现**　前端版本 `e93e989b0e6ed2d39cb4e64f237a3e91ae157a40`。本次方案由助手选定并实现，见[素材档案](../originals/song-v2.md)、[参考来源](../references/song-v2.md)及[实机评审](../reviews/2026-12-16-song-v2.md)。

## 设计与实现

本机概念稿位于 `.local-data/design/2026-12-16/song-v2/`。以 `home.png` 的通幅山水、黛色书脊和开放分栏为全站框架，以 `topic.png` 的题签、细线和侧目录为内页依据。沿用真实应用的中文文案、数字、状态和导航次序，生成图中的文字或统计差异不带入应用。

| 对象 | 实现约定 |
| --- | --- |
| 框架 | 约 216px 的黛色侧栏，朱红书印与书法字标，暖白栏目字，当前页用浅黛选区和朱砂边标。侧栏下方的夜山衬底保持字迹清楚。手机沿用六项底部导航、“更多”和查找入口。 |
| 纸面与文字 | 纸底 `#faf6ee`、局部纸面 `#fffcf6`、正文墨色 `#1c2a36`、次要文字 `#655e56`、暖细线 `#dacdb9`、深黛 `#1c2b3b`、朱砂 `#a33c26`。以宋体标题、易读的无衬线正文与细线 Lucide 图标配合。书法仅用于品牌等固定短字，日历和时钟用衬线数字。正文与表单 15–17px，标签 13–15px，二级标题 21–26px，主要标题 36–46px，窄屏相应缩小。 |
| 层级与状态 | 分栏、留白、细线和朱砂起笔代替大批同重卡片。控件圆角约 6–9px。主要动作用朱砂或深黛，次要操作用细描边或文字。焦点可见；选择、对错、排除、暂停及禁用状态要有额外的文字或符号。短过渡兼容减少动态效果设置。 |
| 今日与计划 | 原山水 JPEG 不替换、不整体调色，文字在左侧，右侧保留松石、日轮和湖上小舟。用边缘淡出衔接画面与下方周历，选中日为朱砂实圆。桌面右栏计时、目标和接续入口用分隔线组织，手机保留日程优先。 |
| 知识与课程 | 知识地图页首的双鹤只落在空白处。左页为章节目录，右页保留原题、回答、参考与四档自评的节奏。学习中心和讲义使用墨竹小景，正文与播放器周围安静，手机按现有顺序收起目录。 |
| 题库、作答与复盘 | 题目是主要阅读区。题源材料、本人判断和订正分层呈现，保留答题卡和全部操作，画面不干扰长文、题图和批注。 |
| 统计、周报与时间 | 用字重、数字对齐和双色图区分当期与对照。弱化容器边框，保留样本量、每日跳转和导出。空数据仍使用实际空态。 |

样例对照以 1440 × 1000 与 390 × 844 为主。保留已有首页的日期、任务标题、完成标准、开始任务及去题库练习，保留每个入口的真实行为。内页标题按内容决定配图，空间不足时让位给操作与阅读。

## 局部沿用和恢复

| 对象 | 取自哪一版 | 追溯位置 |
| --- | --- | --- |
| 首页山水 | 沿用 V1 的同一文件，Git 对象仍为 `85a76fc1dcb28867493745ec074fa33033d57537` | [原画](../../frontend/public/study-landscape.jpg)与[摘要](../originals/study-landscape.md) |
| 山水与任务位置 | V2 扩至页边，下缘渐隐。桌面以 `right 29%` 定位，标题最多占 58%。宽度降至 760、520 像素时，横向位置分别为 67%、64%，标题上限为 68%、83% | [首页布局](../../frontend/src/plan/plan.css) 中的 `.landscape` 及伪元素。只需恢复原裁切时对照 [V1 断点](home-v1.md) |
| 全站色彩与字形 | V2 独立维护色板、纸纹、本机字库与减少动态效果规则 | [基础主题](../../frontend/src/theme.css) · [导航](../../frontend/src/shell.css) · [共用控件](../../frontend/src/styles.css) |
| 学习和考点 | 沿用 V1 自检流程，V2 以侧目录、章首和横线稿纸组织内容 | [章首](../../frontend/src/learning/chapter.css) · [知识地图](../../frontend/src/knowledge/knowledge.css) · [讲义](../../frontend/src/materials/materials.css) |
| 作答和复盘 | 沿用原来选项、括注和决策记录，调整视觉层级与窄屏布局 | [试卷](../../frontend/src/exam.css) · [决策](../../frontend/src/decisions.css) · [复盘](../../frontend/src/review/review.css) |
| 计时和周报 | V2 区分已记录、同期和所选日，保留原始样本量 | [计时](../../frontend/src/study-time.css) · [统计](../../frontend/src/stats.css) · [周报](../../frontend/src/WeekReport.tsx) |

从根目录提取某一版本的文件，使用新临时目录避免改动工作区。重新组合时只移植需要的选择器及对应资源，保留当前功能与无障碍修复。

```sh
out=$(mktemp -d) &&
git show ec6ed99:frontend/src/plan/plan.css > "$out/v1-plan.css" &&
git show e93e989:frontend/src/plan/plan.css > "$out/v2-plan.css" &&
git show e93e989:frontend/src/theme.css > "$out/v2-theme.css" &&
git show e93e989:frontend/public/art/cranes.jpg > "$out/cranes.jpg"
```

## 本机回看

在 `.local-data/design/2026-12-16/song-v2/` 打开 `desktop.html` 或 `mobile.html`。概念稿另有 `mobile.png`、`practice.png`、`week.png`。两版实拍分别保存在 `.local-data/previews/2026-12-16/song-v2/v1/` 和 `v2/`。同名文件逐对比较，手机加 `phone-` 前缀。

| 截图名（不含扩展名） | 对应页面与状态 |
| --- | --- |
| `home`、`plan`、`time` | 当天完成 1 项，共 4 项，本周已记 4 小时 48 分 |
| `learn`、`concept`、`topic` | 学习日志、概念详情、两期比重变化方向已展开参考 |
| `library`、`read` | 原创演示讲义、共 3 页的第 2 页 |
| `bank`、`practice`、`essay`、`paper` | 题库、同一份混合练习的客观题和主观题、纸面记录 |
| `review`、`result`、`stats`、`week`、`search` | 历次记录、已交卷订正、统计、当周对比、查找“比重” |
