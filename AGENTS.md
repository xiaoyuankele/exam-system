# 个人考公软件

这个项目用于开发一套自己使用的考公备考软件。项目技能指导 Codex 做产品设计、编码和验证。用户在软件里完成规划、练习、复盘和复测。

| 开发任务 | 项目技能 |
| --- | --- |
| 跨对话拆分、协调、跟进和交付 | [exam-project-manager](skills/exam-project-manager/SKILL.md) |
| 独立审查、回归复验和工作流检查 | [exam-quality-review](skills/exam-quality-review/SKILL.md) |
| 前端对话的开发与原理学习 | [exam-frontend-dev](skills/exam-frontend-dev/SKILL.md) |
| 后端对话的开发与原理学习 | [exam-backend-dev](skills/exam-backend-dev/SKILL.md) |
| 软件内 Agent 开发与 Python 原理学习 | [exam-agent-dev](skills/exam-agent-dev/SKILL.md) |
| 交付功能、看懂本次新改的代码 | [exam-code-walkthrough](skills/exam-code-walkthrough/SKILL.md) |
| 收录、修订需求，查询功能清单和进度 | [exam-requirements](skills/exam-requirements/SKILL.md) |
| 整理考公学习对话，生成学习中心导入文件与笔记 | [exam-learning-archive](skills/exam-learning-archive/SKILL.md) |
| 设计使用流程、划分版本、决定优先级 | [exam-product-design](skills/exam-product-design/SKILL.md) |
| 前端视觉设计对话，负责全站风格、局部优化、素材、版本和还原度复核 | [exam-visual-design](skills/exam-visual-design/SKILL.md) |
| 实现阶段目标、周重点、每日任务和进度 | [exam-plan-dev](skills/exam-plan-dev/SKILL.md) |
| 实现题库、练习、计时、交卷和作答记录 | [exam-attempt-dev](skills/exam-attempt-dev/SKILL.md) |
| 实现 AI 复盘、错因、复测和提分统计 | [exam-feedback-dev](skills/exam-feedback-dev/SKILL.md) |
| 搭建软件、实现跨模块流程或验证集成 | [exam-system-dev](skills/exam-system-dev/SKILL.md) |

按当前开发任务读取对应技能。涉及多模块时，以用户实际使用的路径串联并验收。

## 对话分工

- **架构设计（功能）** 是跨端功能的统一入口。使用项目统筹技能，负责范围、契约、调度、联调、验收结论和版本记录。
- **工作流** 负责项目技能、分工规则、入口及架构图的一致性。调整协作规则后运行 `python3 skills/exam-quality-review/scripts/check_workflow.py`。
- **前端视觉设计** 是全站和局部视觉问题的独立入口。由该对话收录反馈、维护[设计档案](design/README.md)、制作与比较样稿、记录采纳范围、跟进落地和复核还原度。局部优化保留未点名区域。重要改版先展示候选，明确采用范围并收到实施要求后，由 **前端开发** 修改正式页面。涉及跨端流程、接口或数据的部分交 **架构设计（功能）** 统筹。
- 其他对话收到视觉反馈时，按同一需求编号记录或引用，保留页面、状态与本人原话，避免用户重复描述。只讨论或收录时不启动开发。
- **前端开发** 和 **后端开发** 分别负责 `frontend/` 与 `backend/`，软件内 Agent 归后端。跨端并行时各端向架构对话回报，架构对话统一写入该条契约、状态与证据。单端任务由接手对话直接更新台账。
- **前端原理** 和 **后端原理** 按需深入讲解，开发交付时沿本次改动给出简短导读。
- 重要变更由独立审查者按质量审查技能只读核验，问题退回负责端，架构对话跟进复验。审查按任务临时安排。

## 开发原则

1. 前端、后端开发由不同的对话负责，分别读取对应技能。前端负责页面、交互和前端状态，后端负责接口、持久化和业务实现。两端交付功能时都用代码导读技能，帮助用户看懂本次改动和验证使用结果。
2. 围绕「阶段目标 → 周重点 → 今日任务 → 作答 → 复盘 → 新题复测」做轻量迭代。每次实现能在软件里体验的一小段流程，按需要引入技术。
3. 跨端任务先在共享需求台账写清接口输入、输出、状态及验证方式。两端对话在各自职责内实现，接口变更同步到同一条需求。涉及两端的功能以实际使用流程验收。
4. 用户提出或修正产品需求、开发原则或使用偏好时，在当轮更新 [需求台账](REQUIREMENTS.md)。保留尚未明确的事项，区分用户确认与方案建议。按角色接手前查看相关条目，交付后更新状态和验证证据。
5. 开发功能前先评估 GitHub 上可复用的实现，按许可证、接入成本和实际使用流程判断。能直接用或少量适配就复用，找不到适用实现再开发缺口。
6. 以自用体验为准，优先沿用现有结构和代码，保持职责清楚、目录紧凑。实际使用中的界面、接口和协同问题回写需求台账，按可复现的场景迭代。
