# 个人考公软件

面向个人使用的考公备考系统，围绕计划、作答、AI 复盘和复测开发。

## 本地体验

在两个终端按[后端说明](backend/README.md)和[前端说明](frontend/README.md)依次启动服务。打开[今日任务](http://127.0.0.1:5173/)即可练习两道原创题。也可以在[题库](http://127.0.0.1:5173/bank)导入仓库自带的[原创图文题包](frontend/tests/data/original-exercise.zip)，确认入库、选题并开始练习。

拖选题干或选项里的文字可以写下判断理由。交卷后对照自己的括注、参考答案和题源解析，按答错或未答筛选。从[复盘](http://127.0.0.1:5173/review)重新打开历次交卷记录。

打开[备考时间](http://127.0.0.1:5173/time)设置本周目标。选好学习活动后开始计时，切到题库、今日任务或复盘页时可以继续计时。返回备考时间结束计时后，时长计入开始日所在周。纸卷或听课时间也可以直接补记并更正。

## 项目技能架构

前端与后端在各自对话中开发，共用需求和接口约定。Agent 在后端内运行。三类开发交付都使用代码导读技能，沿一次实际操作带用户找到关键代码并验证效果。

```mermaid
flowchart TB
    Entry["项目入口 · AGENTS.md"]
    Ledger["共享需求台账 · REQUIREMENTS.md"]
    subgraph Design["设计与集成"]
        Requirements["exam-requirements · 收录、修订与查询"]
        Product["exam-product-design · 产品范围与验收"]
        System["exam-system-dev · 跨模块集成与联调"]
    end
    subgraph Dev["开发分工"]
        Front["exam-frontend-dev · 页面与交互"]
        Back["exam-backend-dev · 接口与数据"]
        Agent["exam-agent-dev · 模型调用与复盘"]
        Back -->|按需使用| Agent
    end
    subgraph Domain["共享业务规则"]
        Plan["exam-plan-dev · 计划与今日任务"]
        Attempt["exam-attempt-dev · 题库、配图与交卷"]
        Review["exam-feedback-dev · 复盘与复测"]
        Plan --> Attempt --> Review
    end
    Walk["exam-code-walkthrough<br/>实际操作 → 关键代码 → 自己验证"]

    Entry --> Requirements
    Requirements <--> Ledger
    Entry --> Product
    Entry --> System
    Product --> Ledger
    System --> Ledger
    Ledger --> Front
    Ledger --> Back
    Front --> Domain
    Back --> Domain
    Front ==>|前端交付| Walk
    Back ==>|后端交付| Walk
    Agent ==>|Agent 交付| Walk

    classDef teaching fill:#ede9fe,stroke:#6d28d9,stroke-width:3px,color:#25134d
    class Walk teaching
```

- [项目规则和技能入口](AGENTS.md)
- [需求台账和首版联调约定](REQUIREMENTS.md)
- [开发代码导读技能](skills/exam-code-walkthrough/SKILL.md)
