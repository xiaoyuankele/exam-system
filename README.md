# 备考手记 · exam-system

给自己使用的国考和选调备考软件。课上记下卡点，课后用自己的话解释，再用一道没见过的题检验。学习进度、原题、思考过程和后续复测都留在本机。核心流程无需付费模型 API。

## 本地体验

电脑首次准备时，使用 Python 3.12 和 Node.js 22.12 或更高版本。在仓库根目录运行以下命令。

```sh
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
```

日常只需启动一次本机服务，再打开[今日任务](http://127.0.0.1:5173/)。即使今天没有安排也能开始学习。按 Ctrl+C 停止服务。

```sh
backend/.venv/bin/python -m backend.study
```

前端变更后重新构建。开发时也可用两个终端按[后端说明](backend/README.md)和[前端说明](frontend/README.md)分别启动服务。开发模式自带的演示题在[今日练习](http://127.0.0.1:5173/today)，日常启动默认不新增演示任务。

## 今天先做什么

| 你现在想做的事 | 从这里开始 |
| --- | --- |
| 给今天留 25 分钟 | 在[备考计划](http://127.0.0.1:5173/plan)先建一项任务，写下完成标准。有长期安排时再关联阶段和周重点。点任务旁的播放按钮开始计时，在[备考时间](http://127.0.0.1:5173/time)核对本周投入、补记线下学习。 |
| 只想留一句话 | 在[学习中心](http://127.0.0.1:5173/learning)点「写速记」，也可在当前页面用「随手记」。先保存原话，课后再到[速记收件箱](http://127.0.0.1:5173/learning?view=captures)整理。 |
| 今天用完了几张演草纸 | 打开[演草纸](http://127.0.0.1:5173/learning?view=scratch)，按学习日期保存照片。看原图、校对算式、补记卡点都可以晚些做。 |
| 正在听课 | 在[课程与讲义](http://127.0.0.1:5173/materials)打开讲义或音视频，点「课段速记」保留当前位置。从速记可返回原处。要同时记录本人复述和课程书签，可用「详细录入」。 |
| 刚听完一节课 | 点「课程笔记 → 新建笔记」，用自己的话写下本节收获，引用原例题、演草纸和考点。下次打开同一份资料就能续写。 |
| 想检验原理 | 打开[知识地图](http://127.0.0.1:5173/knowledge)，搜索「增长率的比较基准」。先写答案，展开参考后自评。用同考点的新题再做一次，区分借助提示、猜答、重做和独立首答。 |
| 要做一次练习 | 在[题库](http://127.0.0.1:5173/bank)按考点选题，或按原卷顺序开始整卷。拖选文字写括注，给选项做排除或待定标记。限时模考以服务器已保存的答案收卷，独立确认后才记入备考时间。 |
| 已经手写在纸上 | 选题后用「纸卷」快速填涂，拍照上传、框选笔迹并关联题号。手动打开短时传图才会启动手机上传入口。请在可信网络使用，结束后关闭。识别候选由本人逐项确认。 |
| 想决定明天补哪一项 | 从[学习统计](http://127.0.0.1:5173/stats)逐层查看模块、分类、考点和题量，回到[复盘](http://127.0.0.1:5173/review)查看原选择、括注和解析。对照当时的判断写下订正，采纳需要的复习安排。 |

知识地图以[参考目录](content/outline.json)为分母，包含 7 个模块、23 个分类和 120 道[原创自检题](content/recall.json)。自检用于安排复习，不计入独立新题的正确率。题库的练习分按题源答案和项目计分规则计算，不代表官方成绩。

### 收录和回看演草纸

**先拍照留存**　进入「学习中心 → 演草纸」。学习日期默认今天，补录时可改为实际用纸的日期。主题、科目和标签可留空，也可给一批照片统一填写。电脑上可多选或拖入 JPEG、PNG、WebP，每张最多 15 MiB，点「确认收录」。同一天重复上传相同文件会保留已有记录。不同日期可以分别收录。

**从手机发送**　手机和电脑连到同一个可信局域网。在电脑上设好日期和主题，点「扫码传图」，手机扫码后选择照片发送。临时上传地址 5 分钟有效，传完可在电脑上点「关闭传图」。手机端只能上传。网络不通时，可将照片传到电脑再收录。

**整理一张纸**　点开原图，选「本机提取」，也可在上传后选「连续提取本批」。识别可能把除号读成减号，漏掉手写数字或分数线。对照原图把修订内容写进「校对文字」，机器识别稿仍会保留。识别不可用时也可以直接手录。按需写下「卡点」和「下一步」，勾选「已复盘」后保存。没有自动新增考试、得分、学习时长或掌握记录。

**接续练习**　例如试算增长率时分母用错了，可标注「基期量」，关联原题和已有学习概念。保存后点「安排明日复习」，到明天的计划中再决定是否采纳。补录旧照片时，这个入口同样按实际的明天计算。

**查找与导出**　可按日期范围、主题、科目、关键词和复盘状态缩小范围。「导出 JSON」保存全部匹配的结构化记录，包含机器识别稿、人工校对稿、关联编号和本机原图地址。照片字节随数据库备份保存。导出文件可能包含私人笔记，请妥善保管。演草纸暂不调用云端模型。

### 整理课程与讲义

**已经导入的 PDF**　打开[课程与讲义](http://127.0.0.1:5173/materials)，在列表或阅读器点「编辑资料」，修改标题、科目，按需展开「更多信息」补上课程、老师、章节和标签。保存后可以用新标题或老师姓名查找。原始文件名、页码、书签和旧笔记保留，无需重传。要一起改科目，点「批量改科目」，勾选资料并核对范围后再保存。

**一次导入多份**　点「导入资料」多选文件，也可以把文件拖入资料库。系统按文件名预填标题，能判断科目时给出建议。可以逐项修改或移除文件。填写「统一科目」后点「应用科目」，默认保留你逐份手动填写的科目。

**核对导入结果**　确认后按顺序处理，完成前请保持页面打开。同名但内容不同的文件分别保存，内容相同的沿用已有资料，保留以前改过的信息。网络中断时点「只重试失败项」。文件损坏时先修复原件，再单独导入。

### 写课程总结笔记

一份 PDF 讲了三节课，可以分别写三篇总结。进入[课程与讲义](http://127.0.0.1:5173/materials)，在资料列表或阅读器中打开「课程笔记」。从阅读器新建时会带入正在看的页码、段落或播放时间。只想继续写已有总结时，直接在列表里搜索并打开原笔记。

1. 点「新建笔记」，先写「总结正文」。按需展开模板，记录核心理论、解题技巧、易错点、未解决问题、个人思考和下一步。等页面提示保存成功再离开，也可以点「保存笔记」。
2. 点「添加引用」，选这份资料的课段速记、书签或已收录例题，也可跨日期选演草纸和知识地图考点。详细录入关联的课段在书签中找。移除引用只改变这篇总结，原记录仍然保留。
3. 例如写「增长率的分母是基期量」时，关联听课时的疑问、对应例题、自己算错的那张演草纸和「增长率的比较基准」考点。下次从考点查看「相关课程笔记」，可以找回推导过程，再用新题检验。写笔记本身不增加答题数或学习时长。
4. 在「版本历史」中先查看旧稿，确认恢复后会生成新版。遇到其他窗口更新时，核对差异再保存。如果刚输入就关了页面，在同一浏览器、同一本机地址打开这份资料的笔记列表，查看「找回关闭前的手稿」。未提交的恢复副本仅在浏览器本地，清除站点数据前请确认已保存。
5. 用「导出 Markdown」保存当前这篇总结和已选出处的链接。阅读器里的「导出笔记」仍用于导出原来的课段记录。来源链接在本机应用运行时打开，Markdown 文件不包含原讲义或演草纸原图。

### 从讲义中收录例题

1. 在[课程与讲义](http://127.0.0.1:5173/materials)打开已有 PDF，翻到要整理的页面，点「提取例题」。默认提取当前页，也可以填写 `2, 4-6`。页码按 PDF 阅读器计数，封面也占一页。
2. 选「本机提取」。本机可以读取 PDF 文字层，图片页需要本地识别引擎。已有资料不用重新导入。选页识别时保持页面打开，漏掉的题可用「手动录题」补充。
3. 对照原页核对题干、选项、卷别和印刷题号。讲义内的练习序号或页码不能代替原卷题号，讲义没有写明的出处可以留空。分数线、几何图、表格数值及老师勾画过的选项尤其容易误读。
4. 点「确认收录」才会写入讲义。暂不确定对应真题时可先只保存讲义例题，稍后再通过「关联题库」搜索已有题目。切换题目时未确认的草稿仅暂存于当前标签页，关闭前请先保存。
5. 在题库找到关联题，点讲义名和页码即可打开对应原页。同一道题可关联多处来源。收录、修改和解除关联均不计作答，也不会为没有核实答案的题目生成分数。

**本机识别**　图片型 PDF 优先使用独立环境中的 MinerU，无法使用时可尝试系统识别引擎。可在提题窗口展开「识别方式与费用」核对可用引擎。新设备的环境准备见[后端说明](backend/README.md)。运行 `backend/.venv/bin/python -B backend/scripts/mineru_setup.py` 可以检查本地权重与配置，不会自动下载。

**可选的千问辅助**　默认可在本机完成上述流程。云端模式使用阿里云百炼北京地域的 [Qwen3.7-Plus](https://help.aliyun.com/zh/model-studio/qwen3-7-plus)。仅在允许将所选页面交给服务商、并接受按量付费时启用。后端读取 `DASHSCOPE_API_KEY`，不要把密钥贴入聊天、源码或前端。若已在运行，请先在原终端按 Ctrl+C 停止，以下是 macOS 默认 zsh 中的一次性启动示例。密钥输入时不回显，退出该进程后需要重新输入。

```zsh
(
  read -rs 'DASHSCOPE_API_KEY?百炼北京地域 API Key（输入后回车） '
  printf '\n'
  [[ -n "$DASHSCOPE_API_KEY" ]] || exit 1
  export DASHSCOPE_API_KEY
  export EXAM_AI_BUDGET_CNY=5
  exec backend/.venv/bin/python -m backend.study
)
```

示例将当前数据库的累计估算预算设为 5 元。服务会在发出前预留单次费用，若调用超时且用量未知，预留仍会占用额度。实际费用以服务商账单为准。刷新阅读器，点「云端提取」，核对模型和页码后再确认发送。所选页的单页图像与本机识别文字会发送至百炼，图片中的手写内容也可能随页发出。取消时不发送。请核实输出后再收录。

### 先记原话，课后再整理

1. 在课程、题目、计划或考点页打开速记，核对自动带入的出处。可先选中页面文字。写一句“为什么这里要除以上一期？”就能保存，无需先想好模块和概念。电脑上按 `⌘ / Ctrl + Shift + S` 打开、`⌘ / Ctrl + Enter` 保存。需要长表单时使用「详细录入」。
2. 也可以选一张截图、粘贴截图、选择音频或主动开始录音。每条最多一份附件，上限 10 MiB，音频最长 5 分钟。草稿仅供当前标签页恢复，关闭前请先保存。保存后可从收件箱回看原件。
3. 在「速记收件箱」按日期、原话或识别文字查找。规则先给建议。同文提示重复时保留原件，按需跳过或恢复。想进一步识图、转写或整理时点「本机分析」。本机模型未就绪时仍可手动整理。
4. 点「整理」或勾选多条后点「批量整理」，核对模块、概念、类型及内容。可拆成多项，确认后再写入学习日志。待整理和跳过的内容不计入学习成果，机器建议与反思也不算本人复述。回到概念可查原话和出处。

原来的「导入归档」继续处理 Codex 整理的 JSON。速记收件箱与待导入的归档文件分别管理。

### 从幕布笔记到下一次练习

1. 按[幕布导出说明](https://mubu.com/help/30)，在电脑端将思维导图导出为 FreeMind（`.mm`）。也可选择 OPML 或 Markdown（`.md`）大纲。建议使用带节点标识的文件，便于更新时识别改名或移动。导入保留文本、层级和顺序，富文本样式与外链图片不在还原范围。
2. 在[学习中心 → 幕布大纲](http://127.0.0.1:5173/learning?view=outlines)选择文件，核对文档归属和内容后再确认。可以先用[FreeMind 示例第一版](content/outlines/growth-1.mm)和[第二版](content/outlines/growth-2.mm)练习预览。第二版把“增长量”改为“增长量与单位”，把“倍数与翻番”移到“材料定位”下，还替换了一条例题。取消预览不会更新已有大纲。
3. 在节点上关联已有概念或新建概念。打开[知识网络](http://127.0.0.1:5173/learning?view=network)，选中概念查看关联依据和来源。导入或关联大纲不会凭空增加本人复述或独立答题次数。
4. 在[个性化建议](http://127.0.0.1:5173/learning?view=strategy)填入明天还能追加的分钟数，核对依据后采纳，再到计划页看任务。每次最多显示三项，已有待办按原时长列在后面，不占新增预算。没有笔记的已练考点也能回到知识地图补学。换题练习并确认作答方式后，重新计算建议。

幕布中的笔记改动后，再导出并选择同一份文档更新。若归属有歧义，先核对目标与变更明细。原有结构可以从历史版本回看。此流程单向读取本地文件，不登录或写回幕布。

### 从一道新题开始

还没有题库时，可以预览并导入[资料分析基础专项](content/analysis-starter.md)。24 题共用 6 份原创材料，覆盖 8 个考点。每个考点有 3 个不同情境，适合分几次练习。题目文件包含答案，想保留陌生题就从软件里的题库入口开始。带图题可使用[原创图文题包](frontend/tests/data/original-exercise.zip)。

想同时练习行测和申论时，可以在「题库」预览[社区阅读服务混合练习](content/mixed-practice.md)。四道客观题各 1 分，多选和不定项须完整选对。作答时按对应字母选择，左右键换题。写正文和批注时，键盘输入留给编辑框。

两道主观题支持分段输入，超过建议字数会提醒。交卷后再对照参考要点写下自己的评价。有正文或已关联答卷区域、题目也设了分值时，可记录自评分。原稿保留，自评分与客观成绩分别展示。没有标准答案的练笔可单独写反思。

将自己整理的题目保存为 UTF-8 Markdown 文件，同一卷的题目使用稳定且唯一的 qid。带图时用相对路径引用图片，和 Markdown 一起打包为 ZIP。题库先预览再确认。修订题目时保留卷名和 qid，历史作答仍使用当时版本。第三方真题和讲义请在本机自行导入，仓库只附原创样例。

### 用 15 分钟试一次

1. 在「今日任务」安排一项 15 分钟的理论学习，完成标准写“能解释从 80 到 100 再降回 80 时，两次比较的分母为什么不同”。点任务旁的播放按钮。
2. 从「题库」预览资料分析原创专项。核对来源、分类和题数，直接确认入库即可。第一次不必打开答案。
3. 在「知识地图」搜索“增长率的比较基准”。先写下自己的判断，再看参考要点。选“重学”“较难”“记得”或“轻松”，系统按自评安排下一次复习。
4. 点“开始新题练习”。先在题干圈出比较起点，给犹豫的选项写一句括注。交卷后回到考点，确认这次是独立作答、使用提示还是猜答。用过提示的练习不会抬高独立新题正确率。
5. 想继续补强时从复盘页记录分歧，采纳下一次练习。结束计时后再完成当天任务。查看本周投入时，同一段时间只记一笔。

如果先在 Codex 里学原理，可以提出这样的请求。

> 今天只整理我们关于“增长率的比较基准”的讨论。保留我的原问题、你讲过的例子、我自己实际说过的话和未解决的疑问。按学习归档技能输出。另参照资料分析原创专项的格式给我三道新题，换三份材料，用新的卷名和稳定题号。把答案和解析写在可导入文件里，先不要在聊天中展示。

将新题放在相同模块和考点下。听过解答的例题请按已见题记录，独立练习另用陌生题。

### 回看这一周

在「学习统计」查看每周回顾。本周从星期一累计到今天，对比的是上周相同的几天。查看已过完的一周时，两边都使用完整周。时长只取结束计时和补记的实际记录，周目标仍是整周预算。客观题同时显示答对数和题量，主观作答、自检和笔记单独列出。

用「查找」或 ⌘K / Ctrl+K 搜索概念、课段、题库、已交练习中的个人记录与计划。从一条问题回到笔记，或从一句字幕回到课程位置。未交草稿和题源答案不参与搜索。普通练习和纸卷可以在题库暂时收起，原记录随时可恢复。计时中的模考保留截止时间和入口。

## 把一次学习留到明天

1. 在项目内的考公学习对话里说「整理本次考公学习，生成学习中心归档」。[学习归档技能](skills/exam-learning-archive/SKILL.md)生成可导入的 JSON 和可读的 Markdown。也可指定多份学习材料，按学习日汇总。个人文件存放在本机 `.local-data/learning/`。
2. 打开[学习中心](http://127.0.0.1:5173/learning)，点「导入归档 → 读取本地归档」，选中一份记录。核对日期、来源和修订提醒后确认。也可以选择 JSON 文件、粘贴内容，或在听课时直接速记。
3. 从概念回看疑问和讲解，写下自己的复述，关联题库里的练习。交卷后回到概念确认作答方式，下一次从今日任务接续。学习时长按实际计时和补记统计。

首次试用可以直接选择[原创示例 JSON](skills/exam-learning-archive/assets/example.json)，学习日期是 2026-12-15。「数量变化与总量」关联上方的原创图文题包。用以下命令可在本机单独生成示例文件，预览后由你决定是否入库。

```sh
backend/.venv/bin/python skills/exam-learning-archive/scripts/archive.py skills/exam-learning-archive/assets/example.json
```

## 按需启用本机模型

两项功能独立可选。即使不安装，也可以导入字幕、对照题源、汇总作答证据、补充自己的判断并安排复测。

- [faster-whisper](https://github.com/SYSTRAN/faster-whisper) 与[多语种 small 模型](https://huggingface.co/Systran/faster-whisper-small)在本机转写音视频。资料分析课会提示常见术语。机器转写仍可能误听，尤其是数字、同音词和多人讲话，保存校正前请对照原声。
- 在 Apple 芯片的 Mac 上，[MLX LM](https://github.com/ml-explore/mlx-lm) 与 [Qwen3 1.7B 量化模型](https://huggingface.co/mlx-community/Qwen3-1.7B-4bit)为每次复盘中最多三道代表题挑选追问。输入来自本题文字、题源解释与本人记录，不包含答卷原图。模型不能改分或替你认定错因。深入讨论可将导出的 Markdown 带回自己的学习对话。

<details>
<summary>在新电脑上准备独立运行环境</summary>

以下在仓库根目录执行。首次下载依赖和模型需要联网，后续推理使用本地文件。两个模型权重合计约 1.45 GB，存放在被 Git 忽略的个人目录中。按需要使用相应几行。主服务的媒体校验和转写器需要不同版本的 PyAV，请分别安装。

```sh
backend/.venv/bin/python -m venv .local-data/ai-runtime

# 中文转写
.local-data/ai-runtime/bin/python -m pip install faster-whisper==1.2.1 av==16.1.0
.local-data/ai-runtime/bin/hf download Systran/faster-whisper-small \
  config.json model.bin tokenizer.json vocabulary.txt \
  --revision 536b0662742c02347bc0e980a01041f333bce120 \
  --local-dir .local-data/models/whisper-small

# 本机追问，Apple 芯片
.local-data/ai-runtime/bin/python -m pip install mlx-lm==0.32.2
.local-data/ai-runtime/bin/hf download mlx-community/Qwen3-1.7B-4bit \
  config.json model.safetensors model.safetensors.index.json tokenizer_config.json \
  tokenizer.json vocab.json merges.txt added_tokens.json special_tokens_map.json \
  --revision 3b1b1768f8f8cf8351c712464f906e86c2b8269e \
  --local-dir .local-data/models/qwen3-1.7b
```

其他安装位置可用 `EXAM_AI_PYTHON`、`EXAM_WHISPER_MODEL` 和 `EXAM_REVIEW_MODEL` 分别指定。请使用可信的本地模型文件。模型、课程、个人笔记和第三方真题无需提交。

</details>

## 个人数据和备份

题库、图片、纸卷、作答、计划和学习记录保存在 `backend/data/exam.sqlite3`，课程原件在旁边的 `exam.sqlite3.materials/`。请定期备份。本地模型可重新下载，原始题包和用户自己另行保存的文件请单独留存。上述个人目录都不进入 Git。

在仓库根目录运行下列命令。第一次生成备份并输出新目录，第二条中的路径替换为上一步的结果。备份默认放在 `.local-data/backups/`。本机副本和原库共用磁盘，需要防范磁盘损坏时请另存到可信介质。

```sh
backend/.venv/bin/python scripts/study_backup.py
backend/.venv/bin/python scripts/study_backup.py --verify .local-data/backups/你的备份目录
```

恢复演练时先复制已校验的备份到新目录。将 `EXAM_DB_PATH` 指向副本里的 `exam.sqlite3`，保留旁边的 `exam.sqlite3.materials/`。如有学习归档，可将 `EXAM_LEARNING_INBOX` 指向副本中的 `learning/inbox/`。启动独立服务核对原题、课程文件和笔记。不要直接在唯一备份上运行升级。

## 验证一次真实学习流程

在仓库根目录执行。浏览器测试使用已安装的 Chrome。已安装 Playwright Chromium 时也可将 `PW_CHANNEL` 设为 `chromium`。综合检查从新的临时库启动单端口服务，验证课程速记、考点自检、计划和新题练习，不向个人库写入测试记录。

```sh
backend/.venv/bin/python -m pip install -r backend/requirements-test.txt
backend/.venv/bin/python -m unittest discover -s backend/tests
backend/.venv/bin/python -m unittest discover -s scripts
npm --prefix frontend run generate:api -- --check
npm --prefix frontend run build
PW_CHANNEL=chrome npm --prefix frontend run test:e2e
backend/.venv/bin/python scripts/verify_workspace.py
```

分端开发时，架构联调也可运行 `backend/.venv/bin/python scripts/verify_workspace.py --dist /path/to/dist` 指向前端交付的临时构建。脚本单独创建临时数据库和本机端口，覆盖速记、概念归档、首答、订正、周报、演草纸、课程总结及五类来源，并从备份副本核对历史版本和关联。

## 项目技能架构

跨端功能从「架构设计（功能）」对话发起。说清想在什么场景完成什么操作，架构对话负责拆分、跟进、联调和汇总交付。「工作流」对话维护协作规则和技能。前端与后端分别实现，软件内 Agent 由后端负责。「前端原理」和「后端原理」按需深入讲解。

例如提到“纸卷做完后补记两小时”，先从 R-08 查到已有的补记入口。若反馈“更正后总时长多算了一次”，沿用 R-08 记录复现步骤，交相关端排查。复验时核对原明细、周合计及刷新后的结果。

**全站和局部的视觉问题都可以直接提给「前端视觉设计」。** 该对话用[视觉设计技能](skills/exam-visual-design/SKILL.md)维护[设计档案](design/README.md)，与功能开发共用需求编号。可以说“全站统一字号，先看首页、答题和复盘”，也可以说“只比较手机题干的两种字重，保留其他样式”。查阅、讨论和收录不会自动改动正式界面。

重要改版先看候选。确定采纳范围并要求实施后，前端开发按[交接说明](design/templates.md#前端视觉交接)改正式页面，前端视觉设计对照实机复核。若同时涉及功能和数据，架构对话统筹跨端部分。

```mermaid
flowchart TB
    Entry["项目入口 · AGENTS.md"]
    Ledger[("共享需求台账 · REQUIREMENTS.md")]
    subgraph Design["需求与统筹"]
        Requirements["exam-requirements · 收录、修订与查询"]
        Product["exam-product-design · 产品范围与验收"]
        Visual["前端视觉设计 · exam-visual-design"]
        Portfolio[("设计档案 · design/")]
        Manager["exam-project-manager · 拆分、协调与跟进"]
    end
    subgraph Dev["开发分工"]
        Front["exam-frontend-dev · 页面与交互"]
        Back["exam-backend-dev · 接口与数据"]
        Agent["exam-agent-dev · 模型调用与复盘"]
        Back -->|按需使用| Agent
    end
    subgraph Domain["共享业务规则"]
        Archive["exam-learning-archive · 学习对话归档"]
        Plan["exam-plan-dev · 计划与今日任务"]
        Attempt["exam-attempt-dev · 题库、配图与交卷"]
        Review["exam-feedback-dev · 复盘与复测"]
        Archive --> Plan --> Attempt --> Review
    end
    subgraph Delivery["检查与交付"]
        Quality["exam-quality-review · 独立审查与复验"]
        System["exam-system-dev · 真实流程联调"]
        Walk["exam-code-walkthrough · 沿操作读代码"]
    end
    Entry --> Requirements
    Entry -->|全站或局部视觉问题| Visual
    Requirements <--> Ledger
    Requirements -->|需要设计| Product
    Requirements -->|视觉偏好| Visual
    Product -->|使用场景| Visual
    Visual <-->|版本和本人评价| Portfolio
    Visual <-->|反馈和采纳范围| Ledger
    Visual -->|已明确实施范围| Front
    Front -->|实机对照| Visual
    Visual -->|涉及跨端功能| Manager
    Product --> Manager
    Entry -->|推进开发| Manager
    Manager <-->|契约与进度| Ledger
    Manager --> Front
    Manager --> Back
    Front -.-> Domain
    Back -.-> Domain
    Dev -->|本端验证与导读| Quality
    Quality -->|问题退回负责端| Manager
    Quality --> System
    System -->|验收证据| Ledger
    System --> Walk
    Walk -.->|实际使用反馈| Requirements

    classDef teaching fill:#ede9fe,stroke:#6d28d9,stroke-width:3px,color:#25134d
    class Walk teaching
```

- [项目规则和技能入口](AGENTS.md)
- [需求台账和首版联调约定](REQUIREMENTS.md)
- [跨对话统筹与交接](skills/exam-project-manager/SKILL.md)
- [前端视觉设计与版本记录](design/README.md)
- [质量审查与验证命令](skills/exam-quality-review/SKILL.md)
- [开发代码导读技能](skills/exam-code-walkthrough/SKILL.md)

变更技能后从仓库根目录运行 `python3 skills/exam-quality-review/scripts/check_workflow.py`，检查项目入口、架构图、技能内部链接及台账编号。角色分工和验收结论另按实际场景复核。
