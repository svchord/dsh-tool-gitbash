# dsh-tool-gitbash

[![CI](https://github.com/svchord/dsh-tool-gitbash/actions/workflows/ci.yml/badge.svg)](https://github.com/svchord/dsh-tool-gitbash/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-tool-gitbash.svg)](https://www.npmjs.com/package/dsh-tool-gitbash)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

面向 Windows 的 DeepSeek Harness 本地 Shell 插件：用本机 Git Bash 提供 `bash` 工具，并在其可用时隐藏宿主官方的 `pwsh`、`pwsh_persistent` 和 `bash_persistent` 工具及对应提示词。

工具的参数、结果结构、输出渲染、后台任务、超时转后台、沙箱提权与审批均对齐官方 `@deepseek-ai/dsh-tool-bash` 的本地执行路径。插件**不打包 Shell 二进制**，也不依赖 niubash。

## 安装

前置条件：

- Windows 系统
- DeepSeek Harness `^0.3.0-rc.3`
- 已安装 Git for Windows（提供 MSYS `bash.exe`）

从 npm 安装（推荐）：

```sh
# DSH 桌面端
dsh plugin --profile desktop add dsh-tool-gitbash

# DSH Web
dsh plugin --profile web add dsh-tool-gitbash
```

如果使用其他 profile，把 `desktop` 或 `web` 换成自己的 profile 名即可。也可以在 DSH 中打开 **插件 → 添加插件**，输入 `dsh-tool-gitbash` 安装。

安装并启用后，插件会自动查找本机 Git Bash 并注册 `bash` 工具。也可以直接在 DSH 的插件配置中填写 `bashPath`。

<details>
<summary>从源码安装</summary>

需要 Node.js 22.18+ 和 pnpm。

```sh
git clone https://github.com/svchord/dsh-tool-gitbash.git
cd dsh-tool-gitbash
pnpm install
pnpm build
dsh plugin --profile desktop add .
```

</details>

> 日常使用不要手动修改 profile 下的 `package.json` 或 `cordis.patch.yml`，安装和启停交给 DSH 插件管理器。

## 功能

- 解析本机 Git Bash（跳过 WSL launcher），按 Agent 作用域注册 `bash` 工具并覆盖同名继承工具。
- 根据宿主能力动态生成工具定义：始终提供 `description`、`command`、`timeoutMs`、`workdir`；宿主提供 jobs 服务时支持 `run_in_background` 和超时转后台；宿主提供 `sandbox.confine` 时支持 `sandbox_permissions` 与 `justification` 提权审批。
- 工具结果、渲染、呈现和错误文案对齐官方实现，包括前台/后台/超时转后台三种结果结构、沙箱拒绝标记、输出截断和 spill 路径。
- `bash` 可用时隐藏官方 `pwsh`、`pwsh_persistent`、`bash_persistent`，并从模型工具列表、过期调用拦截和系统提示词三层移除；`bash` 不可用时自动恢复官方工具。
- 审批通过后会再次核对当前策略，防止权限变更后继续使用过期审批。

## 配置项

在 DSH 插件配置或配置文件中设置：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `bashPath` | 自动探测 | 可选的 Git Bash 可执行文件绝对路径，例如 `C:\Program Files\Git\bin\bash.exe`；不要指向 WSL launcher |
| `hidePwsh` | `true` | `bash` 可用时是否隐藏官方 `pwsh`、`pwsh_persistent`、`bash_persistent` |
| `defaultTimeoutMs` | `120000` | 未传 `timeoutMs` 时的默认超时 |
| `maxTimeoutMs` | `600000` | `timeoutMs` 上限，传入值会被限制在 `[1, maxTimeoutMs]` 内 |
| `enableRunInBackground` | `true` | 宿主有 jobs 服务时是否提供 `run_in_background` 并接入后台任务；设为 `false` 则始终前台执行 |
| `promoteOnTimeout` | `true` | 宿主有 jobs 服务且允许后台时，前台调用超时后转为后台任务（`true`）还是直接终止（`false`） |

## Git Bash 解析顺序

1. 显式 `bashPath`：必须是绝对路径、非 WSL launcher，且可执行。
2. 扫描 `PATH` 中的 `bash.exe` 或 `bash`：跳过 WSL launcher（如 `System32`、`WindowsApps` 下的 `bash.exe`）和相对路径项。
3. 探查常见 Git for Windows 安装位置：`Program Files\Git`、`Program Files (x86)\Git`、`%LOCALAPPDATA%\Programs\Git`、Scoop、Chocolatey、`msys64`。

非 Windows 系统直接判定为不支持。找不到 Git Bash 时只记录警告，不注册 `bash`，也不会隐藏 `pwsh`。

## 说明与限制

- 仅支持 Windows + Git for Windows，不捆绑任何 Shell 二进制。
- 只实现官方 `bash` 工具的本地执行路径，不包含跨主机 exec-host 的远程执行和主机选择。
- 不提供 `script_path` 参数；官方 `bash` 工具本身也没有该参数。
- 后台任务和超时转后台需要宿主同时加载 jobs 注册表和 `dsh-tool-jobs`；缺少 jobs 服务时退回纯前台模式。
- 单次提权需要宿主提供 `approval` 服务和 `sandbox.confine`；受限模式完全依赖宿主沙箱，不会自行修改工作区 ACL 或绕过拒绝。
- 隐藏逻辑只作用于同时满足「`bash` 已发布」和「已应用 deny 掩码」的 Agent。

<details>
<summary>工具参数与执行行为</summary>

工具名：`bash`。

| 参数 | 必填 | 何时提供 | 说明 |
| --- | --- | --- | --- |
| `description` | 是 | 总是 | 动作描述 |
| `command` | 是 | 总是 | 在 Git Bash 中执行的 POSIX 命令或管道（`bash -c`） |
| `workdir` | 否 | 总是 | 相对会话工作区或绝对路径；接受 `D:/repo` 和 `/d/repo` 形式，拒绝无盘符的 `/tmp`、`/` 及跨盘路径；目标目录必须存在 |
| `timeoutMs` | 否 | 总是 | 超时毫秒数，默认 `defaultTimeoutMs`，上限 `maxTimeoutMs`；有后台能力且允许超时转后台时，超时后命令转为后台任务 |
| `run_in_background` | 否 | 有 jobs 服务且 `enableRunInBackground !== false` | 立即返回 `{ kind: 'background', jobId, cwd }`，用官方 job 工具读取、等待或终止 |
| `sandbox_permissions` | 否 | 宿主提供 `sandbox.confine` | 本次调用申请的目标模式：`workspace-write` 或 `danger-full-access` |
| `justification` | 否 | 宿主提供 `sandbox.confine` | 与 `sandbox_permissions` 成对出现时必填，用于审批说明 |

- 每次调用启动新的非登录 Shell，默认位于会话工作区，继承宿主会话权限和沙箱。`danger-full-access` 直接以 `[bashFile, '-c', command]` 运行；受限模式必须先经宿主 `sandbox.confine` 约束，并校验返回的 argv、enforcement 与策略。
- 前台执行且 `promoteOnTimeout` 开启时，会按官方做法向 `ctx.jobs` 注册任务并等待：超时且任务仍在运行或停止中时返回 `{ kind: 'promoted', cwd, jobId, timeoutMs, output }`；无 jobs 或关闭 promotion 时超时直接终止，返回 `timedOut: true`。
- `run_in_background: true` 时，job 身份为 `{ kind: 'bash', label: command, toolCall: { callId, rootCallId }, owner: agent.id }`；注册失败时按官方行为报错。前台 job 注册被拒时记录警告并回退为普通前台超时终止。
- 提权审批走宿主 `approval` 服务：目标模式等于当前模式或更窄时不询问；更宽时发起 `escalate sandbox to <mode>: <justification>` 请求，并附带官方多语言 `displayReason`。缺少审批服务、拒绝或取消时使用官方错误类型与文案。
- 受限模式下若输出命中宿主拒绝签名，会附加 `[sandbox: file access denied under <mode> mode]` 与提权提示标记；runner 启动失败（ENOENT、EACCES 等）在受限模式下映射为 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`），后台或超时转后台结果保留 `sandbox.runnerFailed`、`sandbox.denied` 事实。
- 输出超过 64KB 时截断并给出来自宿主 `subprocess` 的 spill 路径（spill 上限 64MiB）；模型可见文本使用官方渲染标记，如 `[exit code: N]`、`[stderr]`、`[timed out after Nms]`、`[stopped: ...]`、`[killed by signal: X]`、`[sandbox: ...]` 和 `(no output)`。
- 子进程环境仅包含模型友好覆写（`NO_COLOR=1`、`TERM=dumb`、`PAGER=cat`、`GIT_PAGER=cat`、`LC_MESSAGES=C` 等）与 `shellEnv` 提供的 `DSH_*` 变量；调用显式 `env` 可覆盖。
- 审批和工作目录解析完成后、启动进程或登记 job 前，会再次比对当前策略与调用开始时的权限；若已变化则拒绝执行并返回 `AUTHORITY_CHANGED`。

</details>

<details>
<summary>目录结构</summary>

```
dsh-tool-gitbash/
├── src/
│   ├── index.ts            # 插件入口：name、inject、Config schema 与 apply(ctx, config)
│   ├── constants.ts        # 工具名、隐藏目标、超时与输出上限
│   ├── git-bash.ts         # Git Bash 路径解析（跳过 WSL launcher）
│   ├── workdir.ts          # Windows / MSYS 工作目录归一化
│   ├── execution.ts        # 环境变量补充 + 复用官方沙箱/退出状态/提权辅助
│   ├── executor.ts         # Git Bash 本地执行器（超时/中止、confine、subprocess、沙箱事实）
│   ├── bash-tool.ts        # 官方 defineTool 对齐的 bash 工具：schema、校验、审批、jobs、渲染/呈现
│   └── session-manager.ts  # 按 Agent 发布工具、动态变体、三层隐藏与生命周期
├── lib/                    # tsdown 构建产物与 tsc 生成的声明文件
├── tests/                  # Vitest 单元测试与 Cordis Context 集成测试
├── scripts/                # 打包内容检查与真实 DSH 冒烟脚本
├── .github/workflows/      # CI、PR 标题校验、release-please 发布
├── cordis.patch.yml        # bundle 配置补丁
├── icon.svg / locale/      # 插件图标与 8 种语言说明
└── package.json
```

</details>

## 开发与验证

```sh
pnpm install
pnpm check        # 类型检查、tsdown 构建并运行全部测试
pnpm run lint     # oxlint
pnpm run lint:pack
pnpm run check:pack
pnpm run smoke:dsh
pnpm build        # 仅重新构建 lib/index.js 与声明
pnpm typecheck    # tsc -p tsconfig.json
pnpm test         # 运行 Vitest 单元测试
```

- 源码为 TypeScript，位于 `src/*.ts`；`pnpm build` 通过 tsdown 打包为 `lib/index.js`（Node ESM）并生成 sourcemap，再用 `tsc -p tsconfig.types.json` 输出 `lib/types/**/*.d.ts`。
- 单元测试位于 `tests/*.spec.ts`，使用 Vitest，直接从 `src/*.ts` 导入源码。
- 测试覆盖 `Config` schema 默认值与校验、Git Bash 解析、工作目录归一化、执行辅助、`defineTool` 对齐的参数与 schema、提权审批、前台/后台/超时转后台/无 jobs 回退、沙箱拒绝与 runner failure、输出渲染与呈现，以及按 Agent 发布、隐藏和动态变体重注册生命周期。
- 集成测试使用真实 `@deepseek-ai/cordis` Context、官方 `SystemPrompt`、`ToolRuntime`、`NativeToolRegistry`、`AgentRegistry`、`LocalJobRegistry`、`LocalSubprocessRuntime`、`SandboxPolicyService` 与 `executeToolFixture`；在 Windows 上会实际调用本机 Git Bash 执行命令，非 Windows 环境自动跳过。

<details>
<summary>发布流程</summary>

- **包名**：npm 发布包名、插件目录、插件 id 与包名保持一致，均为 `dsh-tool-gitbash`。
- **本地校验**：Husky 的 `commit-msg` 钩子运行 commitlint，`pre-push` 检查本次 push 新增的提交。允许类型：`feat`、`fix`、`perf`、`refactor`、`docs`、`test`、`build`、`ci`、`chore`、`revert`。
- **CI**：Ubuntu / Windows × Node 22/24/26 运行 `pnpm run check` 与 `pnpm run build`；独立的 package job 会检查空白字符、lint、`publint`、发布包文件清单，并在隔离 DSH profile 中执行真实安装冒烟测试。
- **发布**：release-please 管理版本号和变更日志。合并 Release PR 后创建 `vX.Y.Z` tag 和 GitHub Release，重跑校验，再执行 `pnpm stage publish --access public --no-git-checks`，最后由维护者在 npmjs.com 确认暂存版本。
- **版本规则**：0.x 阶段 `feat` 升 minor，`fix` 升 patch，破坏性变更（`!` 或 `BREAKING CHANGE`）升 minor。
- **npm 暂存发布**：使用 OIDC trusted publishing；需在 npmjs.com 为该仓库配置 trusted publisher 并只勾选 “npm stage publish”。若 OIDC 返回 404，可按 workflow 注释改用 granular `NPM_TOKEN`。

</details>