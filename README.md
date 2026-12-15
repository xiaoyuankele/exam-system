# 个人考公软件

面向个人使用的考公备考系统，围绕计划、作答、AI 复盘和复测开发。

## 本地体验

在两个终端按[后端说明](backend/README.md)和[前端说明](frontend/README.md)依次启动服务。打开[今日任务](http://127.0.0.1:5173/)即可练习两道原创题。也可以在[题库](http://127.0.0.1:5173/bank)导入仓库自带的[原创图文题包](frontend/tests/data/original-exercise.zip)，确认入库、选题并开始练习。

拖选题干或选项里的文字可以写下判断理由。交卷后对照自己的括注、参考答案和题源解析，按答错或未答筛选。从[复盘](http://127.0.0.1:5173/review)重新打开历次交卷记录。

打开[备考时间](http://127.0.0.1:5173/time)设置本周目标。选好学习活动后开始计时，切到题库、今日任务或复盘页时可以继续计时。返回备考时间结束计时后，时长计入开始日所在周。纸卷或听课时间也可以直接补记并更正。

## 把一次学习留到明天

1. 在项目内的考公学习对话里说「整理本次考公学习，生成学习中心归档」。[学习归档技能](skills/exam-learning-archive/SKILL.md)生成可导入的 JSON 和可读的 Markdown。个人文件存放在本机 `.local-data/learning/`，软件运行无需高级模型 API。
2. 打开[学习中心](http://127.0.0.1:5173/learning)，点「导入归档 → 读取本地归档」，选中一份记录。核对日期、来源和修订提醒后确认。也可以选择 JSON 文件、粘贴内容，或在听课时直接速记。
3. 从概念回看疑问和讲解，写下自己的复述，关联题库里的练习。交卷后回到概念确认作答方式，下一次从今日任务接续。学习时长按实际计时和补记统计。

首次试用可以直接选择[原创示例 JSON](skills/exam-learning-archive/assets/example.json)，学习日期是 2026-12-15。「数量变化与总量」关联上方的原创图文题包。用以下命令可在本机单独生成示例文件，预览后由你决定是否入库。

```sh
backend/.venv/bin/python skills/exam-learning-archive/scripts/archive.py skills/exam-learning-archive/assets/example.json
```

## 项目技能架构

跨端功能从「架构设计（功能）」对话发起。说清想在什么场景完成什么操作，架构对话负责拆分、跟进、联调和汇总交付。「工作流」对话维护协作规则和技能。前端与后端分别实现，软件内 Agent 由后端负责。「前端原理」和「后端原理」按需深入讲解。

例如提到“纸卷做完后补记两小时”，先从 R-08 查到已有的补记入口。若反馈“更正后总时长多算了一次”，沿用 R-08 记录复现步骤，交相关端排查。复验时核对原明细、周合计及刷新后的结果。

```mermaid
flowchart TB
    Entry["项目入口 · AGENTS.md"]
    Ledger[("共享需求台账 · REQUIREMENTS.md")]
    subgraph Design["需求与统筹"]
        Requirements["exam-requirements · 收录、修订与查询"]
        Product["exam-product-design · 产品范围与验收"]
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
    Requirements <--> Ledger
    Requirements -->|需要设计| Product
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
- [质量审查与验证命令](skills/exam-quality-review/SKILL.md)
- [开发代码导读技能](skills/exam-code-walkthrough/SKILL.md)

变更技能后从仓库根目录运行 `python3 skills/exam-quality-review/scripts/check_workflow.py`，检查项目入口、架构图、技能内部链接及台账编号。角色分工和验收结论另按实际场景复核。
