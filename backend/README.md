# 本地练习与题库服务

## 日常启动

首次使用或前端更新后，在仓库根目录执行 `npm --prefix frontend run build`。安装下方 Python 依赖后，使用 `backend/.venv/bin/python -m backend.study` 同时启动页面和接口。打开 [本机学习工作台](http://127.0.0.1:5173/)，刷新练习或课程链接可继续使用。日常入口默认关闭每日演示题，显式设置 `EXAM_SEED_DEMO=1` 可启用。

使用 `--port` 可另选端口，监听地址固定为 127.0.0.1。`EXAM_WEB_DIST` 可指定另一份构建产物，`EXAM_DB_PATH` 可指定隔离数据库。开发时仍可使用下面的独立 API 启动方式。

默认启动先复用 `scripts.study_backup.workspace_root` 检查学习库和归档位置。尚未迁移时沿用原目录，标准应用目录迁移后如果链接或安装记录不完整，服务会在打开数据库前停止并提示检查。显式指定隔离库时跳过此检查。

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

## 先记原话，再整理

速记独立于原 JSON 收件箱。先生成 UUID，向 `PUT /api/learning/captures/{id}` 发送 `{"day":"2026-12-20","text":"为什么这里要除以上一期？"}`。原话最长 10000 字。保存不调用模型，不需要预先选模块或概念。相同 UUID 和内容重试返回当前记录，内容冲突返回 409。同文不同 UUID 仍保存原件，`duplicate_of` 指向先前记录。

可选的 `context.kind` 支持 manual、plan、material、knowledge、practice、review。服务按来源核对计划、课程位置、概念、任务和题目，保留题号、位置及选中文字。复盘来源必须已经交卷。题号只用于回到原题，记录疑问不会产生答题记录，也不会把这道题记为已见。

从计划补记时，`day` 始终是速记和归档的记录日。回到计划用只读的 `source_plan_day` 和 `context.plan_item_id`，任务改期后重新读取即返回当前安排日。无关联任务时该字段为 null。

- `GET /api/learning/captures` 可按 `day`、`status`、`q` 组合筛选原文和识别稿，新记录在前。追加 `/{id}` 查详情，追加 `/{id}/attachment` 读取原始媒体。
- `POST /api/learning/captures/{id}/analyze` 传 `{"version":1}`。按需在本机识别和整理，结束后再次检查版本。只有待整理记录可以分析。识别或模型不可用时查看 `notice`，可继续手动整理或带新版本号重试。
- `POST /api/learning/captures/resolve` 传 `items` 数组，每项含 `id`、`version`、`action`。待整理记录可选 `skip` 或 `file`，跳过后可用 `restore` 恢复。归档时提交一条或多条 `entries`，例如 `[{"module":"资料分析","concept":"增长率的比较基准","kind":"question","content":"为什么这里要除以上一期？"}]`。同一批次全部成功才会提交，版本或状态冲突返回 409。

只有确认归档后才写入学习日志。原建议保留在 `suggestions`，采用的分类和内容按拆分顺序保存在 `filed_entries`。日志的 `source_id` 为 `capture:<UUID>`，外部归档不能改写该来源。疑问可以进入待解决项。笔记、技巧和反思均不会计入本人复述或独立验证。迁移 020 保存原件与整理状态，021 增加最终条目。早期测试库未记录的人工分类保留为空。

只传附件时正文传空串。`attachment` 包含 `kind`、`mime` 和裸 Base64 的 `data_base64`。原件上限 10 MiB，含编码的保存请求上限 15 MiB。单张 JPEG、PNG、WebP 图片复用答卷解码限制。录音支持 WAV、WebM、Ogg、MP4、MP3、AAC，单音轨，最多双声道、5 分钟。附件原件保存在 SQLite 中，随数据库一起备份。识别稿超过 10000 字时保留前 10000 字并提示。

截图沿用本机 Vision 或 Tesseract。语音使用课程转写的离线 Whisper 环境。整理沿用本机辅学的 MLX LM 环境，只发送给本地子进程，每次最多核对 8 段，每段最多读取 600 字。正文由原话或识别稿拆分，模型只能建议类型、模块和可核对的考点，需本人确认。没有模型时可使用同样的保存、查找和确认流程。

## 知识地图与辨析自检

`GET /api/knowledge` 按模块和考点归集证据。`builtin` 标识参考目录内的考点，`learned`、`retold`、`history` 分别表示学习记录、个人复述和辨析自检。`attempted` 与 `correct` 只统计确认独立作答的新题。题库主分类和概念关联同时命中同一道题时，在该考点内按稳定题目标识去重。

选择、标记、括注或使用提示会留下首次接触记录。即使另一份练习先交卷，原题修订版仍按同一道题核对。历史答错、未答、猜答和提示次数持续保留。独立答对同考点新题后，待巩固清单只提示本次验证及之后出现的答题问题，主动疑问和到期提醒单独保留。

`PUT /api/knowledge/checks/{uuid}` 保存自检回答、当时的题目和参考要点。重试复用同一个 UUID。复习间隔依次为当天、1、3、7、14、30 天。重学回到当天，较难缩短一级且至少隔一天，良好前进一级，轻松前进两级。同日多次自检都以前一学习日的间隔为基准，按最后一次自评排期。

`POST /api/knowledge/practice` 接续该考点的未交练习，或从关联的未见题创建一次学习练习。交卷后到学习中心确认作答方式。没有可用题时返回 409。

向 `POST /api/knowledge/schedule` 传入 `module`、`topic` 和 `day` 可安排 10 分钟复习。同日同考点复用未取消的安排，手动同名任务独立保留。计划的 `review_module`、`review_topic` 随来源概念的改名或别名修订更新。取消后可重新采纳，此时再恢复旧任务会返回 409。

从 016 升级时，017 用原模块和考点核对概念名、现有别名、自检和归档历史。只有唯一匹配才回填来源 ID。未匹配或有歧义时保留原名称，用户手动编辑的计划关联继续独立保存。

## 课程与讲义

向 `POST /api/materials` 发送单个原文件的字节，查询参数为 `filename` 和可选的 `module`、`title`。未填写标题时使用去掉扩展名的文件名，未填写科目时归为“未分类”。多选时每份文件独立提交，按清单顺序处理相同内容，失败只重试对应文件。首次成功返回 HTTP 200 和 `import_status: "created"`，同内容重导或并发重复返回 HTTP 200 和 `import_status: "existing"`。只有上传响应附带此字段。

同一文件的 SHA-256 摘要对应同一条记录。重导保留最先成功的资料 ID、原始文件名和已编辑的信息。同名不同内容分别入库。原件在 SQLite 文件旁的 `<数据库文件名>.materials/`，例如 `exam.sqlite3.materials/`。备份时请同时保留数据库和对应目录。原件遗失或损坏时，上传相同内容可恢复原件，保留阅读进度和书签。

### 编辑资料信息

迁移 023 为新旧资料增加独立的 `metadata_revision`，初始为 0。课程、老师、章节默认空串，标签默认空数组。仅资料信息发生实际变化时修订号加一，阅读位置、书签和字幕版本独立维护。

- `PATCH /api/materials/{id}` 发送读取到的 `base_revision` 和至少一项修改。例如 `{"base_revision":0,"title":"资料分析基础课","teacher":"陈老师","tags":["计算","复习"]}`。成功返回完整的最新资料信息。
- `PATCH /api/materials` 只批量修改科目。示例请求为 `{"items":[{"id":"资料一的 ID","base_revision":1},{"id":"资料二的 ID","base_revision":0}],"module":"资料分析"}`。一次事务先核对完整选择，再保存实际变化的资料。返回的 `materials` 数组只含所选资料，顺序与请求一致。

省略的字段保留原值。标题去首尾空白后必须非空，科目留空归为“未分类”。`course`、`teacher`、`chapter` 可用空串清空，`tags` 可用空数组清空。标签去首尾空白后按原文字面去重，保留首次出现顺序，忽略空标签。非法字段、显式 null、空选择或重复 ID 返回 422，选中资料缺失返回 404。相同结果重试不重复修订，过期修改返回 `409 stale_metadata`，整批不写入。

编辑和冲突核对时通过 `GET /api/materials` 读取最新列表，不会改变“最近打开”排序。打开阅读器才用 `GET /api/materials/{id}` 记一次访问。全局查找可以匹配当前标题、科目、课程、老师、章节与标签，沿用路径过滤和原页码或时间定位。概念书签显示当前资料标题。历史速记保留原始标题、科目、原话和位置，回链通过 `material_id` 读取当前显示名。

### 阅读、书签和字幕

PDF 按真实页码保留空白页。TXT 和 Markdown 按非空行分段，页码和段落序号从 1 开始。音视频位置按秒记录，原件读取支持 HTTP Range。书签可关联学习概念，学习中心的 `material_bookmarks` 能查回资料和定位。

音视频支持导入 SRT、VTT 和纯文本。纯文本缺少时间戳，默认链接到开头。字幕来源 `original`、`manual`、`machine` 分别代表原件提取、本人录入或导入、机器转写。保存时将读取到的 `transcript_revision` 作为整数 `base_revision` 传回。无字幕时版本为 0，手动校正和机器转写共用同一版本序列。当前相同内容可重试，过时改写返回 `409 stale_transcript`。

已知音视频时长时，`duration_seconds` 用于校验进度、书签和字幕位置。片尾 1 毫秒以内的浮点或字幕舍入误差按片尾处理。只有基于码率的估算时，时长保留为 null。

按需转写通过独立 Python 进程运行 faster-whisper。默认解释器为项目内的 `.local-data/ai-runtime/bin/python`，模型目录为 `.local-data/models/whisper-small`。可用 `EXAM_AI_PYTHON` 和 `EXAM_WHISPER_MODEL` 指定其他本地路径。服务仅使用本机模型，采用 CPU int8 和中文识别。未准备好运行环境时可以先导入字幕，或在准备好后重试失败任务。

主服务的 `backend/.venv` 用 `av==19.1.0` 校验媒体和读取时长。独立转写环境使用 `faster-whisper==1.2.1` 和 `av==16.1.0`。只有模块为「资料分析」时才传入固定术语提示，帮助模型区分基期量、现期量等词。文件名不参与提示，识别内容按原输出保存。

## 课程总结笔记

同一份 PDF、文本或音视频可按课或章节建立多篇总结。用 `/materials/{material_id}?note=list` 打开清单，`?note={note_id}` 进入单篇。笔记位置是写作锚点，读取、保存、查看历史和挑选引用都不会改变最近阅读顺序或进度，也不会增加学习记录、计时、计划或成绩。

1. `GET /api/materials/{material_id}/note-sources` 按必填的 `kind` 选择来源，可传 `q`、`offset`、`limit`。速记、书签和已收录例题限本资料。演草纸可跨日期查找，知识地图按实际模块和考点查找。
2. `PUT /api/materials/{material_id}/notes/{note_id}` 使用客户端生成的 UUID。新建传 `base_revision: 0`，续写传当前版本号。完整发送 `title`、`day`、`position` 和七个文本字段 `summary`、`theory`、`techniques`、`pitfalls`、`questions`、`reflection`、`next_step`，以及 `refs`。未填写的段落可传空串。文字、图片、引用至少有一项。PDF 页码和文本段号从 1 开始，音视频接受 0 和小数秒。
3. 引用只提交 `kind`、`id`、`module`、`topic`。知识地图用模块和考点，ID 留空。其他类型用记录 ID，模块和考点留空。重复引用按首次出现的顺序保留。链接和短摘录由服务端生成。原始例题 ID 指向 `/materials/{material_id}?example={例题ID}&position={物理页}`，不附题库答案。演草纸优先摘录本人校对和卡点，只有识别文字时注明 OCR。
4. GET 同一笔记地址读取当前版，追加 `/history` 查看倒序版本。相同内容重试不新增版本，过期的不同手稿返回 409。恢复历史时需本人确认，再用当前版本号提交旧正文和引用标识，原有版本继续保留。历史保留写入时的标题和来源快照，来源删除后保留提示和摘录，链接失效。即使书签编号被复用也不指向新书签。
5. `GET /api/course-notes` 按 `material_id`、`q` 和来源组合筛选，默认每次 30 篇，最多 100 篇。当前版反查使用 `kind` 加 `ref_id`，知识地图使用 `kind=knowledge` 加 `module` 和 `topic`。详细课段记录只在书签 ID、资料来源编号和关联概念一致且记录唯一时加入摘录。多个日期使用相同编号时只展示书签本身。

只有题库分类的考点也能引用。首次自检、开始学习练习或采纳复盘计划形成正式概念时，原引用随之关联到该概念。若旧考点已经失效，重新使用同名考点不会接管原笔记。

迁移 026 在 SQLite 中保存正文版本和有序引用，随数据库一起备份。导出单篇总结时由页面使用当前笔记和已选引用生成 Markdown。原课段笔记导出入口继续保留。

### 图文混排与笔记原图

正文可传有序的 `blocks`。块含篇内唯一的 UUID `id`、`kind`、原稿 `text`、`asset_id` 和 `ref`。七种类型为 `plain`、`markdown`、`formula`、`table`、`flow`、`image`、`reference`。图片块填写原图编号，引用块填写与顶层 `refs` 一致的四字段来源，其余对应值传 `null`。演草纸直接使用引用，读图前核对对应 `refs` 的 `missing`，失效时只展示快照。服务端保存文本原稿，不执行脚本、不跟随外链、不读取用户指定的文件路径，也不调用模型。

有块时，服务端用两个换行连接所有非空 `text`，保留空格，覆盖传入的 `summary`。当前版检索覆盖公式原稿和图片说明，区分 `2²` 与 `22`。版本比较使用完整块，调换两张无说明图片也会产生新版本。旧纯文本原样读取并返回 `blocks: []`。已有混排稿漏传 `blocks` 会返回 409，恢复纯文本需要当前版本号、显式空数组和原文。恢复混排稿时传历史版本的完整块和引用标识。

1. 向 `POST /api/materials/{material_id}/notes/{note_id}/images` 提交 UUID `id` 和裸 Base64 `data_base64`。仅本机可用，静态 JPEG、PNG、WebP 每张最多 15 MiB、5000 万像素、单边 12000 像素。可先上传再首存，上传会限定这篇笔记所属资料，清单里仍无空笔记。
2. 同篇同图返回已存图片的 `id` 和 `existing: true`，正文始终用响应中的编号。复用上传编号更换内容或归属会返回 409。读取原图用返回的 `url`，即 `GET /api/materials/{material_id}/notes/{note_id}/images/{asset_id}`，同时校验三个编号，仅本机可读且禁止缓存。
3. 迁移 027 将原图和重试编号保存在 SQLite，保留 026 原有版本及引用。尚未首存和已移出正文的原图都会随数据库备份保留，恢复历史无需重新上传。可在仓库根目录执行 `backend/.venv/bin/python -m unittest -q backend.tests.test_note_blocks backend.tests.test_course_notes`，用临时库验证升级、并发保存与恢复。

### PDF 局部截图与手绘画板

迁移 029 将未标注底图、当前预览和可回编的画稿分开保存在 SQLite，随数据库备份。画稿接口仅允许本机访问，所有响应禁止缓存。前端完成 PDF 框选和像素渲染，后端核对讲义、物理页、归一化选框及图片格式，不上传原件，不对截图内容做识别或判分。

1. `PUT /api/artworks/{id}` 使用新 UUID 和 `base_revision: 0`。传 `owner`、`scene`、`preview_base64`。框选时同时传 `source` 和 `original_base64`，左上角为原点，选框宽高必须为正并位于页内。两张图分别限 15 MiB，使用静态 PNG、JPEG 或 WebP 的裸 Base64，整请求限 44 MiB。
2. `owner.kind` 为 `note` 时传笔记编号和 `material_id`，支持首存前插图。正文使用 `kind: "drawing"` 块，`asset_id` 为返回的画稿编号，`text` 为题注。修改时使用新 UUID，复制原图和来源，移除块保留历史。普通图片块仍为 `image`。
3. `example` 和 `capture` 使用已收录例题或速记编号，截图须与原记录中的讲义、页码一致。`review` 使用已交卷的作答编号和该复盘项的 `question_id`。按 `GET /api/artworks?kind=…&id=…` 查附图，复盘需追加 `question_id`。修改时传当前版本号，可省略已固定的底图和来源。相同内容重试不增版，过期覆盖返回 409。确认移除独立附图后调用 `DELETE /api/artworks/{id}?base_revision=…`。
4. `GET /api/artworks/{id}` 取摘要和原稿，`/original` 和 `/preview` 分别读取底图和预览。仅使用服务端生成的 `source_url` 回原页。宿主回收会暂隐附图，恢复后可查回，永久删除时清理专属附件。独立速记保留自己的图片，原讲义失效时回链为 `null`。

画稿格式版本为整数 1，单边最多 8192，面积最多 1600 万像素。坐标依次为画布中的 x、y，形状保存两个端点，文字保存一个起点。最多 2000 笔、10 万个点，单处文字最多 2000 字，画稿紧凑 JSON 最多 2 MiB。运行 `backend/.venv/bin/python -m unittest -q backend.tests.test_artworks` 可用合成文件验证四种宿主、历史恢复和并发保护。

## 每日演草纸

在学习中心按日期收录。每张照片调用一次 `POST /api/scratch`，传入客户端生成的 UUID、学习日 `day` 和裸 Base64 字段 `data_base64`，可选 `topic`、`module`、`tags`。支持静态 JPEG、PNG、WebP，单张最多 15 MiB，含编码的 JSON 请求最多 21 MiB，单边不超过 12000 像素、总计不超过 5000 万像素。原图与最长边 480 像素的 JPEG 缩略图分别保存在 SQLite 中，随数据库备份一起还原。图片接口只接受本机访问，禁止缓存。

同日相同文件返回已有记录，重传不会覆盖人工修改。跨日可以分别归档，底层共用同一原件。失败重试沿用上传 ID。即便第二个上传 ID 命中了同日重复，随后更正学习日，重放这两个 ID 也只返回更正后的那一张。改日遇到目标日已有同图时返回 409。

- `GET /api/scratch` 按日期倒序，同日按首次录入顺序返回。可用 `start`、`end`（含边界）、`topic`、`module`、`q`、`reviewed` 筛选。默认每次 30 张，最多 100 张，`offset` 从 0 起。总数和已复盘数按全部匹配记录计算，主题和科目选项取自整个演草纸库。关键词忽略空白、大小写和全角差别，区分上下标，例如 `2²` 与 `22`。
- `GET /api/scratch/{id}` 读取详情。用 `PATCH /api/scratch/{id}` 提交 `base_revision` 和实际改动的字段。用 `question_id`、`concept_id` 关联已有题目或概念，清除关联传 null。过期修改返回 409，保留本人草稿后重新核对。
- `POST /api/scratch/{id}/extract` 发送 `{"base_revision":1}`，按需调用本机 Vision 或可用的 Tesseract。数学公式、手写和图形可能漏识。失败可重试，保留原件、上次成功的 `ocr_text`、`corrected_text`、`note` 和 `next_step`。仅本人显式修改 `reviewed` 才改变复盘状态。整个流程不调用云端，不启动或结束计时，不影响评分或独立首答。
- `GET /api/scratch/export` 按相同筛选下载完整 JSON，版本为 1，不分页。只含记录和本机相对链接，不含图片字节。迁移 025 保存原件、日期记录和上传编号。

在可信局域网中，用 `POST /api/scratch/transfer` 发送批次日期、主题、科目与标签。手机扫码可拍照或相册多选，逐张发送，失败项可单独重试。临时地址只提供静态上传页和接收照片，不能读图或浏览库。5 分钟到期，提前关闭用 `DELETE /api/scratch/transfer/{id}`。替换演草纸会话不会关闭纸卷传图，旧会话不能关闭新会话。没有局域网地址时返回 503，仍能从电脑上传。

## 从讲义提取例题与核对出处

在已入库 PDF 的阅读器中指定物理页，调用 `POST /api/materials/{id}/questions/extract`，发送 `{"page":2,"mode":"local","consent":false,"request_id":"客户端生成的 UUID"}`。请求只处理一页。重放原请求沿用原 UUID，另选一页或主动重新提取时生成新的 UUID。不会移动阅读位置或改变最近打开顺序。

先读导入时保存的文本层。图片页优先使用离线 MinerU，无法读取时尝试 macOS Vision 或已安装的 Tesseract。可随时对照原页手动录入。标题、表名和讲义练习序号不应替代卷别及印刷原题号。保留明示的短年份，图表、分式、缺项或证据不足时需要人工核对。没有可辨认题目的页面可以返回空列表。

核对题干、选项和题源后，通过 `POST /api/materials/{id}/questions` 确认。允许暂不关联题库。用 `GET /api/materials/{id}/questions` 查清单，向该路径追加例题 ID 后用 PATCH 携带最新 `base_revision`、完整候选和 `question_id` 修订。传 null 解除关联。版本过期、同页相同内容换绑或同页重复关联同一题时，返回 409，请先核对已有记录。不同页或不同讲义分别保留来源。题库的 `sources` 通过稳定题目标识查回现行标题和原页。例题与题库评分数据分开保存，不生成答案、成绩或学习次数。

### 本机解析环境

主服务在原依赖中增加 pypdfium2，用独立进程将选定页渲染为无 PDF 元数据的 PNG。以下是新机安装步骤。已准备环境时只需执行最后两行的本地核对。模型安装单独执行，主服务不会启动下载。

```sh
uv venv --python 3.12.16 .local-data/mineru-runtime
uv pip install --python .local-data/mineru-runtime/bin/python -r backend/requirements-mineru.txt
backend/.venv/bin/python backend/scripts/mineru_setup.py --download
uv pip check --python .local-data/mineru-runtime/bin/python --offline
backend/.venv/bin/python backend/scripts/mineru_setup.py
```

依赖锁定于 macOS arm64。安装脚本只按 `backend/mineru_files.json` 获取 [OpenDataLab 的公开模型文件](https://modelscope.cn/models/opendatalab/PDF-Extract-Kit-1.0)，逐份校验后写入。配置默认在 `.local-data/mineru-models/mineru.json`，`models-dir.pipeline` 指向该文件所在目录的绝对路径，模型目录位于其下的 `models/`。可设置 `EXAM_MINERU_PYTHON`、`EXAM_MINERU_CONFIG` 指向其他隔离解释器和配置文件。

服务以隔离子进程调用 [MinerU](https://github.com/opendatalab/MinerU) 3.4.5 的中文 CPU pipeline，使用 PP-DocLayoutV2、PP-OCRv6 small 和表格识别，关闭专用公式模型。每次只给解析管线一页，超时 240 秒。进程首次加载可能较慢。模型文件缺失、运行失败或超时可保留本机回退与手工核对流程。

### 可选的百炼单页提取

默认使用本机。仅在本人开通并授权后，才在后端运行环境设置 `DASHSCOPE_API_KEY`，可用 `EXAM_AI_BUDGET_CNY` 设置本库累计预算，单位为元。不要把密钥写进项目、浏览器、命令历史或日志。通过 `GET /api/ai/status` 查看配置、可用性和用量，状态不会发出试用请求。浏览器须通过本机同源页面发送 JSON，明确选择 cloud 并传 `consent: true`。请求只发送选定页 PNG 和本页本机识别的文字。固定百炼北京地址，不接收客户端模型、网址或提示词，不跟随重定向，不自动重试或转发。

按[百炼模型说明](https://help.aliyun.com/zh/model-studio/qwen3-7-plus)的小请求档估算，输入、输出每百万 Token 分别为 2 元和 8 元。单页按 65536 输入、4096 输出 Token 预留 0.16384 元。配置了预算但剩余额度不足以预留时不发请求。按服务商回报的用量结算估算费用，超时或用量异常时保留预留额度并提示。预留额度和估价不能代替服务商账单。

迁移 024 将调用编号和用量写入独立台账，不记密钥、图片、原文或服务商响应。最多缓存最近 32 次候选于进程内。重启或缓存淘汰后重放已使用的编号只返回本机结果，不重新计费。服务商失败、返回缺字段、同页题段错配或题干被裁剪时保留本机结果。云端适配使用模拟响应验收，未验证真实付费效果。

## 讲义例题匹配与专项练习

迁移 030 保留原有例题、关联和作答，旧例题的本人标记默认未确认。以下接口只在本机工作，沿用题库的版本、素材和交卷流程。例题地址为 `/api/materials/{material_id}/questions/{item_id}`。

1. 例题地址追加 `/matches` 发 GET，返回当前版客观单选候选，至多五个。对照题干、选项、年份和材料后，使用原 PATCH 确认或解除关联。候选不含答案、解析，不产生接触记录。只有卷名中可核对的明确年份才展示。
2. 确需补录时向例题地址追加 `/publish` 发 POST。提交当前版本、本人答案、解析、分类和明确确认，按题意补材料文字与 `figure_id`。需图时只复制同例题或同讲义同物理页的未批注底图，请本人核对内容完整且图片不含答案。题库将其标成「个人讲义补录」，原课件和原图移除后仍可练习。重复提交复用已确认结果，旧版本和同依据重复题不生成副本。
3. `GET /api/course-practice/examples` 返回可见例题和课程、老师、章节、分类。用 `PUT /api/course-practice/exposures/{example_id}` 更正标记。`exposure_label` 记录本人当前选择，`exposure` 同时考虑听讲、补录、已见和作答证据。更正标记、解绑、换版、回收和清除来源不会让已有接触证据的题变为陌生题。
4. `PUT /api/course-practice/sets/{request_id}` 传有序的例题编号、版本和题目版本编号。按题库稳定标识去重，保留首次位置和各次来源快照。相同 UUID 和内容重试返回原任务，不同内容返回 409。交卷前只读取作答所需的原题与素材。
5. `GET /api/course-practice/stats` 汇总已交客观题次，可按 `task_id` 看单次。交卷时固定当时的听讲和接触状态。已听、独立新题和其他互斥，未确认听讲状态的讲义练习、已知答案、重做、猜答和借助提示均不计作独立新题。原有作答不会因后续补录或听讲而改判。

匹配复用标准库和已有文字规范化，先用相邻字符与选项筛选，再用 `difflib` 对至多 48 条候选的前 600 字比较。完整文字与选项相等才考虑同题。分数只供排序，短题、OCR 错字、近似题和依赖图片或材料的题仍需人工核对。发布查重会比较完整材料及题干、选项、材料的图片内容摘要，忽略 PDF 零宽排版符，保留数学上下标。早期收录尚未提供材料或配图时，同页同题干和同选项沿用原去重规则。

运行 `backend/.venv/bin/python -B -m unittest -q backend.tests.test_course_practice` 可在隔离库复验匹配、补录、并发选择、旧版成绩和组卷统计。

## 幕布大纲、概念关系与明日策略

从幕布手动导出 UTF-8 的 FreeMind（`.mm`）文件，也可使用 OPML 或 Markdown。FreeMind 按 XML 中的原序读取 `TEXT`、节点 `ID`、层级和 `richcontent` 标题或备注。服务只读取上传的内容。XML 由 defusedxml 解析，禁用 DTD、实体声明和外部引用。Markdown 标题和缩进列表由 markdown-it-py 解析。链接只保留显示文字，不读取目标。上限为 5 MiB、5000 个节点、64 层，根节点深度为 0，同级位置从 1 开始。

1. 向 `POST /api/learning/outlines/preview?filename=导出.mm` 发送原始字节。预览会保存待确认数据，取消时无需发起提交，不增加正式版本。遇到同名或归属待定的文档，用 `document_id` 指定已有 ID，或传 `new` 另建文档，再核对变化。
2. 调用 `POST /api/learning/outlines/previews/{id}/commit` 确认。重复确认返回原结果，重复内容不会增加版本。历史内容不能回滚现行版本，目标已更新时返回 409。用 `GET /api/learning/outlines` 读取清单，追加 `/{id}?version=1` 回看指定版次。
3. 向 `PUT /api/learning/outlines/{id}/nodes/{node_id}/concept` 提交当前版本、编辑前的 `expected_concept_id` 和新的 `concept_id` 或 `module`、`concept`。原来没有关联时，期望值显式传 null。省略目标字段解除关联。版本或原关联发生变化会返回 409。节点编号唯一时优先按导出 ID 跟踪。没有可靠依据的同名节点需要重新核对，旧关联仍可通过历史版次查到。

`GET /api/learning/network` 返回概念、关系、当前和历史来源。关系依据包括大纲内最近的已关联上级、同条速记确认的多项内容以及共同关联的题目。手动关系使用 `POST /api/learning/network/links` 新建，用 `DELETE /api/learning/network/links/{id}` 解除。导入大纲和关联概念均不会添加学习日志、本人复述、成绩或首答证据。

`GET /api/learning/strategy?minutes=15` 按明天还可以追加的时间选择最多三项。优先核对未解疑问、未完成练习和未确认作答方式，再考虑到期复习、答错、猜答与提示。分母只含独立作答且有明确对错的陌生客观题。只有普通练习证据时，`concept_id` 可以为 null。推迟到明日之后、已完成和没有证据的空白考点不会占用建议。零预算返回空列表。已有待办排在新增建议之后，按计划实际时长显示，`used` 只合计新增建议分钟数。

采纳时向 `POST /api/knowledge/schedule` 发送建议的 `module`、`topic`（建议中的 `concept`）、`day`、`action`、`minutes` 和可用的 `concept_id`。同日已安排该概念时复用已有 ID。建议失效、旧计划编辑器晚于策略写入同一安排时返回 409，请刷新核对。只看策略不会生成任务或结算考试。

## 每周回顾与收起练习

`GET /api/reports/week` 默认返回本地周一至今天及上周同期。传入 `day=YYYY-MM-DD` 可查看过去完整周与前一周。未来周或缺少可对照前一周的日期返回 422。每段的 `end` 是周日，`through` 是实际统计截止日，`planned_minutes` 仍为整周预算。

每日时长取已入账的时间记录。任务按当前安排日统计，排除取消项。学习记录与本人复述按现行归档计算，自检次数按实际提交日计算。客观题总量包含未答，独立首答只统计确认独立且实际作答的新题。主观已写数量单列。更正时间或作答方式后，再次读取即可看到变化。

向 `PUT /api/tasks/{task_id}/visibility` 发送 `{"hidden":true}` 可收起未交的自选练习或纸卷。用 `GET /api/tasks/open?include_hidden=true` 查回，发送 `{"hidden":false}` 恢复。收起后首页跳过该练习，读取任务或学习记录保持收起状态。在学习中心或知识地图明确续练会恢复同一个任务。已交卷和限时模考拒绝改动可见性。

## 本机查找

向 `POST /api/search` 发送 `{"query":"比较基准","scope":"all"}`。去除首尾空白后允许 1 至 80 个字符。按字面片段匹配，忽略大小写及空白，百分号和下划线可直接查找。综合查找每组返回最多 5 项，指定单类时最多 30 项。只返回有匹配的组，`total` 是该组去重后的总数。

概念和复述进入学习中心，命中本人自检答案时进入对应的自检历史。同一概念只出现一次。课程使用现行文稿和书签的实际位置，题库只查询当前版本的题干、题号和 qid。已交记录可查个人括注、思路、纸面批注、错因和反思。计划链接按日期和任务 ID 定位。服务不保存检索历史，查询与摘录均在本机处理。

## 统一删除与回收站

本机接口支持资料、整篇课程笔记、已收录例题、演草纸、速记和学习记录，分别使用 `material`、`note`、`example`、`scratch`、`capture`、`record`。普通目标传 `kind`、`id`，学习记录的 `id` 是条目编号，还要同时传 `day`、`source_id`。一次选 1 至 100 个不同目标。

1. 向 `POST /api/trash/preview` 传 `action`（`trash`、`restore` 或 `purge`）和 `items`。只读预览返回各项标题、影响数量、阻止原因以及整批的 `allowed` 和 `token`。
2. 本人核对后，向 `POST /api/trash/apply` 原样发送动作和目标，再带上令牌。永久删除另需 `confirm_permanent: true`。成功返回 `count`。对象、版本、关联或回收状态改变时，整批返回 409，请保留选择并重新预览。已不存在的对象返回 404，输入或确认无效返回 422。离开本机访问返回 403。
3. `GET /api/trash` 只列主动回收的对象，没有自动过期清理。回收资料会暂隐该资料下的笔记、例题、书签和原件，恢复时保留各子项此前的单独回收状态。永久清除资料前需单独处理笔记与例题，已经回收的子项可与资料一起明确选择。当前笔记仍引用的内容须先解除引用或一起清除该笔记。旧版本中的来源失效后只保留快照。

速记、已确认的学习记录、个人进度、题库、计时、计划和作答历史独立保留。速记和学习记录通过 `source_missing` 提醒来源不可跳转，速记的 `concept_ids` 只返回仍可打开的概念。彻底删除学习记录时清除整条修订历史及相关导入预览，保留已见题目的卷名、题号和最早接触日，防止重算时误标为独立新题。再次明确导入相同键会生成新代次，旧确认无法操作新条目。重复传图的旧编号也不能重建已清除的附件。

迁移 028 沿用 SQLite，回收期间原件和历史仍随数据库及其相邻的 `.materials` 原件目录一起备份。永久清除不动已有备份，保留调用用量和重复请求保护。外置文件在提交前暂存，失败回滚，提交后清理。启动时只处理符合原始摘要、常规文件类型且没有多重链接的暂存原件。内容不符时保留现场供人工核对，避免误删或恢复错误原件。演草纸共用图片保留到最后一条引用永久删除。用 `backend/.venv/bin/python -m unittest -q backend.tests.test_trash` 在隔离库复验。

## 契约与验证

```sh
backend/.venv/bin/python -m backend.export_openapi
backend/.venv/bin/python -m pip install -r backend/requirements-test.txt
backend/.venv/bin/python -m unittest discover -s backend/tests -v
```

前端使用 `backend/openapi.json` 生成类型。测试逐例创建临时数据库，覆盖导出契约一致性、空任务、图片归属、漏答与错答计分、重试、冲突、请求校验、并发和成绩恢复。

2026-11-24 的真实 HTTP 验证使用隔离库。Uvicorn 进程 41330 交卷后退出，进程 41412 从同一库查回作答 `340dfe02-394b-4372-99d2-7e60e9e986cd`，答案为 `{"q1":"a"}`，成绩为 1/2。重放请求返回 200 和同一个 ID。提交不同有效答案返回 409，三类非法请求分别返回 422。题图返回 `image/png`，1523 字节与原文件相同，使用另一道题的 ID 取图返回 404。
