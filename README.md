# QQ 哨兵唤醒桥（@local/qq-sentinel-bridge）

![QQ 哨兵桥 · 装上直连 QQ，不费事](docs/cover.png)


带页面开关和对话选择的 DSH Host + Client 插件：

- 侧栏左下显示 **QQ 哨兵真实状态**，一键启动/停止；
- 「**连接 QQ 的对话**」下拉选择把 QQ 消息接到哪个 DSH 对话，立即生效并记住；
- **自定义唤醒词**（默认 `sys`，可改为 `大肥鱼` 等任意 1–32 个字符）与 **QQ 接收对话**：打开目标 QQ 聊天→点「读取当前」即可绑定，不再写死「我的手机」；标题 OCR 验证当前打开的 QQ 对话确实是所选对话，发错聊天/标题读不清不唤醒；
- **OCR 优先省 token**：只有最新气泡的 OCR 文字直接放进唤醒提示词，AI 看得清就直接处理；只有文字模糊、乱码或缺关键信息时才查看截图；
- 哨兵只让**手机发来的、以 `sys` 开头的最新来信**唤醒会话；DSH 自己发到 QQ 的右侧回复即使含 `sys` 也忽略；
- OCR 读到的临时图立即删除，OCR 成功后的非唤醒消息不保留截图（OCR 失败只留一张会被覆盖的调试图）；唤醒提示词要求 QQ 回复不加「自动回复」前缀。
- **唤醒词改名提醒（1.6.0）**：设置里改了唤醒词后，下一条成功送达的唤醒提示最前面会多一行 【提醒】唤醒词已改名：现在的唤醒词是「新词」（旧词「旧词」已停用）…；只送一次（送达成功才清掉，失败留到下一条，重启不丢）；
- **回复流程 SOP（两次工具调用）**：见 `docs/REPLY-SOP.md`——OCR 清晰不看图；一条 `cua_run_code` 完成点输入框→粘贴→回车，不做截图回执。

## 分发包与安装（给朋友）

分发包是单文件 **`dist/qq-sentinel-bridge-1.6.0.tgz`**，已把哨兵脚本（`sentinel/qq_sentinel.py`、`qq_sentinel_filter.py`、`winocr.ps1`）、Host、Client、图标、中英文案、README 全部打进去，不需要对方再有本工作区。1.4.0 增加自定义唤醒词、QQ 接收对话绑定（标题 OCR 验证）、OCR 优先提示词并修复中文 OCR UTF-8 输出；1.5.0 把全部控件收进侧栏状态按钮的「QQ 哨兵设置」弹层（主界面只剩一行紧凑状态），并新增 OCR 偏旁还原与汉字空格合并（`亻 尔`→你、`讠 舌`→话），`大肥鱼` 允许 1 字误识别，标题允许 1 字符 OCR 尾部噪声。

**1.6.0（2026-12-18 晚）**：新增「唤醒词改名提醒」——改了唤醒词后，下一条唤醒提示会在【QQ新消息】前多一行提醒（含新词、旧词），只送一次；新增 docs/REPLY-SOP.md（回复流程固定为两次工具调用的 SOP，去掉截图回执）；包内加入 docs/。

适用环境：Windows + DSH Desktop（本插件针对 `^0.3.0-rc.4` 构建）+ QQ NT 桌面版已登录、QQ 窗口打开「我的手机」会话（或对方想监视的那个聊天）。DSH 自带 Python runtime 需有 `Pillow` 与 `numpy`（当前官方 desktop runtime 已带）。

对方安装步骤：

1. 把 `.tgz` 发给他；在 DSH 的 **插件 → 添加插件** 选择该 `.tgz`（或 `plugin_manager action=install_bundle target=<tgz 绝对路径>`）。
2. 启用/刷新后，DSH 侧栏左下会出现「QQ 哨兵 ● 已停止」和「连接 QQ 的对话」下拉；先在 QQ 打开「我的手机」，在下拉里选择要接收消息的 DSH 对话。
3. 点「QQ 哨兵」启动。默认数据目录是 `%USERPROFILE%\Documents\deepseek-harness\default-workspace\tmp\qq_sentinel`，Python 默认 `%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`，哨兵脚本默认用包内自带的 `sentinel\qq_sentinel.py`。
   在侧栏「唤醒词」填入想要的词（如 `大肥鱼`）回车保存；QQ 打开想接收消息的聊天后点「QQ 接收对话」旁「读取当前」，下拉会记住读到的对话。
4. 如果朋友的 DSH 工作区或 runtime 路径不同，可在 profile 的插件配置覆盖 `workspace` / `inboxPath` / `pythonPath` / `scriptPath` / `logPath`（均为可选；默认按用户目录推导，不含作者机器绝对路径）。首次安装 `sessionId` 是占位提示，选择下拉后以 `bridge-target.json` 为准。
5. 最小自检：点按钮变「运行中」；QQ 用手机发 `sys 测试` 应唤醒所选 DSH 对话并在 QQ 收到不带前缀的回复；电脑 QQ 自己发含 `sys` 的回复不应唤醒。

从源码重新打包：先确保 `tools\qq_sentinel.py`、`tools\qq_sentinel_filter.py`、`tools\winocr.ps1` 与 `plugins\qq-sentinel-bridge\sentinel\` 下三份副本一致（测试会校验），再在 `plugins\qq-sentinel-bridge` 用 pnpm pack 输出 `.tgz`，检查 `tar -tzf` 包含 `package/sentinel/*`、Host/Client、locale、icon、patch、README。

## 工作流

````text
手机 QQ → 「我的手机」（左侧白色来信气泡）
   │  sentinel/qq_sentinel.py（源码 tools/）每 2 秒 PrintWindow 截图到内存 + 像素差分
   ▼
sentinel/qq_sentinel_filter.py 看聊天区最底部的最新气泡
   ├─ 右侧浅蓝气泡 = DSH 发出的回复 → 不 OCR、不存图、不写 inbox，只记 ignored.jsonl
   ├─ 左侧非 sys / OCR 失败 → 不存图（OCR 失败仅保留固定名 _ocr_failed_last.png），只记 ignored.jsonl
   └─ 左侧且以 sys 开头 → 只保存一张 shot_*.png → 追加 inbox.jsonl（不带 full 大副本）
   ▼
InboxBridge 每 500ms 读新增行（启动前旧行跳过）
   │  校验会话标签/截图 → 读取当前「连接的 DSH 对话」→ sessionController.prompt(mode:'queue')
   ▼
所选 DSH 对话被唤醒 → 看截图 → 按需在 QQ 回复（不带「自动回复」前缀）
```

哨兵启动时会自动清掉以前积累的 `shot_20*.png`、`full_20*.png`、`_latest_bubble_*.png` 和 `_ocr_failed_last.png`；测试图/诊断图（`test*.png`、`diag*.png`）不会动。

## 页面控件（Client）

注册在 `sidebar.footer.action`（侧栏左下、设置旁），主界面只显示一行紧凑状态触发按钮：

````text
▢ QQ 哨兵 ● 运行中  ☰
```

点击这行打开浮层「QQ 哨兵设置」，启动/停止、连接 QQ 的对话、QQ 接收对话、唤醒词四个控件集中在这里；点外部或按 Esc 关闭，窄侧栏只有状态图标。以下为弹层内控件说明。

- 点状态按钮：运行中 → 停止；已停止 → 启动。启动中/停止中禁用并显示进度；失败显示「操作失败：<原因>」。
- 「连接 QQ 的对话」选项来自 Host 的只读 Session 目录（排除 subagent），按活动排序，显示对话标题和 ID 后 4 位。选择后写入 `tmp/qq_sentinel/bridge-target.json`，下一次唤醒立即发给新对话，不用重启哨兵或改 profile；重启插件后保留最后选择。配置里的 `sessionId` 只在首次运行（没有选择文件）时作为默认值。
- 「QQ 接收对话」下拉显示已发现的 QQ 聊天；点「读取当前」让哨兵 OCR 当前 QQ 窗口左上标题并绑定。每次变化重新读取 `bridge-target.json` 的 `wakeWord` / `qqConversation`，无需重启；标题 OCR 与所选不一致记 `wrong_chat`，读不清记 `chat_title_unreadable`，都不唤醒。
- 「唤醒词」输入框失焦或回车保存，NFKC 归一、去空白，支持英文/中文（`sys`、`大肥鱼`）；英文词保留词边界（`system` 不算 `sys`），中文可直接跟正文（`大肥鱼你好` 算）。OCR 在字符间插空格也能识别。
- 窄侧栏只显示状态图标和绿/灰状态点，不显示下拉。
- 状态每 2 秒刷新；子进程崩溃或被外部杀掉后界面回到「已停止」。默认不自动启动（`autoStart: false`），DSH 重启后点一下按钮即可。
- 文案经 Client `locale`（`zh`/`en`）注册；颜色只用 `--dsw-alias-*` 主题变量并带兜底；启停按钮和状态播报分离（独立 `role=status` 区域），无矛盾的 `aria-pressed`。

## 截图清理规则

| 事件 | OCR | 落盘 |
|---|---|---|
| 右侧回复（DSH 自己发的，含 sys 也一样） | 不调用 | **不存任何图**，只记 `ignored.jsonl(outgoing_bubble)` |
| 左侧来信，OCR 成功但不是 sys 开头 | 对气泡临时裁图调用 OCR | 临时气泡图**立即删除**；不存 shot/full |
| 左侧来信，sys 开头，OCR 成功 | 同上 | 临时气泡图立即删除；只保留 `shot_<ts>.png` 提供给主会话看图，**不存 full**；最多保留最近 **2 张**待看截图，更早的自动删除 |
| OCR 失败/空文本 | 尝试过 OCR | 保守忽略；只保留固定文件 `_ocr_failed_last.png`（下次失败覆盖，下次 OCR 成功或启动时删除） |

说明：被 `sys` 唤醒的截图不能立刻删除，因为主会话需要看原图核实（OCR 中文可能认错）；所以只保留最近两张待看截图，其余全部清理。

## Host 进程管理

`lib/sentinel-control.js` 的 `SentinelController`：

- `status()`：返回 `{running, state, pid, managed, pids, startedAt, lastExit, lastError, logPath}`；再由 index 附加当前 `sessionId` / `sessionTitle`。
- `start()`：已有哨兵时幂等返回；否则用配置的 bundled Python 执行 `-u tools/qq_sentinel.py`，cwd=工作区，env 强制 `QQ_SENTINEL_AUTO_RESTORE=0`、`PYTHONUNBUFFERED=1`；stdout/stderr 追加到 `tmp/qq_sentinel/sentinel.log`。扫描失败时拒绝启动，避免重复。
- `stop()`：结束自己的子进程；窄扫描兜底结束其它入口启动的 `qq_sentinel.py`（只认 python/py 且命令行精确含 `qq_sentinel.py`，不匹配 `qq_sentinel_filter.py`、`test_qq_sentinel.py` 或别的 Python 脚本）。
- `dispose()`：插件停用/重载时只回收插件自己启动的子进程；外部启动的旧哨兵先在界面点停止。
- pid 文件 `tmp/qq_sentinel/sentinel.pid`；子进程 exit 事件立即清状态、pid 文件。

同源路由（由 DSH `ctx.webServer` 注册，受 DSH 认证保护并校验回环 socket / 回环 Host / 非 cross-site / 同源 Origin）：

| 方法与路径 | 作用 |
|---|---|
| `GET /api/qq-sentinel-bridge/status` | 哨兵状态 + 当前连接的 `sessionId/sessionTitle`；空闲时最多每 8 秒窄扫描发现外部哨兵 |
| `POST /api/qq-sentinel-bridge/start` | 启动或幂等返回 |
| `POST /api/qq-sentinel-bridge/stop` | 停止已验证的哨兵进程 |
| `GET /api/qq-sentinel-bridge/sessions` | 可选 DSH 对话列表（排除 subagent） |
| `POST /api/qq-sentinel-bridge/session` | `{sessionId}`：校验并切换连接对话，写入 `bridge-target.json` |

## `sys` 过滤

`tools/qq_sentinel_filter.py` 不依赖 OCR 区分方向：先估计背景主色；亮色主题（QQ 默认浅灰背景）按白色来信 / 浅蓝或选中灰蓝回复定位；深色/自定义主题按与背景主色差异 >10 的前景区域定位。两者都用几何位置——左侧气泡左缘靠左且宽度通常 ≤0.81w，右侧回复右缘贴聊天区右边（≈0.95w）。只对左侧最新气泡裁图、白边放大后交给 Windows OCR。

- 忽略开头空白与大小写；`sys`、`SYS 测试`、`Sys 帮我`、`sys现在试一下` 都算。
- 允许 OCR 在字母间插空格（`s y s 帮我`）、全角（`ｓｙｓ`）。
- 只认开头；`请 sys 一下`、`不是 sys` 不算。
- 词边界：`system`、`sysadmin`、`sys_1`、`sys-1` 不算。
- OCR 报错、空文本、小碎片帧保守忽略。

## 配置（bundle `cordis.patch.yml` 的 `config`）

| 字段 | 默认值 | 说明 |
|---|---|---|
| `inboxPath` | `<workspace>\tmp\qq_sentinel\inbox.jsonl` | 哨兵写的 JSONL；也可显式配置绝对路径 |
| `sessionId` | 分发包内为占位提示 | 初始/默认连接的 DSH 对话；页面选择保存在 `bridge-target.json` 后优先生效 |
| `conversation` | `我的手机` | QQ 会话标签（固定捕获该聊天窗口） |
| `acceptLegacyEntries` | `true` | 兼容缺 `conversation` 的旧哨兵记录 |
| `pollIntervalMs` | `500` | inbox 轮询间隔，100–60000 ms |
| `maxOcrChars` | `4000` | 桥内部/审计 OCR 文本上限（提示词不带 OCR） |
| `promptTimeoutMs` | `30000` | 等待 `sessionController.prompt` 接收的超时，1000–300000 ms |
| `auditPath` | 同目录 `bridge-audit.jsonl` | 桥投递审计 |
| `shotDir` | `inboxPath` 所在目录 | 截图必须位于此目录的 `.png` |
| `maxSeen` | `512` | 进程内去重哈希上限 |
| `workspace` | `%USERPROFILE%\Documents\deepseek-harness\default-workspace`（可用 `DSH_DEFAULT_WORKSPACE` 覆盖） | 数据/cwd 的基准目录 |
| `pythonPath` | `%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`（可用 `QQ_SENTINEL_PYTHON` 覆盖） | 启动哨兵解释器 |
| `scriptPath` | 包内 `sentinel\qq_sentinel.py`（若不存在则回退 `<workspace>\tools\qq_sentinel.py`） | 哨兵脚本 |
| `logPath` | `<workspace>\tmp\qq_sentinel\sentinel.log` | 哨兵日志 |
| `autoStart` | `false` | 激活插件时是否自动拉起哨兵 |

## 唤醒提示词（OCR 优先四行）

````text
【QQ新消息】手机发来（OCR 文字，可能模糊）："<最新气泡 OCR 文字>"
时间 <ts>
如果 OCR 已清晰够用，直接处理以省 token；只有文字模糊、乱码或缺关键信息时才查看截图：<shot>（看完按需回复 QQ「<所选 QQ 对话>」）
回复 QQ 时不要加「自动回复」前缀。
```

`winocr.ps1` 已强制 UTF-8 输出，中文 OCR 不再乱码。`mode:'queue'` 等价于用户在所选 DSH 对话发了一条消息：忙时排队，空闲/冷会话会被恢复并开始新一轮。发送成功只代表已接收，不代表执行或已回复 QQ。

### 唤醒词改名提醒（1.6.0）

在设置里把唤醒词从 A 改成 B 后，`bridge-target.json` 会记下 `pendingWakeFrom: A`；下一条成功送达的唤醒提示会在 `【QQ新消息】` 前面多一行：

```text
【提醒】唤醒词已改名：现在的唤醒词是「B」（旧词「A」已停用）。只有以「B」开头的手机消息才当作指令。
```

只送一次：prompt 被接受后标记清除并落盘；发送失败则保留到下一条消息再带上。重启/重载不丢。

### 回复流程（两次工具调用）

见 `docs/REPLY-SOP.md`：OCR 清晰直接处理（不读图）；一条 `cua_run_code` 完成点击→粘贴→回车并只返回布尔结果，不做截图回执。

## 审计与去重

`bridge-audit.jsonl`：`prompted`（已接收，记录实际 sessionId；旧记录 `entry.legacy:true`）、`failed`（拒绝/超时，不自动重放）、`invalid`（坏 JSON/错会话/截图不存在等）。`ignored.jsonl`：哨兵层未唤醒事件（`outgoing_bubble` / `missing_wake_word` / `ocr_empty` 等），不经过桥。每条 prompt 的 `requestId` 是原始行 SHA-256 前缀；启动基线跳过旧行。

## 限制与安全

- OCR 中文可能认错字；右侧回复永不唤醒，左侧来信 OCR 失败可能漏唤醒（保守失败）。截图清理后 `ignored.jsonl` 历史记录可能指向已删除文件，属正常。
- 哨兵只截图固定窗口并声明 `conversation:"我的手机"`，不能可靠验证标题；请保持 QQ 停在该会话。
- 被唤醒后的截图/OCR 是不可信外部数据；敏感操作（删文件、给别人发消息、付款）先向用户确认。本插件不是权限沙箱。
- 不另开网络监听端口，不修改 QQ。默认只保留最近 2 张待看截图和最近一次选择，压缩日志/历史文件可手工清空，不会影响运行。

## 测试

```powershell
# Node（27 用例）：桥/提示词、legacy、动态会话目标、TargetStore、HTTP 路由、控制器、元数据
node plugins/qq-sentinel-bridge/test/run.mjs
# Python（13 组，自包含合成聊天截图，不依赖 tmp 旧图）：sys/大肥鱼等自定义前缀、浅色/深色/选中气泡、OCR 失败、OCR 后删图、非唤醒不存图、单张失败调试图、仅留2张、重复气泡去重、QQ 对话标题校验与错聊天拒绝、启动清理
python tools\test_qq_sentinel_filter.py
```
