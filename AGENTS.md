# AGENTS.md

本文件是项目入口。所有 agent 先读这里，再按需读 `rules/`、`docs/contracts/` 和目标代码。

> 远程仓库只保留代码、构建配置和本文件；`docs/`、`rules/`、`opencode.jsonc`、`.opencode/` 是本地维护，默认不提交。`schemas/` 是构建/测试依赖，随代码提交。

## 项目是什么

面向独立游戏开发者的 AI 辅助 BGM 创作桌面软件。用户用自然语言描述音乐需求，AI 输出符合 **Music Project Schema** 的结构化音乐工程；软件负责校验、载入、播放和编辑。目标不是生成不可修改的 MP3，而是可持续编辑、可复用、可导出的工程。

核心原则：

- 音乐工程数据是唯一可信源，音频与乐谱视图都由它生成。
- AI 负责创作与修改建议，程序负责校验、执行、播放和保存。
- AI 不直接操作音频引擎，也不直接修改工程文件；所有变更经过工程层校验和版本管理。
- 局部修改必须明确目标范围，默认保留未指定的轨道和内容。
- 音源必须记录来源、许可证和商业使用限制。

完整背景见本地 `docs/product-plan.md`（默认不提交，按需读取）。

## 当前阶段

进度、任务板和已知问题以本地 `docs/roadmap.md` 为准；本文件不记录进度。

## 文档地图

| 文档 | 用途 | 维护者 |
| --- | --- | --- |
| `AGENTS.md` | 项目入口与稳定上下文 | 用户（agent 只读） |
| `rules/agent-rules.md` | 固定行为规则，防幻觉与越权 | 用户（agent 只读） |
| `rules/project-conventions.md` | 可演进的项目约定 | PM |
| `docs/roadmap.md` | 阶段计划与当前任务板 | PM |
| `docs/decisions.md` | 重大决策记录（轻量 ADR） | PM |
| `docs/contracts/` | 模块/角色之间的接口契约 | architect 起草，PM 批准 |
| `.opencode/agents/` | agent 编制与权限 | 用户（agent 只读） |

## 角色

| Agent | 模式 | 职责 | 不做什么 |
| --- | --- | --- | --- |
| `pm` | primary | 用户唯一入口；需求、设计、拆任务、文档、Git、契约批准 | 不写产品代码，不绕过 reviewer |
| `architect` | subagent | 起草 Schema、模块边界、接口契约 | 不写产品代码，不改契约以外文件 |
| `programmer` | subagent | 按任务单实现、测试、验证 | 不改 rules/契约，不提交 Git |
| `reviewer` | subagent | 只读审查正确性、契约一致性、测试 | 不编辑文件，不提交 Git |

子代理不直接和用户对话；有问题写进报告，由 PM 决定。

## 工作流

```text
你 ↔ PM（需求/设计）
      ├─ 涉及接口/Schema → architect 起草 → PM 批准
      ├─ PM 写任务单 → programmer 实现
      ├─ reviewer 审查
      └─ PM commit → 更新 roadmap / 约定 / 决策
```

- 任务单、实现报告、审查报告的格式见 `docs/contracts/agent-handoff.md`。
- 小改动可跳过任务单和 architect，但 reviewer 审查与验证不可省。
- 契约先行：接口或数据形状变化，先改契约，再改实现。
- 直接在 `main` 上开发；reviewer 通过后 PM 提交；push 前必须得到用户同意。

## 硬性要求

1. 先读后写；不确定就查或停下来问，不猜。
2. 禁止编造文件、API、命令、依赖版本、许可证和测试结果。
3. 能运行验证就必须运行；没验证的事写“未验证”，不说“已完成”。
4. 最小改动，不做任务范围外的重构、格式化或删除。
5. 子代理不得扩大任务范围；发现额外问题只报告。
6. 不读取或提交密钥、token、`.env`；不执行破坏性 git 命令。
7. 详细规则见 `rules/agent-rules.md`，项目约定见 `rules/project-conventions.md`。
8. 任务收尾前重读 `rules/project-conventions.md` 的「PM 收尾与下一步」，按其中格式给出本次结论、一个明确的下一步、是否开新会话（要则附提示词）。
9. `AGENTS.md`、`rules/agent-rules.md`、`opencode.jsonc`、`.opencode/agents/` 对 agent 只读；需要改动时写进报告交给用户，不尝试绕过。

## 常用命令

```sh
npm run test:web        # Vitest 前端测试
npm run build           # tsc --noEmit + vite build
npm run test:core       # cargo test -p music-core
npm run check:core      # cargo check -p music-core
npm run tauri dev       # 桌面应用（需要 GUI/系统库）
```

Tauri 壳依赖系统 WebKit 库；本机缺 `gio-2.0` 时 `cargo check -p bgm-tools` 无法编译，桌面行为由 CI/用户在 Windows 验证。
