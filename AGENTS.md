# 开发规则（本仓库维护者）

本文件只给在本仓库写代码/改规格的人看。模型调用 skill 时的执行流程写在 [`SKILL.md`](SKILL.md)，**不要**把开发规则、存储规格、测试棘轮写回 `SKILL.md`。

---

## 1. 协议先行（功能性修改的硬规矩）

各 agent 自身的存储规格统一登记在 [`references/agent-storage.md`](references/agent-storage.md)（V1–V9 九个维度，每条带验证状态标记【真机】/【源码】/【确认】/【待证】，标记不带日期）；本程序自己的实现规格在 [`references/program-spec.md`](references/program-spec.md)；运行环境判别规格在 [`references/environment.md`](references/environment.md)（R1–R6 硬规则、六维坐标与判据登记表）。

任何功能性修改（reader / writer / roots / hosts / title-slots / identity / placement / accounts 等存储相关代码）：

1. **改前必读**：先读 `agent-storage.md` 里对应变体的 V1–V9——宿主规格是唯一事实源，与代码现场冲突时先修规格再改码；本程序机制同时对照 `program-spec.md`；涉及宿主判别时对照 `environment.md`。
2. **改后必写**：同步更新涉及的规格项内容与验证状态；新规格项必须带状态标记；本程序机制变更同步 `program-spec.md`。
3. **待证不准入**：没有真机/源码证据的只能标【待证】并登记进 `agent-storage.md` 文末的「待证项清单」；修改代码涉及待证项之前，必须先取证，或经主人明确确认。
4. `test/m74`（规格与协议）、`test/m76`（环境判别）、`test/m43`（文档一致性）是棘轮：两份规格缺一、变体缺维度、规格项缺标记、待证未登记、脚本清单挂空头支票、规则文本被删、规格文档未被登记，都会红。

---

## 2. 写侧形态策略（多形态产品）

同一个产品常有多形态（Cline 的 IDE 插件与 CLI、Codex 的 CLI 与桌面、Qoder 的桌面与 CLI）。用户没明示时按下面顺序定，**不要自己挑一份写**：

| 顺序 | 依据 |
| --- | --- |
| 1 | 用户明示（「导到 IDE 插件那份」「导到终端那份」） |
| 2 | **当前调用本 skill 的 agent 的形态**（入口证据：可执行文件、安装目录、扩展目录） |
| 3 | 目标产品在本机只有一个形态，且能判出来 |
| 4 | 多形态并存且当前宿主形态判不出 → 报 `form-ambiguous`，列出候选形态与各自路径，问用户选哪个；**一份都不写** |

- **不写多份**：同一条会话在多个形态各留一份会破坏幂等与去重，除非用户明确要求。
- 形态 ↔ 变体 ↔ 数据根的对应关系见 `references/agent-storage.md` 的「变体形态矩阵」；策略规格见 `references/environment.md` §4.1。
- 当前版本 `detectHost` 只认变体、未把形态纳入判别；遇到多形态产品不要假装知道，按第 4 步处理。

---

## 3. 身份、差异判定与轮次边界

- 身份由内容派生，不靠登记表：`originKey = <最上游变体>:<原生会话ID>`，目标 ID 确定性派生（见 `references/identity.md`）。账号与目录不参与「是不是同一条会话」的判定。
- 判据顺序是硬规则：**先身份**（`originKey` 相等；原生目标的 root 就是它自己），**再内容**（按轮次核心指纹 = 消息文本 + 工具调用求 LCP）。身份不同绝不 append/合并；核心指纹不含 `reasoning` 与长 `tool_result`。
- **轮次边界保真**是「同一会话」的硬不变量：写进某宿主再读回来必须还是同一串轮次，否则 LCP 提前截断 → 续写被误判成 `fork`。一轮的用户文本只发一条消息、同角色相邻消息合并后再哈希、附件占位行 `[attachment] …` 不进核心、部件时间戳写入时钳成单调。改动 writer 或 reader 后必须跑 `node --test test/m37-turn-boundary.test.mjs test/m7-matrix.test.mjs`，细则见 `references/identity.md` §4.4。

---

## 4. 并发写入与宿主协同

目标 agent 正在运行时导入是默认支持的场景，靠三层保障：

| 层 | 做法 |
| --- | --- |
| 跨进程锁 | 每个 `(源,目标)` 写入在 `target:<变体>` 锁内完成（锁文件在系统临时目录，持有者死亡或超时自动可抢占） |
| 写前重校验 | 拿到锁后**重新读目标并重新判定**，宿主或别的进程刚写了内容就自动改成 append / skip / fork |
| 原子写 | JSONL 整文件 temp+rename；追加用单次 `O_APPEND` + 大小校验重试；SQLite 用 `busy_timeout` + 单事务 |

WorkBuddy 的会话列表读 `workbuddy.db` 的 `sessions` 索引表，**不是**目录扫描；写入必须「jsonl 正文 + db 索引行」缺一不可。索引写入失败 → `index-write-failed`（重跑走 skip 自愈索引）；索引库不存在 → 降级为警告。

---

## 5. 产品语义口径（设计约束，非模型执行流程）

- **「切会话」严格限定在当前 agent 内不同账号之间**（`switch-account`），不改会话历史正文一个字节；**跨 agent 不支持切会话**，由 `import` 支持。两条硬口径（2026-12-04 定，2026-12-22 收敛）：
  1. 一定是当前 agent（同一个 app）内部的事；`--into` 只接受一个变体，`codebuddy-ide` 的 `--ide` 不允许跨 IDE 层；跨 app 一律 `cross-app-refused`。
  2. 纯挂载变化：只 move 不 copy，不改正文；目标账号已有同 id 无条件 `target-occupied` 拒绝；没有 `--keep-source` / `--force` / `--cwd`。
- 账号分区判据是「会话/项目的可见性是否按账号分区」，不是「有没有登录态」。逐家取证见 `src/accounts.mjs`、`references/program-spec.md` 与 `test/m52`。
- `switch-provider` 与账号切换正交，只改 `threads.model_provider`，不动 rollout 正文。
- 只处理本地会话；云端会话与各宿主外围按账号缓存（侧栏快照、个人偏好、模型/运行时目录等）均不支持同步或迁移。

---

## 6. 测试与验收

- 常规回归：`npm test`（`node --test "test/*.test.mjs"`）。环境要求 Node.js 22.22+，零外部依赖。
- 真机/隔离根验收脚本：`test/real-host/codebuddy.mjs`、`test/real-host/codebuddy-ide.mjs`。
- 文档职责：`SKILL.md` = 模型执行流程；`AGENTS.md` = 开发规则；`README.md` = 项目说明与能力矩阵；`references/cli.md` = CLI 参数；其余 `references/` = 宿主与程序规格。
