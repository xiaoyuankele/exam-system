# 备考手记 · 设计档案

**对话入口**　全站风格与单页、组件、某个状态的视觉问题都可以直接提给「前端视觉设计」。该对话使用[项目技能](../skills/exam-visual-design/SKILL.md)维护本档案，与[需求台账](../REQUIREMENTS.md)共用编号。确定要实施的部分按[交接模板](templates.md#前端视觉交接)交给前端开发，设计对话再对照实际页面复核。

**当前版本**　[宋韵 V2.2 · 松烟朱印](versions/song-ink.md) 的「配色与字体」联合稿已在本机使用。保留首页山水，短题签用书法字，阅读与数字用宋体。字体视觉层次的进一步细分暂缓。见[实机复验](reviews/2026-12-19-song-ink.md)。

**首页正式布局**　[今日任务 · 桌面 C2](versions/today-c.md#前端视觉交接)（Q-37）已在本机实施并通过[落地复核](reviews/2026-12-19-today-c2.md)。本机打开 `.local-data/design/2026-12-19/today-c2/release/index.html` 回看选定稿与实现。

**备考计划桌面周历**　[每周安排 · A 山形曲线](versions/plan-c.md#前端视觉交接)（Q-38）已在本机实施并通过[落地复核](reviews/2026-12-20-plan-week.md)。打开 `.local-data/design/2026-12-20/plan-week-review/index.html` 对比选定稿与实现。B 稿保留供回看。本机对照页为 `.local-data/design/2026-12-19/plan-week/index.html`。保留[计时区反馈](versions/plan-c.md#首轮反馈)和同级 `plan-c/index.html` 的 C 原稿与正式版对照。

**知识地图排版**　[全景总览与专注学习 C](versions/knowledge-c.md)（Q-40）已在本机实施并通过[复核](reviews/2026-12-20-knowledge.md#c-方案落地复核)。[长卷原件档案](originals/knowledge-scroll.md)。打开 `.local-data/design/2026-12-20/knowledge-c/index.html` 查看改版前后、样稿与实机。

**首页设计历程**　本机打开 `.local-data/design/2026-12-19/today-c2/index.html` 对比 C 初稿与 C2 的整页、山水过渡和下方三栏。原 `today-c/index.html` 保留正式版与 C 初稿的对照。

**本机对照**　打开 `.local-data/design/2026-12-19/song-ink/` 中的 `release-desktop.html`、`release-phone.html` 或 `release-small.html` 比较选定稿与实机。原始评审页 `index.html` 仍保留当时的版本标记与选项。

同一组演示数据的两版截图保存在本机 `.local-data/design/2026-12-16/song-v2/` 下的 `desktop.html` 和 `mobile.html` 回看页中。每页可打开 17 组原图。截图与回看页需要保留相对路径。

| 想做什么 | 从这里开始 |
| --- | --- |
| 确认哪些原则可以复用 | [视觉规范与待定项](system/direction.md) |
| 收录一份参考 | [宋画与开源字形](references/song-v2.md) · [《雾山五行》带来的联想](references/wushan.md) |
| 找画作、创作依据和文件 | [内页插画和字库](originals/song-v2.md) · [首页山水图](originals/study-landscape.md) |
| 确认页面版本、裁切和截图 | [松烟朱印 V2.2](versions/song-ink.md) · [宋韵 V2](versions/song-v2.md) · [首页 V1.0 与同批页面](versions/home-v1.md) |
| 回看具体取舍和原因 | [V2.2 复验](reviews/2026-12-19-song-ink.md) · [V2 设计对照与复验](reviews/2026-12-16-song-v2.md) · [V1 分项评审](reviews/2026-12-16-home.md) |
| 开始下一条记录 | [按需复制模板](templates.md) · [项目技能](../skills/exam-visual-design/SKILL.md) · [需求台账](../REQUIREMENTS.md) |

## 怎样接着迭代

打开最近相关的页面版本，先看评审中哪些部分要保留。需要灵感时查参考，需要原件时查素材。新增记录后在上表补链接。每个页面独立编号，候选可用“知识地图 V1.1 A、B”区分。一次改动涉及多个页面时，在各页记录中引用同一条需求或同一次评审。

例如“保留首页山景，只研究知识地图的用色”。先固定同一个考点、学习进度、窗口和排版，仅变更配色。比较两版后，将本人选中的部分和理由写入评审。即便新配色获选，首页原画的版本号也保持不变。

## 存放边界

这里保存可公开的文字记录和项目内资源链接。个人截图、未公开方案和受限素材放在 Git 忽略的 `.local-data/design/`，已有演示截图沿用 `.local-data/previews/`。公开记录只写可分享的摘要、相对位置或标识。换电脑后若本地截图缺失，仍可从 Git 找回已跟踪的素材和样式，缺失的画面证据标记为待补。

本机的 `.local-data/design/2026-12-16/` 已生成两份回看页。`desktop-history.html` 对照桌面早期样张和交付截图，`overview.html` 汇集首页两种屏宽、知识地图、讲义、周报与查找。用浏览器打开即可，图片从原目录读取。迁移设计资料时一并保留截图目录和相对位置，或按[对照命令](templates.md)重新生成。
