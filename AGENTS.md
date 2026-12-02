# 项目执行偏好

MarginStudy 是面向 Obsidian 的 MarginNote 5 风格学习插件。源码使用 TypeScript，esbuild 生成插件与 PDF worker。macOS 原生桥接使用 Swift。

- `src/` 提供插件源码、合成验收夹具和 `src/styles/` 样式源。`src/pdf/cmaps.json` 是离线 PDF worker 的 CMap 与字体数据源。
- [`src/workspace/`](src/workspace/AGENTS.md) 组装学习集工作区、阅读导航和场景工具。
- [`src/mindmap/`](src/mindmap/AGENTS.md) 提供脑图画布、节点操作和手写控制。
- [`src/word/`](src/word/AGENTS.md) 挂载 Word 阅读器，离线转换 DOCX，并提供 HTML 批注控制器。
- `native/src/` 保存 Swift 桥接源码。`native/` 下的其他目录由构建或本机配置生成。
- `scripts/build/` 保存构建与打包脚本。[`scripts/verify/`](scripts/verify/AGENTS.md) 保存验收支持脚本。`scripts/tools/` 保存辅助采集工具。自动化验收、历史回放与几何验收分别使用 `scripts/verify.mjs` 的运行模式和 `scripts/px-gap.mjs`。
- `tests/baseline/` 保存冻结回归基线和旧安装版指纹。`assets/licenses/` 保存第三方许可。
- `tests/fixtures/` 保存公开验收所需的轻量静态夹具。
- `docs/STATUS.md` 保存当前项目状态。`docs/MN5-PARITY-GAP.md` 保存活动差距。`docs/archive/` 保存历史证据索引。

Codex 是本项目的执行席。用户已授权的任务中，发现问题后自行定位、修改和验证，持续推进至完成或出现确实需要用户参与的阻塞；不要把可自行处理的修复重新派给 Codex 或要求用户转交。按实际证据报告结果，不把未完成的验收写成通过。

下一步仍由 Codex 自行执行时，直接继续，不向用户发送派工或提醒；只有需要用户参与、出现实际阻塞或任务完成时才交代。

- 执行类会话在同一任务卡内必须连续推进，直到该卡全部二值断言通过并写入任务卡的 `PROGRESS.md`，才许结束本轮并汇报。项目状态更新写入 `docs/STATUS.md`。
- 中间进度只写任务卡的 `PROGRESS.md`，不构成汇报理由；写出「仍缺/待办」清单后应继续执行清单，不得以清单代替完成。
- 只有三种情况许停下来汇报：① 整卡完成（断言全过、证据齐备）；② 硬阻塞——同一问题连续修两轮不过、触及红线，或确需用户实机操作或决策；后两类必须先尝试至少两种不同自救路径（如改用 AX/DevTools 读几何、重建 cua 会话、重启隔离宿主、换备用验证通道）且均失败，并先完成同卡其余可独立完成的验收项并登记，才许判定；截图、输入等通道故障属可恢复工具故障，一律不是停点，也不得作为硬阻塞依据；③ 上下文或额度将尽，此时必须先把任务卡进度写到可交接状态（完成项、未完成项、下一步第一动作齐全）再停。
- 总控会话派包时，必须在任务包内写明本包的完成定义；包内未达完成定义，执行方不得提前交包。
- 用户明确要求“继续任务／做到停点／不要中途停”时，必须持续执行到该卡完成定义全部通过并登记，或达到上面的硬阻塞停点。阶段进度、列出待办、一次测试失败、工具可恢复故障、上下文切换都不是停点；先修复并重试，再继续验收。用户问进度或追问原因时，简短回答后继续工作，不结束本轮。
- 每次准备结束执行轮前，逐项核对完成定义与尚未完成项；只要仍有可由 Codex 独立完成的项目，就继续，不用汇报代替执行。若确需硬阻塞，必须说明阻塞证据、已经尝试的恢复方式和唯一需要的外部条件，并把首个恢复动作写入任务卡的 `PROGRESS.md`。
- 实机行为按原版状态、宿主状态和采集版本记录。L3 调用链、L4 实机操作、合成断言分别登记。保留失败记录与范围豁免。开发包只进入已授权的隔离库，正式部署需单独授权。禁止复制正式库的 Claudian 凭证。

## 我是 Orca 对话：优先用 Orca 自己的能力

本会话运行在 Orca 里。**凡是 Orca 已内置的能力，先调 Orca CLI，不要自己拼 shell、不要后台 nohup、不要长 sleep 等。**

### 起席位一律用「对话」面板（业主非技术背景，要看得懂、能直接续聊）
```
orca agent launch --agent <id> --worktree "path:<repo>" \
  --prompt "$(cat <brief>)" --model <model> --surface chat --focus
```
- 便捷脚本：`.agent-artifacts/seats/chat.sh <agent> <brief> [model]`（已内置回报指令）。
- 需要业主观看/续聊的一律对话面板；终端只在跑长脚本且业主明确要求时用。

### 消息闭环：对话席位不会自动回报 → 「派包写指令 + 我主动拉」
- **派包硬要求**（每个 brief 必带）：回答完立刻
  `orca orchestration send --to run:<run id> --subject "<席位> 完成" --body "<结论摘要>"`
  对话面板没有 `worker_done`，不写这条等于没交付。
- **我每轮主动拉**：`orca orchestration inbox --json --limit 40`（或 `check`），再决定 reply 或继续。
- **不收结果的等待上限 20 秒**；需要更久就先回话、下一轮再拉。
- 统一 Run：`run_9e66a465ded8`（`orca orchestration run-current` 取当前）。

### 常用 Orca 能力（先查再写）
| 需求 | 命令 |
|---|---|
| 会话/终端列表 | `orca agent list` / `orca terminal list` |
| 读会话内容 | `orca agent read <orca_session_id:…> --limit N`（上限 100） |
| 受管 worker（自动 worker_done） | `orca orchestration worker-start/-read/-show/-stop` |
| 消息 | `orca orchestration send/check/reply/inbox` |

### 模型命名：Orca 与 CLI 相反（两边都踩过）
| 入口 | 写法 |
|---|---|
| **Orca** | `--model gemini-4-neon-xhigh`（档位写进名字，**不传** `--effort`） |
| **agy CLI** | `agy --model gemini-4-neon --effort xhigh` |

**验收纪律**：验证命令必须与投产命令**同一入口、同一参数集**；只在 CLI 验过就搬到 Orca 会报
`Agent antigravity model gemini-4-neon does not support effort xhigh.`

## 开源边界

- 严禁提交 `evidence/` 或大体积私有夹具。
- 新验收脚本通过 `MARGINSTUDY_EVIDENCE_DIR` 定位私有夹具。公开模式下缺失须显式记录 `SKIP`。严格模式下缺失须报错退出。
- 保持纯 `git clone` 可以构建并通过公开测试。
- **任何测试不得写入仓库外路径**。`npm ci` / `npm install` 可能触发 postinstall 改写全局 bin（已发生一次：临时 clone 里的 `agent-browser` 把 `/opt/homebrew/bin/agent-browser` 重链到 `/tmp`，临时目录删除后主工作树所有 UI 套件报 `spawn ... ENOENT`）。
  纯 clone 类验证必须隔离：临时 `HOME`、`npm_config_prefix` 与 `PATH` 都指向临时目录，且验证前后对全局 bin 目录做一次快照比对（`ls -l` 或 `readlink`），发现被改即为失败。
  判定：验证脚本里有隔离环境变量，且 note 里贴全局 bin 前后快照。

## 六条执行纪律（镜像）

> 与 `$AI_CONSOLE_ROOT/AGENTS.md` 的「六条执行纪律」同一份内容，改一处要同步另一处；
> 两边说法不一致时，以 `ai-console/AGENTS.md` 为准。派单、干活、验收、收口一律按这六条。

1. **任务块交付。** 一次交付 = 一个完整任务块：产出目录齐全、`RESULT.json` 清单可全量校验、`note.md` 自述齐全。缺一项就是没交付。禁止把「半个改动 + 口头说明」当成交付，禁止分几次挤牙膏交同一张卡。
   判定：清单里每个文件的 SHA256 全部对上，才算交付；对不上就是未交付。

2. **卡住就挂起并记录。** 一旦卡住（同一问题两轮不过、缺外部条件、需人工操作），立刻挂起，并在进度文件里写清四件事：卡点证据、已试过的自救路径、唯一缺的外部条件、恢复后的第一个动作。禁止静默停手，禁止只在对话里说「卡住了」而不落盘，禁止把半成品留在目录里当作完成。
   判定：进度文件里有这条挂起记录，下一个人只看它就能接手继续。

3. **进度文件逐项打勾。** 每完成一项，立刻把进度文件里对应条目从 `- [ ]` 改成 `- [x]`，并附证据路径。禁止全做完再统一勾，禁止勾了却没有证据。
   判定：勾选数与实际通过的断言数一致，每条勾选都能点到证据文件。

4. **定义完成即收口。** 卡上的「定义完成」全部通过，立即收口：写自述、停手、交付，不再顺手扩张，不再「再多做一点」。想做的新东西一律另开任务块。
   判定：交付范围与卡上「定义完成」逐条对应，没有额外产物。

5. **目标驱动。** 每个动作都要能回答「这服务于用户目标的哪一条」。回答不出来就停手，不要为了显得忙而写代码、跑测试、加文档。中途发现目标变了，先停下确认，不自行改道。
   判定：汇报里每个动作都能对回用户目标的具体条款。

6. **派单前必须回答实际价值贡献。** 每张卡派出前必须写清「价值」：对应用户目标哪一条、把哪条断言从红变绿、不做会怎样。写不出具体价值就不许派单。禁止「补充文档」「优化结构」「再检查一遍」这类填充卡。
   判定：卡上有「价值」一节且可二值核对；空泛描述等于未通过，退回重写。

## 席位与会话（Orca worker）

**原则：判定席常驻续接，产出席按需新开。**

| 席位 | 会话策略 | 理由 |
|---|---|---|
| 规划席 | 常驻同一条，用 `send` 续 | 要记住自己排过的优先级、卡编号、迁移步骤，换会话会前后矛盾 |
| 复核席 | 常驻同一条，用 `send` 续 | 要记住上一轮判了什么、判据改过什么、哪条 PARTIAL 后来改判 |
| 执行席 | 每张卡新开 | 单卡范围清晰，跨卡残留会把上一张的判断带进来 |
| 取证席 | 每次新开，强制干净室 | 脏上下文会持续触发内容过滤（已发生过一次），且取证要求独立 |

判定（续 or 新开）：
- 同一席位的连续任务，**先 `send --to dispatch:<上次 id>`**；只有下列三种才新开，并在新任务包里写明「替代 <旧 dispatch id>」：
  1. 会话坏了（`send` 唤不醒、状态长期 `start_unknown` 且内容不再增长）
  2. 需要干净室（取证席一律）
  3. 同一席位并行处理不同卡
- 新开一律**不加 `--keep-open`**，交完由 Orca 自动收；确需保留给用户继续对话才加。

**release 不等于断上下文**（已实测）：`worker-release` 只关标签页，席位会话与上下文保留；下次 `send --to dispatch:<id>` 会以 `delivery: reopened` 重新打开同一条会话。
实测证据：复核席 `ctx_d48d00e8d4e6` 释放后，`send` 重开为 `ctx_beb1fa209c2c`，其回话准确复述上一轮判定（7 PASS / 1 PARTIAL，A3 因旧库系脚本构造判 PARTIAL）。
因此**判定席不需要常留标签**，「常驻」指上下文常驻，不是标签常驻。收口后照常 release，需要时再 send。

**终端席位必须自带汇报命令**：用 `orca terminal create` 起的席位没有 `worker_done` 回调，派单里**必须**写明收尾动作，否则结果只留在终端、统筹席收不到：

```
orca orchestration send --to run:<统筹席 run id> --subject "<卡号> 第 N 项完成" --body "<数值 + 证据路径>"
```

- 每完成一项发一次（不要攒到全部做完）；遇到硬停点也先发一条再停。
- `run id` 用 `orca orchestration run-current` 取，不要凭记忆写。
- 派包模板里应固定带上这段，与「证据路径」「门禁判据」并列。

**席位台账**：`.agent-artifacts/seats.md`（已 gitignore）。每派一次包，立刻更新对应席位行：`席位 | dispatch id | 引擎/模型 | 最近任务 | 可续/勿续`。
下次派包先查台账，不要翻 `worker-list` 历史去猜哪个 id 是谁——翻错过一次。

**清理**：
- 卡收口后 `worker-release --dispatch <id>` 释放标签页；会话记录可留作审计线索。
- 闲置超过 7 天的非判定席会话，release。
**引擎不可用时不自行替代**：执行/复核席的引擎登录失效、额度耗尽或起不来时，先停下来让业主决策（登录 / 换引擎 / 挂起），不得擅自用别的厂商引擎顶替。

- **跨会话待办与推送红线**：见 `.agent-artifacts/backlog.md`；其中「推送策略」为业主 2026-11-26 决定（改完先不 push，等统一指令）。

- **派单前先查重**：`orca orchestration worker-list` 看是否已有同任务 `ready/live` 会话；有就等它，**禁止并行派第二份**。`send` 到已 `succeeded` 的 dispatch 会**新开一条会话**，等于重复派单——发前必须确认目标会话状态。

- 禁止把已完成会话的标签长期堆在侧栏：侧栏只应出现「正在做」与「当前轮需回看」的会话。

### 席位驻留：判定席常驻、产出席临时（Orca 原语）

| 席位 | 驻留 | Orca 原语 | 生命周期 |
|---|---|---|---|
| 规划席 | **常驻** | `worker-start --keep-open`（结构化，自动 `worker_done`） | 一个 dispatch 长期复用；卡收口 `worker-release` 休眠保上下文，下张卡 `send --to dispatch:` 唤醒。**职责 = 整条计划的归属者**：维护卡队列与优先级、给每张卡定标、裁决执行/复核回包、决定收口，而不是只做某一张卡的定标 |
| 复核席 | **常驻** | `worker-start --keep-open --agent codex --model gpt-6.2-sol --effort high`（同上，结构化） | 同上；同一条上下文承接 9+ 轮复判，避免换会话后重复判已修项。**引擎：codex CLI × GPT-6.2 Sol（effort=high）**（业主指定，2026-11-26）。当前用官方 ChatGPT 登录（`~/.codex/config.toml` 为 Plus direct）；官方额度用尽时可改用 magpie 第三方登录，由业主决定切换时机，不作永久禁令 |
| 执行席 | **临时（每卡）** | `worker-start --worktree new-child`（结构化，不带 `--keep-open`） | 卡收口自动关闭；失败先 `worker-show` 判断「重试 / 换人」，连续 3 次失败触发 `circuit_broken` |
| 取证席 | **临时（每任务）** | 首选 `worker-start --agent hermes`（**GLM-5.4**，terminal 模式必须写 `worker_done`）；备用 `--agent pi --model magpie/auto/deepseek-v4.1-flash`；每次干净室 | 出结果即收，输出进证据目录 |
| 批量杂活 | 一次性 | `worktree create --no-parent --agent … --prompt` 或网页端 4 号池 | 不保留会话 |

**禁止的做法（都实测踩过）**
- 用 `orca terminal create` 起席位：没有 dispatch、没有 `worker_done`、没有生命周期，只能靠人盯。
- 用 `orca agent launch --surface chat` 起需要回报的席位：那是业主手动聊天的表面，**不会自动回报**。
- **轮询 worker**：手册明确 "Never poll or run watch scripts"，Orca 会唤醒统筹席；`sleep` 等待只会拖慢业主。
- 并行起超过约 4 个 worker（其余等回包再发）。

**每个 Run 一个目标**：新卡用 `run-create --objective "<卡号 + 目标>"` 另开 Run，避免旧 Run 的 objective 误导；跨 Run 用 `--run <id>` 指定。


### 汇报口径（业主不看代码）
**默认用白话，不用术语。** 每次汇报按这四行写，不要长：

1. **一句话结论**：成了 / 没过 / 卡在哪。
2. **你现在能感觉到什么**：界面上有什么变化，或者修好了什么毛病（用「你点哪里、看到什么」描述）。
3. **我验证了什么**：只给能听懂的数字，并说明它意味着什么（例如「109 项自动检查全过」而不是「verify:public 109/109」）。
4. **要不要你动手**：不需要就写「不需要你操作」。

规则：
- 不写 `tsc`/`px-gap`/`worktree`/`HEAD`/`SHA-256`/`commit` 这类词做主句；必须提时放在冒号后一句带过，或用「自动检查」「截图比对」代替。
- 不贴代码、不贴日志、不列文件名清单。
- 需要业主决策时，只问一句，并给两个选项。
- 详细技术证据留在 `docs/STATUS.md` 与证据目录，不在对话里展开。


### 建 worktree 后必须立刻换 node_modules 软链（已 4 次踩坑）
新建 worktree 时自动安装依赖会把 `/opt/homebrew/bin/agent-browser` 重链到 worktree 内，删除 worktree 后全局检查工具即失效。
**每条执行席派单的第一步固定为：**
```
.agent-artifacts/seats/link-worktree.sh <worktree 路径>
```
该脚本会把 worktree 的 `node_modules` 换成指向主库的软链、修回被重链的全局 bin，并跑一次后端检查。
- 禁止在 worktree 内执行 `npm ci` / `npm install`（会再次改坏全局 bin）。
- 卡收口删除 worktree 后，再跑一次 `node scripts/verify/check-browser-backend.mjs` 复核。

## 旧卡与旧会话的删除

**完成的卡**：收口（断言全过、证据齐、已提交）后立刻做三件事，不许留着等下轮：
1. `worker-release --dispatch <id>` 释放该卡的席位标签页；
2. 清掉该卡的一次性中间产物：`/tmp/<卡号>*`、`.agent-artifacts/<卡号>-*/`、证据目录外散落的临时 JSON；
3. 证据（`evidence/<卡号>-<日期>/`）按仓库整理方案决定去留，不留在根目录。

**作废/放弃的卡**：立刻删干净，并在任务卡的 `PROGRESS.md` 或席位台账里留一条「作废原因 + 替代卡号」。禁止把半成品目录和半截会话留在仓库里——下一个人看到会当成进行中。

**会话标签**：侧栏只允许出现「正在做」和「本轮需回看」的会话。已收口的卡、已作废的卡、超过 7 天不用的非判定席会话，一律 release。判定席（规划/复核）的会话记录可留作追溯，但标签不留。

**判定**：`orca agent list` 里除「正在做」外不应出现已完成卡的标签；`ls /tmp | grep <卡号>` 应为空；根目录不新增证据或临时文件。做不到就是没清理。

## 浏览器工具（所有席位统一）

**凡需要真实浏览器的工作，一律用 `ego-browser`（ego lite），不用内置浏览器、不用 Playwright。**

- 路径：`~/.pi/agent/bin/ego-browser`（0.6.3.17，chromium 156），先 `export PATH="$HOME/.pi/agent/bin:$PATH"`。
- 用法：脚本通过 `ego-browser nodejs` 执行，API 是 **TaskSpace / Page**，不是 Playwright（没有 `locator()`/`context()`/`expect()`）：
  ```bash
  ego-browser nodejs <<'EOF'
  const task = await taskSpace("用途一句话");
  const page = task.page("p1");
  await page.goto("https://example.com");
  console.log(await page.snapshot());
  EOF
  ```
- 拿不准 API 时先跑 `ego-browser skill`（会自己打印用法），或用 `help("page.click")` 看签名。
- 覆盖范围：开页面、点击、输入、截图、读 DOM/几何、用业主登录态、下载。**需要业主介入时（CAPTCHA、2FA、无凭据登录）停下来提问，不许猜凭据、不许绕路。**
- **验收套件的后端现状（已切换默认 + 自动降级）**：公开门禁需要 `ego-browser` 或 `agent-browser`。`scripts/verify/browser-backend.mjs` 统一解析后端：默认优先走 `ego-browser`（`GAP-EGO-01a/01b` 已达成 123/123 全量与 `px-gap` 295/298 等效，见 `docs/MN5-PARITY-GAP.md`）；当本机未安装 `ego-browser`（如纯 `git clone` 环境）时自动回退到 `agent-browser` 并向 stderr 打印 WARN；显式设置 `MARGINSTUDY_BROWSER=ego` 且缺失或两者均不可用时明确报错退出；需要强制回退旧无头通道时设 `MARGINSTUDY_BROWSER=agent-browser`（或 `agent`）；CI（`.github/workflows/ci.yml`）显式固定 `MARGINSTUDY_BROWSER=agent-browser`。
