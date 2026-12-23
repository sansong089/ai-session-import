---
name: ai-session-import
description: 在任意 coding agent 之间导入会话历史，或在当前 agent 内切换会话所属账号。跨 agent 换工具继续聊走导入流程（detect / status / import --apply）；「切会话」严格限定在当前 agent 内不同账号之间（accounts / switch-account），不支持跨 agent。触发词：ai-session-import、同步会话、导入会话、迁移对话历史、会话历史搬运、把 X 的会话导到 Y、切会话、切账号、换账号、会话换归属、切换登录账号、session sync、import sessions、switch account、copy chat history between agents。
---

# ai-session-import — 会话导入与切会话

本 skill 只处理两类任务：**跨 agent 导入**与**当前 agent 内切会话**。调用本 skill 的 agent 默认就是目标。

唯一执行入口（下文简写为 `ai-session-import`）：

```
node "{{CLI}}"
```

---

## 1. 先分流，再动手

| 用户怎么说 | 判定 | 走哪条流程 |
| --- | --- | --- |
| 「切会话」「在当前 agent 里切到另一个账号」「把这条会话换到另一个账号」「这个账号额度用完，换本工具另一个账号接着聊」 | **切会话 = 当前 agent 内、不同账号之间** | 第 3 节：`accounts` → `switch-account` |
| 「把 X 的会话导到 Y」「从 X 切到 Y」「额度用完换工具接着聊」「同步/迁移对话历史」「两边会话互相通一下」 | **跨 agent，不是切会话** | 第 2 节：`detect` → `list/status` → `import --apply` |
| 「导出到文件夹备份 / 拷到另一台电脑再导回来」 | 文件夹中转 | `export --to <目录> --apply` / `import --from-dir <目录> --apply` |
| 同时提到「换工具」和「换账号」，或分不清是同一 app 内的账号还是另一个 agent | **先问用户确认** | 确认后只走其中一条，绝不两条都跑 |

硬规矩：

1. **「切会话」严格限定在当前 agent（同一个 app）内部的不同账号之间**：只改挂载归属，不改会话历史正文一个字节，不复制、不导入、不跨 app。
2. **跨 agent 一律不是切会话**，由 `import` 负责；`switch-account` 绝不允许把会话搬到另一个 agent。用户要求「跨 agent 切会话」时，不要硬套 `switch-account`，按导入流程引导并说明两者区别。
3. `--into` 省略时目标 = 当前 agent；目标 agent 正在运行时可直接导入，无需用户先关闭。

---

## 2. 跨 agent 导入流程

```bash
# 1) 看清环境：当前宿主是谁、哪些 agent 装了、哪些可读可写
ai-session-import detect

# 2) 找会话：按时间、项目或标题定位 id（没有 --title 开关）
ai-session-import list --from codex --since 7d --project demo-app --json

# 3) 只读预览：每个 (源会话 × 目标) 将要做什么
ai-session-import status --from codex --since 7d --into <目标>

# 4) 确认后落盘（--apply 是关键，漏了就是 dry-run）
ai-session-import import --from codex --since 7d --into <目标> --apply

# 5) 需要时单独复核某条会话
ai-session-import verify --into <目标> <sessionId>
```

执行要点：

- `--from` 省略 = 全部变体；`--into` 省略 = 当前 agent。判不出当前宿主时不要猜，让用户点名 `--into`。
- 按名字找会话时，从 `list` 的标题列（`--json` 的 `title`）取 id，再用 `--id <id>` 精确导入；**不要猜 id、不要臆造 `--title`**。同名多条时把「变体:id」列给用户挑。
- 预告动作含义：`create` 新建、`append` 增量续接、`skip` 已存在或无需动、`fork` 与目标内容分叉而另存。以 `status` 预览为准，不要自行改判。
- 给用户汇报时：先说 `actions: create N append N skip N`，再列出实际写入的几条（源 → 目标、行数、校验结果），skip 不逐条列。

---

## 3. 切会话流程（仅当前 agent 内不同账号之间）

用户说「切会话 / 切账号 / 换账号」且没有指另一个 agent 时，按顺序执行：

```bash
# 1) 确认当前宿主
ai-session-import detect

# 2) 只读列出账号模型与可切 uid（36 位 uid 不要猜）
ai-session-import accounts --into <当前变体>

# 3) 按 id 点名切到目标账号；默认 dry-run，确认后加 --apply
ai-session-import switch-account --into <当前变体> --id <会话id> --account <目标uid> --apply
```

硬规矩：

- `--into` **只填当前 agent 这一个变体**，绝不填多个；给多个会 `cross-app-refused`。
- 必须点名 `--id`；不支持的宿主回 `switch-unsupported`，如实告知用户，不要改道跨 agent 导入。
- 只 move 不 copy、不改会话正文一个字节；目标账号已有同 id 时无条件 `target-occupied` 拒绝，不复制、不覆盖、不删任何一方。因此**没有** `--force`、**没有** `--keep-source`、**没有** `--cwd`。
- 只处理本地会话，不迁移云端会话、个人偏好、侧栏快照、模型与运行时缓存等外围按账号数据。
- 若发现用户其实想「换一个工具继续聊」，停下 `switch-account`，改走第 2 节，并说明「这是跨 agent 导入，不是切会话」。

---

## 4. 常用参数速查

| 用户这么说 | 用什么 |
| --- | --- |
| 「把 codex 的会话同步过来」 | `--from codex`（目标自动 = 当前 agent） |
| 「导到 pi 里」 | `--into pi` |
| 「最近 7 天 / 一周 / 今天以来」 | `--since 7d` / `--since 1w` / `--since 12h` |
| 「到 10 月 1 日为止」 | `--until 2026-10-01` |
| 「xx 项目的会话」 | `--project xx`（按 cwd 子串匹配）；与时间范围是与关系 |
| 「每个 agent 各来 5 条」 | `--limit 5`（每来源各 N 条，不是总数） |
| 「就这个会话 / 那条叫 xxx 的会话」 | 先 `list` 找到 id，再 `--id <id>`（可逗号分隔多个） |
| 「A、B 的历史都并到 C」 | `--from a,b --into c` |
| 「A 导到 B 和 C」 | `--from a --into b,c` |
| 「先看看会怎么动」 | `status` 或 `import` 不带 `--apply` |
| 「确认了，执行」 | 加 `--apply` |
| 「重新覆盖一遍」 | 加 `--force`（覆盖前自动备份） |
| 「连空会话也要」 | 加 `--include-empty` |
| 「集中到一个地方看 / 按原项目目录放 / 放到指定目录」 | `--placement bucket` / `project` / `cwd --cwd <目录>` |
| 「宿主没给桶，被跳过了」 | 问用户要一个目录，补 `--cwd <目录>` 后重跑同一条 |
| 「挂到某个账号下」 | `--account <uid>`（省略时取目标宿主当前登录账号；源会话自带账号不会被带过来） |
| 「把 Codex 切到另一个 provider」 | `providers --into codex` → `switch-provider --into codex --id <id> --provider <id> --apply`（与账号正交，也不是切会话） |
| 「导入时指定 Codex provider」 | `--provider <id>` |
| 「宿主装在自定义目录 / 数据被搬走了」 | 先看 `detect` 的证据行；认不出时用 `--data-root <变体>=<目录>` 点名 |
| 「导出到文件夹备份 / 从文件夹导进来」 | `export --to <目录> [--apply]` / `list --from-dir <目录>` / `status --from-dir <目录>` / `import --from-dir <目录> [--origin a,b] [--apply]` |

时间参数写法：`30m` / `12h` / `7d` / `2w` / `2026-10-01` / `2026-10-01T12:00` / ISO 串。全部子命令与参数见 [`references/cli.md`](references/cli.md)。

---

## 5. 能力边界（先跟用户说清）

- **可写目标 19 家**：claude、pi、codex、codebuddy、codebuddy-ide、workbuddy-cn、workbuddy-intl、opencode、mimo、dsh、freebuff、cline、kilo、roo、zcode、minimax、qoder-cn、qoder-intl、antigravity。
- **只读 2 家**（只能作源，不能作目标）：`cursor`、`doubao`。用户要求写入这两家时，说明原因并给替代（写到某家可写目标，或只做反向同步）。
- **切会话仅 4 家支持**：`codebuddy-ide`、`codex`、`workbuddy-cn`、`workbuddy-intl`；其余宿主会返回 `switch-unsupported` 并说明原因。
- **导入后「看不到」先分清落点**：项目会话要在**该项目目录**里启动宿主才看得到；非项目会话在宿主自己的非项目工作区；部分宿主写库后需刷新或重开侧栏列表。
- **跨格式会丢的东西**（正常，不要当失败）：`reasoning`（模型内部思考）多数宿主不保留，`tool_result` 长输出可能被截断；消息文本、轮次与工具调用保持等价。
- **撤销**：每条写入结果里有 `backup` 绝对路径，复制回去即可恢复；也可直接删除目标会话文件。

---

## 6. 常见报错速查

| 现象 | 处理 |
| --- | --- |
| `not installed` | 数据目录没找到。看 `detect` 逐家证据行；目录被改名时用 `--data-root <变体>=<目录>` 点名 |
| `lock-timeout` | 目标正被另一进程独占。稍后重试或加大 `--lock-timeout`；**不要**用 `--no-lock` 绕过 |
| `skipped: requires-cwd` | 该目标没有非项目落点，**不是失败**、未写任何文件。问用户要目录，`--cwd <目录>` 重跑 |
| `当前宿主没有可用的身份信号` | 判不出当前宿主时不猜。让用户点名 `--into`，或跑 `detect --trace-entry` 查入口链 |
| `cross-app-refused` | 一次给了多个 `--into`，或 `--ide` 指向了另一个 IDE 层。切会话只限当前 agent；跨 agent 改走 `import` |
| `target-occupied` | 目标账号已有同 id 会话。切会话不复制不覆盖，先决定保留哪份再切 |
| `switch-unsupported` | 该宿主本地会话不带账号归属，改了也不会在宿主里生效。如实告知，不要去「修」 |
| `account-ambiguous` | 本机多个账号/IDE 层且没点名。先 `accounts` 看 uid，再用 `--account` / `--ide` 点名 |
| `skip(edition-duplicate)` | 同族另一版（cn ↔ intl）已有同一会话。想接着那一版用就把 `--into` 指过去；确认两版各留一份才加 `--allow-family-duplicate` |
| `index-write-failed` / 写了但列表看不到 | 索引行缺失（正文已在）。重跑同条 `import`，skip 分支会补索引 |
| `verify-failed` | 写后读回不一致。看 `--json` 的 `mismatches`，属已知格式边界 |
| `target-exists` / `unreadable-target` | 前者确认后加 `--force`（会备份）；后者目标正文解不开，写侧中止不改，按提示修复或移走后再跑 |

退出码：`0` 成功（含 dry-run）/ `1` 用法或环境错 / `2` 写入错或读回校验失败 / `3` 加了 `--apply` 但一条都没写成。
