# 本地练习与题库服务

## 日常启动

首次使用或前端更新后，在仓库根目录执行 `npm --prefix frontend run build`。安装下方 Python 依赖后，使用 `backend/.venv/bin/python -m backend.study` 同时启动页面和接口。打开 [本机学习工作台](http://127.0.0.1:5173/)，刷新练习或课程链接可继续使用。日常入口默认关闭每日演示题，显式设置 `EXAM_SEED_DEMO=1` 可启用。

使用 `--port` 可另选端口，监听地址固定为 127.0.0.1。`EXAM_WEB_DIST` 可指定另一份构建产物，`EXAM_DB_PATH` 可指定隔离数据库。开发时仍可使用下面的独立 API 启动方式。

## 开发启动

在仓库根目录使用 Python 3.12 执行以下命令。

```sh
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
backend/.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

启动后可在交互文档中查看题库、任务和作答接口。Vite 开发服务可将同源 `/api` 请求转发到 `http://127.0.0.1:8000`。[交互文档](http://127.0.0.1:8000/docs)

## 数据库与联调

启动时，服务将按编号迁移默认数据库 `backend/data/exam.sqlite3`。如果当天还没有任务，服务按本机日期加入两道原创演示题，每题 1 分。重启时沿用原数据库，历史提交保留。

联调时用下面的命令新建一个隔离库。要验证重启恢复，在同一终端按 Ctrl+C，然后重新执行最后一行，沿用当前的 `EXAM_DB_PATH`。

```sh
exam_test_dir=$(mktemp -d)
export EXAM_DB_PATH="$exam_test_dir/exam.sqlite3"
backend/.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

要验证空任务，使用新的数据库路径并设置 `EXAM_SEED_DEMO=0`。自动化测试也可调用 `create_app(db_path=..., seed_demo=False)`。

## 从题包到一次独立练习

1. 调用 `POST /api/bank/imports/starter` 预览原创专项，或通过 `GET /api/bank/starter.md` 下载同一份 Markdown 模板。自编题可直接以 `text/markdown` 上传 UTF-8 文本至 `POST /api/bank/imports/preview`，上限 8 MiB。带图的试卷按原有相对目录打包为 ZIP，以 `application/zip` 上传至同一接口，上限 32 MiB。预览包含卷名、原题号、qid、模块、分类、考点、题目内容及阻塞问题。预览中的图片使用 `/api/bank/imports/{id}/images/{image_id}`。
2. `issues` 为空时，调用 `POST /api/bank/imports/{id}/commit`。同卷同 qid 的相同内容计入 `skipped`，内容改变时创建新版本并计入 `revised`。重试同一个确认会返回该次确认的原结果。并行预览遇到相互冲突的修订时返回 409，可以重新预览。
3. 从 `GET /api/bank/questions` 按卷名和题号选择当前版本 ID，再向 `POST /api/bank/practices` 发送 `{"question_ids":[…]}`。打开 `GET /api/tasks/{task_id}` 取得按选择顺序排列的题目，用原有交卷接口评分。独立练习固定到组题时的版本，练习前后都可按 task_id 找回。

同卷的 `lesson.01` 和 `lesson.02` 是两道题。编号可用字母、数字、下划线和短横线，点号用于分隔非空段。引用式图片和行内图片都须在 ZIP 中找到可解码的原件。单文件缺图、选项勾号与参考答案不符、重复声明答案都会阻止确认。

题号后的第一行可写 `**题型**：多选`。单选、多选、不定项、判断分别对应 `question_type` 的 `single`、`multiple`、`variable`、`judgment`。省略或显式写单选沿用旧指纹。判断题可以省略选项，A 为正确，B 为错误。多选和不定项的选项编号用单个大写字母，参考答案可写 `AC` 或 `A、C`。多选参考答案至少两项，不定项至少一项。

用 `GET /api/bank/mixed.md` 下载混合样卷，或用 `POST /api/bank/imports/mixed` 直接预览。样卷后两题共用材料 2。题号下一行写 `**题型**：主观题`，可再逐行写 `**字数**：100` 和 `**分值**：10`。题干之后可用 `**参考答案**` 引出参考文本，用 `**解析**` 引出分点依据和配图。练笔可以省略参考答案和分值。任务只提供题干、材料与可空的 `word_limit`、`self_max_score`，预览和交卷详情才能查看 `reference_answer`。

**前端显示图片**　题干、材料和选项的图片分别属于本题的 `images`、`material.images` 和对应的 `option.images`。混排文本里的 `[[image:N]]` 对应本字段数组中的第 N 张图，序号从 1 开始。纯图片选项的 `text` 可为空，选择时仍提交该选项的 `id`。解析的占位符使用专属数组 `explanation_images`，同一公式多次出现时每次都有独立位置。将文字作为文本节点渲染，将图片作为使用接口 URL 和 alt 的 `img` 元素渲染。没有占位符时按顺序显示随附图片。练习接口只返回答题所需内容。

2026-11-24 在独立临时库验证指定的 2026 国考地市级资料分析样卷。首次导入 20 题，再次导入跳过 20 题。4 组共享材料共服务 20 题，82 张不同 PNG 与原件逐字节相符，75 处解析插图均保留顺序。第 5、18 题各有四个纯图片选项，第 15 题有题干图。选择这三题交卷得 3/3，重开应用仍可恢复成绩。公开测试使用自制试题和生成的图片。

## 作答时标记和写括注

作答页从 `GET /api/tasks/{task_id}/annotations` 恢复这次练习的批注。保存时由客户端生成批注 ID，向 `PUT /api/tasks/{task_id}/annotations/{annotation_id}` 发送完整记录。下面的请求在演示题 q1 的题干中标记“上月”。

```json
{"question_id":"q1","target":"stem","option_id":null,"start":3,"end":5,"quote":"上月","note":""}
```

- 在同一地址重发只保留一条记录。填写或修改 `note` 即可添加括注，使用 DELETE 取消。选项批注传 `target: "option"` 和实际的 `option_id`。
- `start`、`end` 按原字符串的 UTF-16 单位计算，包含起点、排除终点。`quote` 必须与该位置的原文相同。图片后的文字按完整 `[[image:N]]` 占位符计算偏移，跨图选区包含整个占位符。标记整个题干或选项时传两个 null 和空字符串 `quote`，纯图选项也可使用这种方式。
- 正式交卷后，从 `GET /api/attempts/{attempt_id}` 的 `annotations` 数组回看。保存或取消批注与交卷共用 SQLite 写事务。先保存的内容进入正式记录，先交卷则后续修改返回 409。新建练习有独立的批注，旧作答返回空数组。

## 正式交卷

先读 `GET /api/tasks/today`。首次向该任务的 `/submission` 发起 PUT 时，SQLite 在同一事务中校验所选答案、计算得分，并保存题目版本、来源、选项、正确答案、计分规则和分值。按任务设置的唯一约束保证只有一条正式作答。重复提交时按题目与选项的映射比较，键顺序不影响结果。更改有效答案返回 409。未知题目、无效选项和请求格式错误返回 422。

刷新后从今日任务取出 `attempt_id`，调用 `GET /api/attempts/{attempt_id}` 取回成绩。漏答得 0 分，本轮 `review_status` 为 `not_started`，`review` 为 null。

首次交卷可附 `decision_versions`，传入已读取的全部题目草稿版本。空对象表示尚无任何草稿。其他窗口增改题目后，服务返回 `409 stale_decision`，需重新核对。已交卷的相同答案重试仍返回原作答。

多选和不定项按选项集合完全相同给 1 分，少选、错选或未答均为 0 分。草稿的 `selected`、`choices` 和提交的 `answers` 使用紧凑字符串，`CA` 会保存为 `AC`，重复字母会被拒绝。清空选择等同未答。连续增加选项不会计为改选，撤销或替换才计入。排除、待定和批注仍逐个选项保存。

## 申论原文与本人自评

主观题的 `question_type` 为 `written`，草稿放在 `selected`，提交原文放在 `answers`。选项记录、待定和排除传空数组。正文保留换行和标点，纯空白按未写处理。题目字数仅作提醒，每题正文和反思各最多保存 20000 个字符。

纸卷交卷时，服务按题号记录对应页 ID。若有 `has_paper_answer` 且无正文，表示仅有纸面作答。根据 `paper_page_ids` 在原任务的 `GET /api/tasks/{task_id}/pages` 中找到原图及该题选区。文字与纸面证据并存也只计一道已写。

历史和详情中的 `written_total`、`written_count`、`written_pending` 分别统计主观题总数、已写数和已写待自评数。已写的结果为 `written`，未写为 `unanswered`。客观分数和正确、错误、漏答数量单独统计，纯主观卷的分数与满分都为 null。统计行保留主观作答，但 `points`、`earned` 为 null。练习验证和本机模型追问仅选择客观题。

对照定稿后，向 `PUT /api/attempts/{attempt_id}/written/{question_id}` 提交 `{"score":8.5,"reflection":"遗漏了反馈渠道。","version":0}`。无分值或没有正文和纸面选区时，只能将 `score` 设为 null 并填写反思。返回的自评含 `assessed_at`，再次修改时传上次返回的 `version`。相同内容重试保留原版本和时间，过期改写返回 409，越界或空自评返回 422。作答详情中每题的 `self_assessment` 可重新读取，自评不会改写原文或客观成绩。

导入时可识别全角缩进、冒号在星号内和行内的 Markdown 参考答案标记。共享材料、题干或选项中有无法确认边界的答案和解析提示行时，预览会列出位置并阻止确认。请将参考内容移到对应题目后的独立标记下。

## 限时模考与纸卷

创建练习时可传 `kind`，取值为 `practice`、`mock` 或 `paper`。限时模考从创建时开始，`duration_minutes` 为 1–300 分钟，省略时取 120 分钟。用 `GET /api/tasks/open` 接续未交卷的自选练习。到期后按服务端截止时刻和已保存的选项结算，服务重启或访问任务、历史、统计时补办到期收卷。交卷前的改选、标注和首次提交与收卷使用同一写锁。

作答详情的 `study_time_overlap` 表示本场与主动计时的运行区间或已登记的另一场模考有重叠。用户核对后可调用 `PUT /api/attempts/{id}/study-time` 将模考用时记入开始日，`study_time_recorded` 表示已登记。重复确认沿用原时间条目及其后续更正。两场模考时间重叠时只允许登记一场，另一场返回 `409 mock_time_overlap`。首尾相接的两场可分别登记。

纸卷照片支持静态 JPEG、PNG、WebP，单张上限 15 MiB、5000 万像素、单边 12000 像素。每张原图使用独立 UUID。区域坐标按图宽高归一化，整页可用 `x=0, y=0, width=1, height=1`。保存区域时必须在请求体传入该页的字符串版本 `base_revision`，删除页时使用同名查询参数。创建、重建和区域变化都生成新版本。过时的改写或删除返回 `409 stale_page`。交卷后仍可回看原图和区域。

手机传图由用户手动开启。后端在局域网私有地址的随机端口临时提供选图和上传页，主应用继续监听本机回环地址。一次只开放一份纸卷，有效期 5 分钟。手动关闭、切换传图会话或交卷会撤销旧链接。测试可显式设置 `EXAM_TRANSFER_HOST=127.0.0.1`。没有可用局域网地址时，可在电脑上直接上传。

本地识别在 macOS 上使用 Swift 和系统 Vision，其他环境可使用已安装的 Tesseract 命令。识别只返回原文和待核对候选。重复题号、模糊行、超出卷内题号的行和已有选择由本人对照原图处理。识别环境不可用时仍可手动填涂。

## 历次作答与交卷对照

调用 `GET /api/attempts` 可按交卷时间从新到旧取回正式作答。每项含带时区的交卷时间、原分数，以及答对、答错、未答三类题数。打开某次作答后，按 `task_id` 取回当时的题目，用作答详情中的 `results` 按原题序对照参考答案、`answers` 和 `annotations`。

每题的判定依据交卷时的评分快照，题源解析来自该次练习固定的题目版本。缺少解析时返回空文本和空图片数组。解析中的 `[[image:N]]` 对应 `explanation_images` 的第 N 项；使用该项返回的 URL，即可通过本次作答、题目和图片三者的归属检查取得原图。

## 逐题复盘与本机辅学

向 `POST /api/attempts/{attempt_id}/review` 发送空请求或 `{"mode":"rules"}`，即可生成逐题复盘。按交卷依据整理答错、未答、改选、提示、猜答、选项标记和个人批注。已归类的题目会附上该题型的核对方法。可在题目对应的复盘项中填写错因和反思，并将建议采纳为计划任务。任务中的 `source_attempt_id`、`source_task_id` 和 `source_question_id` 用于回到原题。

在学习中心更正作答方式时，规则摘要、证据和建议会同步更新。原始决策、个人订正、采纳的计划和已经选出的本机追问分别保留。在同一道题的另一次练习中看过提示或交卷看到答案后，尚未交卷的首次练习失去独立首答资格。已经交卷的独立首答保留原判定。

复盘项的 `plan_day` 和 `plan_status` 随关联任务的改期、完成或取消更新。未采纳时两项都返回 null。重放采纳请求依旧指向原任务。

主动选择 `{"mode":"local"}` 时，服务先保存规则复盘，再用独立 Python 进程为最多三道代表题筛选追问。请求返回 202 时可通过作答详情查询状态。模型输入限定为本题文字、个人记录和候选追问，只有已核对题目归属的候选可以写入。运行失败可重试，订正内容和已采纳的计划继续保留。

本机辅学使用 `EXAM_AI_PYTHON` 和 `EXAM_REVIEW_MODEL`，默认是项目下的 `.local-data/ai-runtime/bin/python` 和 `.local-data/models/qwen3-1.7b`。Apple 芯片环境使用 MLX LM 0.32.2，模型文件需提前在本机准备好。普通服务只安装 `backend/requirements.txt` 即可使用规则复盘。

## 分类、决策与统计

用 `GET /api/outline` 读取分类目录。重导原包可补题源标签，`PUT /api/bank/classification` 手动调整的主分类优先，适用于同题不同版本及历史作答。旧题重练时，将本次作答中的题目 ID 传给 `POST /api/attempts/{id}/retry`，新练习沿用原题版本。

作答时用 `GET /api/tasks/{task_id}/decisions` 读取草稿，向同一路径追加题目 ID 后以 PUT 保存。新建可传 `version: 0`，编辑传上次返回的版本号。相同内容重试返回已有记录，版本过期的修改返回 409。交卷后草稿定稿，练习分按实际提交的答案计算。

`GET /api/performance` 支持可选本地日期 `start` 和 `end`，含首尾两天。每行对应一道已交卷的题。首答依据所有日期的历史判定，学习中心已确认的作答方式优先。未记录的题目用时返回 null。逐题停留时间独立于备考时间账本。

## 备考时间

`GET /api/study-time?day=YYYY-MM-DD` 返回所选日期所在周的计划和已完成明细，周一开始。省略日期时查询本周。`today` 始终取服务器本机日期，`timer` 返回全局正在运行或暂停的计时。

- `PUT /api/study-time/plan` 按周更新目标，接受 1–10080 分钟或 null。补记与更正使用 `PUT /api/study-time/entries/{id}`，时长为 1–86400 秒，同一条记录重试时复用 UUID。
- `POST /api/study-time/timer` 开始时传入新 UUID、活动和版本 0。暂停、继续、结束时使用最近一次读取到的 ID 和版本。成功返回 204；遇到 409 时重新读取当前计时。计时跨周归开始日，扣除暂停后按整秒入账，最少 1 秒。更正已结束的计时时保留 `timer` 来源。

## 阶段、周重点和每日任务

用客户端生成的 UUID 依次向 `/api/plan/stages/{id}`、`/api/plan/focuses/{id}` 和 `/api/plan/items/{id}` 发送 PUT 请求。临时任务可将 `focus_id` 和 `concept_id` 都设为 null。周重点以周一为起始日，首次安排任务时，日期须落在重点所在周及所属阶段内。

`GET /api/plan?day=YYYY-MM-DD` 返回所选周的安排。早于今天、仍待完成且在所选周之外的任务列在 `carryover`。跨周改派后，`focus_id` 指向当前重点，`original_day` 和可选的 `original_focus_id` 用于追溯首次安排。调整已归档阶段的重点前需先恢复原阶段。

完成或取消正在计时的任务前，先暂停或结束计时。暂停后即使任务已经完成或取消，仍可结束计时并记入已累计的时长。需要继续计时或调整已完成任务时，先单独把任务状态改回 `todo`。

开始计时或补记时传 `plan_item_id` 可关联任务。更正时省略该字段保留原关联，显式传 null 解除关联。任务的 `actual_seconds` 汇总所有关联的已结束记录。任务改期后，时间账本仍按实际学习日期统计。

## 学习中心

用 `POST /api/learning/imports/preview` 预览 v1 归档。确认后，同日、同来源、同 ID 的内容以最新修订为准。不同来源讨论同一概念时各保留一条记录。未入库的题目按卷名和 qid 暂存，导入对应题库后自动关联。

点击读取本地归档时，`GET /api/learning/inbox` 从新到旧按条目过滤旧稿和已导入内容，最多返回 20 份待处理文件。默认库使用项目下的 `.local-data/learning/inbox/`。隔离库只读取 `EXAM_LEARNING_INBOX` 显式指定的目录。读取和确认均保留磁盘原件。

从概念开始练习时，服务复用本概念未交卷的任务，或选一题未见过的现行版本。交卷后回到学习中心确认作答方式。判断首答时按稳定题目标识追溯已交卷的练习。补录例题按学习日和作答本地日比较，只有更早的学习日才会将已有首答改判为重做。

学习归档预览的 `matched_concept_id` 标识已匹配的概念，确认结果的 `concept_ids` 按条目 ID 返回实际归属。概念先使用手动关联与归档中的题目，再按同模块内的概念名和别名精确匹配题库主考点。练习开始后保留这次使用的题目版本与来源。

## 知识地图与辨析自检

`GET /api/knowledge` 按模块和考点归集证据。`builtin` 标识参考目录内的考点，`learned`、`retold`、`history` 分别表示学习记录、个人复述和辨析自检。`attempted` 与 `correct` 只统计确认独立作答的新题。题库主分类和概念关联同时命中同一道题时，在该考点内按稳定题目标识去重。

选择、标记、括注或使用提示会留下首次接触记录。即使另一份练习先交卷，原题修订版仍按同一道题核对。历史答错、未答、猜答和提示次数持续保留。独立答对同考点新题后，待巩固清单只提示本次验证及之后出现的答题问题，主动疑问和到期提醒单独保留。

`PUT /api/knowledge/checks/{uuid}` 保存自检回答、当时的题目和参考要点。重试复用同一个 UUID。复习间隔依次为当天、1、3、7、14、30 天。重学回到当天，较难缩短一级且至少隔一天，良好前进一级，轻松前进两级。同日多次自检都以前一学习日的间隔为基准，按最后一次自评排期。

`POST /api/knowledge/practice` 接续该考点的未交练习，或从关联的未见题创建一次学习练习。交卷后到学习中心确认作答方式。没有可用题时返回 409。

向 `POST /api/knowledge/schedule` 传入 `module`、`topic` 和 `day` 可安排 10 分钟复习。同日同考点复用未取消的安排，手动同名任务独立保留。计划的 `review_module`、`review_topic` 随来源概念的改名或别名修订更新。取消后可重新采纳，此时再恢复旧任务会返回 409。

从 016 升级时，017 用原模块和考点核对概念名、现有别名、自检和归档历史。只有唯一匹配才回填来源 ID。未匹配或有歧义时保留原名称，用户手动编辑的计划关联继续独立保存。

## 课程与讲义

向 `POST /api/materials` 发送原文件字节，查询参数为 `filename`、`module` 和可选的 `title`。同一文件的 SHA-256 摘要对应同一条记录。原件在 SQLite 文件旁的 `<数据库文件名>.materials/`，例如 `exam.sqlite3.materials/`。备份时请同时保留数据库和对应目录。原件遗失时，上传相同内容可恢复原件和已有进度。

PDF 按真实页码保留空白页。TXT 和 Markdown 按非空行分段，页码和段落序号从 1 开始。音视频位置按秒记录，原件读取支持 HTTP Range。书签可关联学习概念，学习中心的 `material_bookmarks` 能查回资料和定位。

音视频支持导入 SRT、VTT 和纯文本。纯文本缺少时间戳，默认链接到开头。字幕来源 `original`、`manual`、`machine` 分别代表原件提取、本人录入或导入、机器转写。保存时将读取到的 `transcript_revision` 作为整数 `base_revision` 传回。无字幕时版本为 0，手动校正和机器转写共用同一版本序列。当前相同内容可重试，过时改写返回 `409 stale_transcript`。

已知音视频时长时，`duration_seconds` 用于校验进度、书签和字幕位置。片尾 1 毫秒以内的浮点或字幕舍入误差按片尾处理。只有基于码率的估算时，时长保留为 null。

按需转写通过独立 Python 进程运行 faster-whisper。默认解释器为项目内的 `.local-data/ai-runtime/bin/python`，模型目录为 `.local-data/models/whisper-small`。可用 `EXAM_AI_PYTHON` 和 `EXAM_WHISPER_MODEL` 指定其他本地路径。服务仅使用本机模型，采用 CPU int8 和中文识别。未准备好运行环境时可以先导入字幕，或在准备好后重试失败任务。

主服务的 `backend/.venv` 用 `av==19.1.0` 校验媒体和读取时长。独立转写环境使用 `faster-whisper==1.2.1` 和 `av==16.1.0`。只有模块为「资料分析」时才传入固定术语提示，帮助模型区分基期量、现期量等词。文件名不参与提示，识别内容按原输出保存。

## 每周回顾与收起练习

`GET /api/reports/week` 默认返回本地周一至今天及上周同期。传入 `day=YYYY-MM-DD` 可查看过去完整周与前一周。未来周或缺少可对照前一周的日期返回 422。每段的 `end` 是周日，`through` 是实际统计截止日，`planned_minutes` 仍为整周预算。

每日时长取已入账的时间记录。任务按当前安排日统计，排除取消项。学习记录与本人复述按现行归档计算，自检次数按实际提交日计算。客观题总量包含未答，独立首答只统计确认独立且实际作答的新题。主观已写数量单列。更正时间或作答方式后，再次读取即可看到变化。

向 `PUT /api/tasks/{task_id}/visibility` 发送 `{"hidden":true}` 可收起未交的自选练习或纸卷。用 `GET /api/tasks/open?include_hidden=true` 查回，发送 `{"hidden":false}` 恢复。收起后首页跳过该练习，读取任务或学习记录保持收起状态。在学习中心或知识地图明确续练会恢复同一个任务。已交卷和限时模考拒绝改动可见性。

## 本机查找

向 `POST /api/search` 发送 `{"query":"比较基准","scope":"all"}`。去除首尾空白后允许 1 至 80 个字符。按字面片段匹配，忽略大小写及空白，百分号和下划线可直接查找。综合查找每组返回最多 5 项，指定单类时最多 30 项。只返回有匹配的组，`total` 是该组去重后的总数。

概念和复述进入学习中心，命中本人自检答案时进入对应的自检历史。同一概念只出现一次。课程使用现行文稿和书签的实际位置，题库只查询当前版本的题干、题号和 qid。已交记录可查个人括注、思路、纸面批注、错因和反思。计划链接按日期和任务 ID 定位。服务不保存检索历史，查询与摘录均在本机处理。

## 契约与验证

```sh
backend/.venv/bin/python -m backend.export_openapi
backend/.venv/bin/python -m pip install -r backend/requirements-test.txt
backend/.venv/bin/python -m unittest discover -s backend/tests -v
```

前端使用 `backend/openapi.json` 生成类型。测试逐例创建临时数据库，覆盖导出契约一致性、空任务、图片归属、漏答与错答计分、重试、冲突、请求校验、并发和成绩恢复。

2026-11-24 的真实 HTTP 验证使用隔离库。Uvicorn 进程 41330 交卷后退出，进程 41412 从同一库查回作答 `340dfe02-394b-4372-99d2-7e60e9e986cd`，答案为 `{"q1":"a"}`，成绩为 1/2。重放请求返回 200 和同一个 ID。提交不同有效答案返回 409，三类非法请求分别返回 422。题图返回 `image/png`，1523 字节与原文件相同，使用另一道题的 ID 取图返回 404。
