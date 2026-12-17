# dsh-tool-gitbash

一个面向 Windows 的 DSH 本地插件：注册由本机 Git Bash 执行的 `bash` 工具，并在其可用时隐藏宿主官方的 `pwsh` 等 Shell 工具及其提示词。工具行为（参数、结果结构、输出渲染、后台 job、超时转后台、沙箱提权与审批）按官方 `@deepseek-ai/dsh-tool-bash` 的本地执行路径复刻。

底层的多 Agent 发布与隐藏机制参考了 `dsh-ops`（`tools.restrict`、`tools.guard`、`system-prompt/assemble` 过滤）。**不打包任何 Shell 二进制，也不使用 niubash**；官方 `bash` 工具本身没有 `script_path` 参数，本插件也不提供。

## 功能

- 解析本机 Git Bash（MSYS bash），按 Agent 作用域注册 `bash` 工具，覆盖同名继承工具。
- 按宿主当前能力动态生成工具定义（与官方组合方式一致）：
  - 始终提供 `description`、`command`、`timeoutMs`、`workdir`；
  - 宿主提供可用的 `ctx.jobs`（`start` / `wait` / `read` / `kill` / `remove`，通常由 `@deepseek-ai/dsh-jobs` + `@deepseek-ai/dsh-tool-jobs` 提供）且 `enableRunInBackground` 不为 `false` 时，增加 `run_in_background`，并接入官方 job 工具（`job_list` / `job_output` / `job_wait` / `job_kill` 等）；`promoteOnTimeout` 不为 `false` 时，前台调用超时会转为后台 job 而不杀死命令；
  - 宿主 `sandbox.confine` 可用时，增加 `sandbox_permissions`（`workspace-write` / `danger-full-access`）与 `justification`，通过宿主 `approval` 服务完成单次提权审批。
  - 当 jobs / sandbox 能力在运行中途加载或卸载时，会自动为已发布的 Agent 重新注册对应变体；未广告的参数若被传入，会按官方文案报 `ToolArgsError`。
- 结果与展示对齐官方：
  - 输出 JSON 为 `background` / `promoted` / `foreground` 三种联合结构，前台包含 `exitCode`、`signal`、`timedOut`、`aborted`、`stopped?`、`timeoutMs`、`stdout`/`stderr`（`text`、`truncated`、`spillPath?`）及 `sandbox` 事实（`mode`、`denied`、`enforcement?`、`runnerFailed?`、`remote?`）；
  - `renderResult` 输出 `[exit code: N]`、`[stderr]`、`[timed out after Nms]`、`[stopped: ...]`、`[killed by signal: X]`、沙箱拒绝标记与提权提示等官方文本；超时转后台与读取后台 job 分别用 `renderPromoted` / `renderJobRead`；
  - `presentationMeta` 返回 `{ cwd }`，`presentBashCall` / `presentBashResult` 与工具 guidance 文案与官方一致。
- 当 `bash` 对某个 Agent 可用时，隐藏官方工具 `pwsh`、`pwsh_persistent`、`bash_persistent`：
  1. 作用域级 `tools.restrict({ deny })`：从模型可见工具列表中移除；
  2. 全局 `tools.guard`：拒绝已过期调用（仅在对应 Agent 同时处于已发布、已隐藏状态时生效）；
  3. `system-prompt/assemble` 后置过滤：移除 `tool:pwsh` 等静态引导段落。
- 当沙箱策略不可用、当前模式受限但宿主未提供 `sandbox.confine`，或 `hidePwsh: false` 时，自动撤回 `bash` 工具并恢复官方工具；策略恢复后重新发布。
- 找不到 Git Bash（或非 Windows）时仅记录警告：不注册工具，也不隐藏 `pwsh`。

## 目录结构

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
├── lib/index.js            # tsdown 构建产物（Node ESM bundle）
├── lib/types/              # tsc 生成的声明文件与声明 sourcemap
├── tests/                  # Vitest 单元测试与真实 Cordis Context 集成测试（*.spec.ts）
├── .github/workflows/      # CI、PR 标题校验、release-please 发布
├── .husky/                 # commitlint / pre-push 钩子
├── cordis.patch.yml        # bundle 配置补丁（默认配置项）
├── package.json            # DSH bundle 元数据（engines.dsh: ^0.3.0-rc.3）
├── tsconfig.json           # 源码/类型检查配置
├── tsconfig.types.json     # 声明产物配置（lib/types）
├── tsdown.config.ts
├── release-please-config.json
├── commitlint.config.js
├── icon.svg / locale/      # 插件面板图标与 8 种语言说明
└── README.md
```

## 安装

要求 DSH `0.3.0-rc.3` 或同一 minor 版本的后续版本（`engines.dsh: ^0.3.0-rc.3`），且本机已安装 Git for Windows。

> npm 包名为 `dsh-tool-gitbash`；本地目录安装直接使用本目录即可。

- 在 DSH 的 **Plugins > Add plugin** 中选择本目录；或
- 通过 `plugin_manager` 的 `install_bundle` 安装本目录（本地目录安装会链接当前检出目录）。

不要手动修改 profile 下的 `package.json` 或 `cordis.patch.yml`，安装与启停交给插件管理器。

## 配置项

在 `cordis.patch.yml` 或插件配置中设置：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `bashPath` | 未设置（自动探测） | 可选的 Git Bash 可执行文件绝对路径，例如 `C:\Program Files\Git\bin\bash.exe`；不要指向 WSL launcher |
| `hidePwsh` | `true` | `bash` 可用时是否隐藏官方 `pwsh`、`pwsh_persistent`、`bash_persistent` |
| `defaultTimeoutMs` | `120000` | 未传 `timeoutMs` 时的默认超时 |
| `maxTimeoutMs` | `600000` | `timeoutMs` 上限；传入值会被夹在 `[1, maxTimeoutMs]` 内 |
| `enableRunInBackground` | `true` | 宿主有 jobs 服务时是否广告 `run_in_background` 并接入后台 job；设为 `false` 则始终前台执行 |
| `promoteOnTimeout` | `true` | 宿主有 jobs 服务且启用后台时，前台调用超时是转为后台 job（`true`）还是直接杀死（`false`） |

## Git Bash 解析顺序

1. 显式 `bashPath`：必须是绝对路径、非 WSL launcher、且可执行；
2. 扫描 `PATH` 中的 `bash.exe` / `bash`：跳过 WSL launcher（`System32`、`WindowsApps` 下的 `bash.exe` 等）和相对路径项；
3. 探查常见 Git for Windows 安装位置：`Program Files\Git`、`Program Files (x86)\Git`、`%LOCALAPPDATA%\Programs\Git`、Scoop、Chocolatey、`msys64`。

非 Windows 系统直接判定为不支持。解析失败只告警，不注册 `bash`。

## 工具行为

工具名：`bash`。

| 参数 | 必填 | 何时提供 | 说明 |
| --- | --- | --- | --- |
| `description` | 是 | 总是 | 动作描述 |
| `command` | 是 | 总是 | 在 Git Bash 中执行的 POSIX 命令或管道（`bash -c`） |
| `workdir` | 否 | 总是 | 相对会话工作区或绝对路径；接受 `D:/repo` 与 `/d/repo` 形式，拒绝无盘符的 `/tmp`、`/` 及跨盘路径；目标目录必须存在 |
| `timeoutMs` | 否 | 总是 | 超时毫秒数，默认 `defaultTimeoutMs`，上限 `maxTimeoutMs`；有后台能力且允许超时转后台时，超时后命令转为后台 job |
| `run_in_background` | 否 | 有可用 jobs 服务且 `enableRunInBackground !== false` | 立即返回 `{ kind: 'background', jobId, cwd }`，用官方 job 工具读取/等待/终止 |
| `sandbox_permissions` | 否 | 宿主提供 `sandbox.confine` | 本次调用申请的目标模式：`workspace-write` 或 `danger-full-access` |
| `justification` | 否 | 宿主提供 `sandbox.confine` | 与 `sandbox_permissions` 成对出现时必填，用于审批说明 |

- 每次调用启动新的非登录 Shell，默认位于会话工作区；继承宿主会话权限与沙箱。`danger-full-access` 直接以 `[bashFile, '-c', command]` 运行；受限模式必须先经宿主的 `sandbox.confine` 约束，并校验返回的 argv / enforcement 与策略。
- 前台执行（有 jobs 且 `promoteOnTimeout` 开启时）会按官方做法向 `ctx.jobs` 注册 job 并等待：超时且任务仍在运行/停止中时返回 `{ kind: 'promoted', cwd, jobId, timeoutMs, output }`；无 jobs 或关闭 promotion 时超时直接杀死，返回 `timedOut: true`。
- `run_in_background: true` 时，job 身份为 `{ kind: 'bash', label: command, toolCall: { callId, rootCallId }, owner: agent.id }`；注册失败（数量上限、限制等）时按官方行为报错。前台 job 注册被拒时记录警告并回退为普通前台超时杀死。
- 提权审批走宿主 `approval` 服务：目标模式等于当前模式或更窄时不询问；更宽时发起 `escalate sandbox to <mode>: <justification>` 请求（附官方中英文等多语言 `displayReason`）。缺少审批服务、拒绝、取消时使用官方错误类型与文案；`sandbox_permissions: 'danger-full-access'` 等审批通过后以目标策略执行。
- 受限模式下若输出命中宿主的拒绝签名，会附加 `[sandbox: file access denied under <mode> mode]` 与提权提示标记；runner 启动失败（ENOENT/EACCES 等）在受限模式下映射为 `SandboxUnavailableError`（`SANDBOX_UNAVAILABLE`），后台/超时转后台结果则保留 `sandbox.runnerFailed` / `sandbox.denied` 事实。
- 模型可见文本使用官方渲染标记（`[exit code: N]`、`[stderr]`、`[timed out after Nms]`、`[stopped: ...]`、`[killed by signal: X]`、`[sandbox: ...]`、`(no output)` 等）；输出超过 64KB 时截断并给出来自宿主 `subprocess` 的 spill 路径（spill 上限 64MiB）。
- 显式传给宿主子进程的环境仅包含模型友好覆写（`NO_COLOR=1`、`TERM=dumb`、`PAGER=cat`、`GIT_PAGER=cat`、`LC_MESSAGES=C` 等）与 `shellEnv` 提供的 `DSH_*` 变量，不传完整 `process.env`；调用显式 `env` 可覆盖。
- 安全扩展（沿用本插件既有行为，官方工具没有的额外复核）：审批与工作目录解析完成后、真正启动进程或登记 job 前，再次比对当前策略与调用开始时的权限是否一致；若已变化则拒绝执行并返回 `AUTHORITY_CHANGED`，避免使用过期审批执行命令。

## 限制

- 仅支持 Windows + Git for Windows；不捆绑 shell 二进制，不依赖 niubash。
- 只实现官方 `bash` 工具的本地执行路径（本机 Git Bash）；不包含官方跨主机 exec-host 的远程执行与主机选择能力。
- 不提供 `script_path` 参数（官方 `bash` 工具同样没有；这是 `dsh-ops` 的扩展）。
- 后台 job / 超时转后台需要宿主同时加载 jobs 注册表与 `dsh-tool-jobs` 提供 job 工具；缺少 jobs 服务时自动退回纯前台模式，超时杀死命令。
- 单次提权需要宿主提供 `approval` 服务与 `sandbox.confine`；缺少审批服务时按官方文案返回不可用错误。
- 受限模式完全依赖宿主提供的 `sandbox.confine`；插件不会自行修补工作区 ACL，也不会绕过宿主的拒绝。
- Git Bash 不可用时不隐藏 `pwsh`（优先保证 Agent 仍有可用的 Shell）。
- 隐藏只作用于同时满足「`bash` 已发布」和「已应用 deny 掩码」的 Agent；全局注册表和其他 Agent 不受影响。

## 开发与验证

```sh
pnpm install
pnpm check        # 类型检查、tsdown 构建并运行全部测试
pnpm build        # 仅重新构建 lib/index.js
pnpm typecheck    # tsc -p tsconfig.json
pnpm test         # 运行 Vitest 单元测试
```

- 源码为 TypeScript，位于 `src/*.ts`，内部相对导入使用 `.ts` 后缀；`pnpm build` 通过 `tsdown`（`tsdown.config.ts`）打包为 `lib/index.js`（Node ESM）并生成 sourcemap，再用 `tsc -p tsconfig.types.json` 输出 `lib/types/**/*.d.ts` 与声明 sourcemap；除官方 `@deepseek-ai/*` 运行时包外无额外运行时依赖。
- 单元测试为 TypeScript 的 `tests/*.spec.ts`，使用 Vitest 并直接从 `src/*.ts` 导入源码（无需先构建）；配置见 `vitest.config.ts`。
- 测试覆盖 `Config` schema 默认值与校验、Git Bash 解析、工作目录归一化、执行辅助（复用官方包导出）、官方 `defineTool` 对齐的参数/schema、提权审批全分支、前台/后台/超时转后台/无 jobs 回退、沙箱拒绝与 runner failure、输出渲染与呈现，以及按 Agent 发布/隐藏/动态变体重注册生命周期。
- 集成测试使用真实 `@deepseek-ai/cordis` Context、官方 `SystemPrompt`、`ToolRuntime`、`NativeToolRegistry`、`AgentRegistry`、`LocalJobRegistry`、`LocalSubprocessRuntime`、`SandboxPolicyService` 与 `executeToolFixture`；在 Windows 上会实际调用本机 Git Bash 执行命令，非 Windows 环境自动跳过。

## 发布流程

仓库采用 Conventional Commits 与 release-please 做版本号和 CHANGELOG 自动更新（流程参考 `dsh-siyuan-connector`）：

- **包名**：npm 发布包名为 `dsh-tool-gitbash`，插件目录、插件 id 与包名保持一致。
- **本地校验**：Husky 的 `commit-msg` 对每次提交运行 commitlint，`pre-push` 检查本次 push 新增的提交。允许类型：`feat`、`fix`、`perf`、`refactor`、`docs`、`test`、`build`、`ci`、`chore`、`revert`。
- **CI**（`.github/workflows/ci.yml`）：push 到 `main` 与 pull request 在 Ubuntu / Windows × Node 22/24/26 上执行 `pnpm install --frozen-lockfile` → `pnpm run check` → `pnpm run build`。
- **PR 标题**（`.github/workflows/pr-title.yml`）：PR 标题必须符合 Conventional Commits，因为 release-please 依据 squash 后的 PR 标题计算版本升级。
- **发布**（`.github/workflows/release-please.yml`）：push 到 `main` 时由 release-please 开启或更新 Release PR，自动修改 `package.json`、`CHANGELOG.md` 与 `.release-please-manifest.json`；合并 Release PR 后创建 `vX.Y.Z` tag 和 GitHub Release，再次执行 `pnpm run check`，然后执行 `pnpm stage publish --access public --no-git-checks`（`prepack` 会自动执行 `pnpm run build`）。不要手动修改版本号或手动打 tag。
- **版本规则**：`bump-minor-pre-major: true`：0.x 阶段 `feat` 升 minor、`fix` 升 patch、破坏性变更（`!` 或 `BREAKING CHANGE`）升 minor。
- **npm 暂存发布**：使用 OIDC trusted publishing；需在 npmjs.com 为该仓库配置 trusted publisher 并只勾选 “npm stage publish”，发布版本进入暂存区后由维护者用 WebAuthn 批准上线。若 OIDC 返回 404，可按 workflow 注释改用 granular `NPM_TOKEN`。