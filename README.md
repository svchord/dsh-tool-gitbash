# dsh-tool-gitbash

[![CI](https://github.com/svchord/dsh-tool-gitbash/actions/workflows/ci.yml/badge.svg)](https://github.com/svchord/dsh-tool-gitbash/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-tool-gitbash.svg)](https://www.npmjs.com/package/dsh-tool-gitbash)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

面向 Windows 的 DeepSeek Harness 本地 Shell 插件：用本机 Git Bash 提供 `bash` 工具，并在其可用时隐藏宿主官方的 `pwsh`、`pwsh_persistent` 和 `bash_persistent` 工具及对应提示词。

工具的参数、结果结构、输出渲染、后台任务、超时转后台、沙箱提权与审批均对齐官方 `@deepseek-ai/dsh-tool-bash` 的本地执行路径；插件详情页附带「Git Bash」诊断与配置卡片，可查看解析到的 bash、运行测试探针并实时修改配置。插件**不打包 Shell 二进制**，也不依赖 niubash。

## 安装

前置条件：

- Windows 系统
- DeepSeek Harness `^0.4.0-rc.1`
- 已安装 Git for Windows（提供 MSYS `bash.exe`）

从 npm 安装（推荐）：

```sh
# DSH 桌面端
dsh plugin --profile desktop add dsh-tool-gitbash

# DSH Web
dsh plugin --profile web add dsh-tool-gitbash
```

如果使用其他 profile，把 `desktop` 或 `web` 换成自己的 profile 名即可。也可以在 DSH 中打开 **插件 → 添加插件**，输入 `dsh-tool-gitbash` 安装。

安装并启用后，插件会自动查找本机 Git Bash 并注册 `bash` 工具。也可以打开 **插件 → 已安装 → dsh-tool-gitbash** 详情页中的诊断与配置卡片，查看解析结果、运行探针或修改 `bashPath`、`hidePwsh` 等配置；配置文件中的对应字段同样有效（如 `cordis.patch.yml`）。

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
- 路径解析支持 `config.bashPath` → `DSH_GIT_BASH_PATH` / `GIT_BASH` 环境变量 → `PATH` → 常见 Git for Windows 安装位置；显式配置或环境变量无效时直接报告原因，不再静默回落。`<root>\bin\bash.exe` 启动器会自动规范化为 `<root>\usr\bin\bash.exe`（运行时存在时）。
- 为解析到的 Git for Windows 安装生成运行配置：探测 `ucrt64` → `mingw64` → `mingw32` 得出 `MSYSTEM`，把该运行时目录、`usr\bin`、`cmd` 放到 `PATH` 最前，并剔除同一安装根下的其它条目及其它 bash 家族（MSYS2/Cygwin/另一个 Git），避免 `bin\bash.exe` 启动器重置环境。
- Windows POSIX 语义修补：为子进程建立 `PWD` / `OLDPWD` 墓碑，避免继承 Windows 形式路径导致 `pwd` 混用分隔符或泄漏旧目录；把 MSYS 的信号退出状态（`signal << 8`，如 `3840` → `SIGTERM`）解码回信号，普通退出码（如 `exit 143`）保持原样。
- 根据宿主能力动态生成工具定义：始终提供 `description`、`command`、`timeoutMs`、`workdir`；宿主提供 jobs 服务时支持 `run_in_background` 和超时转后台；宿主提供 `sandbox.confine` 时支持 `sandbox_permissions` 与 `justification` 提权审批。
- 前台调用在 jobs 注册表支持时以 `attached` 方式登记，超时转后台（`detach`）之前不会出现在后台任务列表和 `job_list` 中，与官方 `dsh-tool-bash` 0.4 的行为一致；旧版注册表没有 `detach` 时自动退回普通登记。
- 工具结果、渲染、呈现和错误文案对齐官方实现，包括前台/后台/超时转后台三种结果结构、沙箱拒绝标记、输出截断和 spill 路径。
- `bash` 可用时隐藏官方 `pwsh`、`pwsh_persistent`、`bash_persistent`，并从模型工具列表、过期调用拦截和系统提示词三层移除；`bash` 不可用时自动恢复官方工具。
- 审批通过后会再次核对当前策略，防止权限变更后继续使用过期审批。
- 插件详情页的「Git Bash」卡片（`plugins.bundle.config` 插槽，`view: 'page'`）以紧凑的「状态」块展示解析到的 bash 路径、来源、`MSYSTEM` 与生效会话汇总（异常会话才逐个列出）（完整诊断 JSON 可一键复制，含宿主 `capabilities` 与 `PATH` 前置项）；配置区依次展示 bash 路径、高频开关（`hidePwsh` 等）与超时字段（volatile 字段，保存后插件自行重启生效）；并提供「测试 Git Bash」探针。

## 配置项

所有字段都是 `.volatile()` 字段，可在插件详情页的「Git Bash」卡片中直接编辑，由 loader 就地提交后插件重启自身 fiber 生效；在 DSH 插件配置或配置文件中设置同样有效。

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `bashPath` | 自动探测 | 可选的 Git Bash `bash.exe` 绝对路径，例如 `C:\Program Files\Git\bin\bash.exe`（自动规范化为 `usr\bin\bash.exe`）；不要指向 WSL launcher |
| `hidePwsh` | `true` | `bash` 可用时是否隐藏官方 `pwsh`、`pwsh_persistent`、`bash_persistent` |
| `defaultTimeoutMs` | `120000` | 未传 `timeoutMs` 时的默认超时 |
| `maxTimeoutMs` | `600000` | `timeoutMs` 上限，传入值会被限制在 `[1, maxTimeoutMs]` 内 |
| `enableRunInBackground` | `true` | 宿主有 jobs 服务时是否提供 `run_in_background` 并接入后台任务；设为 `false` 则始终前台执行 |
| `promoteOnTimeout` | `true` | 宿主有 jobs 服务且允许后台时，前台调用超时后转为后台任务（`true`）还是直接终止（`false`） |

## 诊断与配置卡片

卡片注册在官方 `plugins.bundle.config` 插槽（key 为包名 `dsh-tool-gitbash`，`view: 'page'`），由插件管理器渲染在 bundle 详情页描述与配置行之间；插件通过 `settings.configure({ auto: false })` 声明自带配置页，不再生成官方自动配置页。

- **状态**：标题旁是「可用／不可用」状态标签，右侧是「复制诊断」按钮（输出完整诊断快照 JSON，含 `capabilities` 宿主能力字段与 `PATH` 前置项，供排障）。下方以「标签 : 值」逐行陈列：可用时依次为 `Git Bash 路径`（规范化前的原始路径作为附加说明）、`来源`（配置指定、环境变量、`PATH`、常见安装位置）、`MSYSTEM`（未检测到则显示提示）、`安装目录`、`运行状态`；不可用时只显示 `来源` 与 `原因`。`运行状态` 是一句结论：已对多少会话生效、pwsh 是否已隐藏（未挂载时给出错误，宿主缺少会话权限服务时给出提示），只有未生效或有警告的会话才会逐个列出（完整逐会话状态见诊断 JSON）。宿主能力不直接展示，缺失并影响功能时在对应控件旁给出提示。
- **配置**：`bashPath` 输入框在最上方，往下依次是 `hidePwsh`、`enableRunInBackground`、`promoteOnTimeout` 三个开关与并排的 `defaultTimeoutMs`、`maxTimeoutMs` 输入项（同属一个配置表单，不用分隔线切开）。通过官方 `configForms`（命名空间 `dsh-tool-gitbash`）按 revision 写入 `set` / `unset` 操作；空值表示清除覆盖（超时回落到默认值），保存前校验 Windows 绝对路径、整数毫秒范围（1–2147483647）以及 `maxTimeoutMs >= defaultTimeoutMs`，只读部署下禁用保存并提示。宿主缺少 `jobs` 服务时在「允许后台任务」下方提示该开关不生效。
- **探针**：只有「测试 Git Bash」一个按钮，以工具相同的 profile 环境（`MSYSTEM`、组合后的 `PATH`、`PWD`/`OLDPWD` 墓碑）和 `subprocess` 直接启动一条短命令并解析 `uname`、`BASH_VERSION`、`MSYSTEM`、`pwd -W`。卡片结果只列出状态块没有的内容——内核、Bash 版本与工作目录（`MSYSTEM` 状态块已展示，不再重复，复制 JSON 里仍保留），并附 stdout/stderr；宿主缺少 `subprocess` 服务时按钮禁用，并在下方提示原因。报告包含退出码/信号/超时、耗时、stdout/stderr 与可复制的 JSON 详情（15 秒超时，可取消）。
  - 不再提供「在沙箱中测试」：DSH 的 Windows ACL 沙箱（`WRITE_RESTRICTED` + Low 完整性）无法运行 MSYS2/Git Bash（`couldn't create signal pipe`、`SetNamedSecurityInfoW ... grantWrite` 失败等），沙箱探针只会必然失败并误导排查，因此卡片与宿主路由都移除了 confine 模式。
- **宿主路由**：`GET /api/dsh-tool-gitbash/diagnostics`（快照）与 `POST /api/dsh-tool-gitbash/probe`（请求体只接受 `{ mode: 'plain' }`），通过 `ctx.inject(['connection'])` 与 `connection.fetch.register` 注册；响应带 `Cache-Control: no-store`，非法请求返回 400，非 `application/json` 返回 415。

## Git Bash 解析顺序

1. 显式 `bashPath`：必须是绝对路径、非 WSL launcher，且可执行；无效时直接判定不可用并报告 `config.bashPath` 原因，不再回落。
2. 环境变量 `DSH_GIT_BASH_PATH`、`GIT_BASH`（按此顺序）：引号会被剥离，无效时直接判定不可用并报告对应变量名，不再回落。
3. 扫描 `PATH` 中的 `bash.exe` 或 `bash`：跳过 WSL launcher（如 `System32`、`WindowsApps` 下的 `bash.exe`）和相对路径项。
4. 探查常见 Git for Windows 安装位置（每个根下先 `usr\bin\bash.exe` 再 `bin\bash.exe`）：`Program Files\Git`、`Program Files (x86)\Git`、`%LOCALAPPDATA%\Programs\Git`、Scoop、Chocolatey、`C:\tools\msys64`、`C:\msys64`。

找到可执行文件后，`<root>\bin\bash.exe` 启动器会在 `<root>\usr\bin\bash.exe` 存在时被规范化；随后按安装根目录探测 `ucrt64`、`mingw64`、`mingw32` 运行时得出 `MSYSTEM` 与 `PATH` 前置项。非 Windows 系统直接判定为不支持。找不到 Git Bash 时只记录警告，不注册 `bash`，也不会隐藏 `pwsh`，但诊断卡片仍可打开查看失败原因。

## 说明与限制

- 仅支持 Windows + Git for Windows，不捆绑任何 Shell 二进制。
- 只实现官方 `bash` 工具的本地执行路径，不包含跨主机 exec-host 的远程执行和主机选择。
- 不提供 `script_path` 参数；官方 `bash` 工具本身也没有该参数。
- 后台任务和超时转后台需要宿主同时加载 jobs 注册表和 `dsh-tool-jobs`；缺少 jobs 服务时退回纯前台模式。
- 单次提权需要宿主提供 `approval` 服务和 `sandbox.confine`；受限模式完全依赖宿主沙箱，不会自行修改工作区 ACL 或绕过拒绝。
- **已知限制**：DSH 的 Windows ACL 沙箱（`WRITE_RESTRICTED` + Low 完整性令牌）无法运行 MSYS2/Git Bash——`read-only` 下程序报 `couldn't create signal pipe, Win32 error 5`，`workspace-write` 下还可能因工作区缺少 `WRITE_OWNER`／完全控制而报 `SetNamedSecurityInfoW ... grantWrite` 失败。因此在 `read-only` / `workspace-write` 会话里 `bash` 工具本身会被沙箱拒绝；日常使用请保持默认的 `danger-full-access` 预设。卡片因此不提供沙箱探针。
- 隐藏逻辑只作用于同时满足「`bash` 已发布」和「已应用 deny 掩码」的 Agent。
- 诊断路由与配置卡片分别依赖宿主的 `connection` 与客户端 `configForms` 服务；缺少对应服务时卡片只隐藏对应能力，不影响 `bash` 工具本身。修改配置后插件会重启自身 fiber（重新解析 Git Bash、重建工具与路由），已发布的工具定义会被替换。
- 探针需要宿主 `subprocess` 服务。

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
- 子进程环境仅包含模型友好覆写（`NO_COLOR=1`、`TERM=dumb`、`PAGER=cat`、`GIT_PAGER=cat`、`LC_MESSAGES=C` 等）与 `shellEnv` 提供的 `DSH_*` 变量，另有 Git profile 的 `MSYSTEM` / `PATH` 与 `PWD`、`OLDPWD` 墓碑；调用显式 `env` 可覆盖（包括显式提供 `PWD`）。
- 审批和工作目录解析完成后、启动进程或登记 job 前，会再次比对当前策略与调用开始时的权限；若已变化则拒绝执行并返回 `AUTHORITY_CHANGED`。

</details>

<details>
<summary>目录结构</summary>

```
dsh-tool-gitbash/
├── src/
│   ├── index.ts             # 插件入口：name、inject、volatile Config schema 与 apply(ctx, config)
│   ├── config.ts            # volatile 配置引用与普通配置对象的统一读取
│   ├── constants.ts         # 工具名、隐藏目标、超时与输出上限
│   ├── git-bash.ts          # Git Bash 路径解析、规范化、MSYSTEM/PATH 组合与环境变量兜底
│   ├── workdir.ts           # Windows / MSYS 工作目录归一化
│   ├── execution.ts         # 环境变量补充、PWD/OLDPWD 墓碑、退出信号解码
│   ├── executor.ts          # Git Bash 本地执行器（超时/中止、confine、subprocess、沙箱事实）
│   ├── bash-tool.ts         # 官方 defineTool 对齐的 bash 工具：schema、校验、审批、jobs、渲染/呈现
│   ├── session-manager.ts   # 按 Agent 发布工具、动态变体、三层隐藏与生命周期（含诊断快照）
│   ├── diagnostics-types.ts # Host 诊断路由与浏览器卡片共享的传输契约
│   ├── diagnostics.ts       # 诊断快照汇总与直连探针
│   ├── settings-route.ts    # connection.fetch 路由：/diagnostics 与 /probe
│   └── client/              # 浏览器端设置卡片（plugins.bundle.config，view: 'page'）
│       ├── index.tsx        # 注册词典、样式、控制器与插槽
│       ├── controller.ts    # 配置草稿/保存、诊断快照、探针状态（useSyncExternalStore）
│       ├── DiagnosticsCard.tsx # 卡片 UI：状态摘要、配置表单、探针
│       ├── context.ts       # 官方客户端类型接缝
│       ├── locales.ts       # 8 种语言词典（命名空间 gitBash）
│       └── styles.ts        # 卡片样式（DSH design token，前缀 .gbd-）
├── lib/                     # tsdown 构建产物（index.js、client.js）与 tsc 生成的声明文件
├── tests/                   # Vitest 单元测试与 Cordis Context 集成测试
├── scripts/                 # 打包内容检查与真实 DSH 冒烟脚本
├── .github/workflows/       # CI、PR 标题校验、release-please 发布
├── cordis.patch.yml         # bundle 配置补丁
├── icon.svg / locale/       # 插件图标与 8 种语言说明
├── tsconfig.json            # Host（Node）源码配置
├── tsconfig.client.json     # 浏览器端源码配置（React JSX）
└── package.json             # 含 ./client 导出与 dsh.client 清单
```

</details>

## 开发与验证

```sh
pnpm install
pnpm check        # 类型检查（Host + 浏览器端）、tsdown 构建、生成声明并运行全部测试
pnpm run lint     # oxlint
pnpm run lint:pack
pnpm run check:pack
pnpm run smoke:dsh
pnpm build        # 构建 lib/index.js、lib/client.js 与 lib/types 声明
pnpm typecheck    # tsc -p tsconfig.json && tsc -p tsconfig.client.json
pnpm test         # 运行 Vitest 单元测试
```

- Host 源码位于 `src/*.ts`，`pnpm build` 通过 tsdown 打包为 `lib/index.js`（Node ESM）并生成 sourcemap，再用 `tsc -p tsconfig.types.json` 输出 `lib/types/**/*.d.ts`。
- 浏览器端源码位于 `src/client/*.ts(x)`，tsdown 打包为 `lib/client.js`（CJS，包裹在 `window.__ModuleLoader__.load` 信封中，`react`、`react/jsx-runtime` 与 `@deepseek-ai/dsh-client-ui-primitives/client` 为外部依赖），并输出 `lib/types/client/**/*.d.ts`。`package.json` 通过 `./client` 导出与 `dsh.client` 声明 `platform: web`、`inject` 与 `external`。
- 单元测试位于 `tests/*.spec.ts`，使用 Vitest，直接从 `src/*.ts` 与 `src/client/*.ts` 导入源码。
- 测试覆盖 `Config` schema（volatile 元数据与默认值）、Git Bash 解析与规范化、`MSYSTEM`/PATH 组合、环境变量兜底、工作目录归一化、执行辅助（`PWD` 墓碑与信号解码）、`defineTool` 对齐的参数与 schema、提权审批、前台/后台/超时转后台/无 jobs 回退、沙箱拒绝与 runner failure、输出渲染与呈现、诊断快照与直连探针、诊断路由校验与释放、设置卡片控制器（保存计划、校验、探针调用），以及按 Agent 发布、隐藏和动态变体重注册生命周期。
- 集成测试使用真实 `@deepseek-ai/cordis` Context、官方 `SystemPrompt`、`ToolRuntime`、`NativeToolRegistry`、`AgentRegistry`、`LocalJobRegistry`、`LocalSubprocessRuntime`、`SandboxPolicyService` 与 `executeToolFixture`；在 Windows 上会实际调用本机 Git Bash 执行命令、通过真实的 `connection.fetch.register` 路由运行诊断与 plain 探针，并模拟 `loader/volatile-update` 验证插件重启后路由重建；非 Windows 环境自动跳过。

<details>
<summary>发布流程</summary>

- **包名**：npm 发布包名、插件目录、插件 id 与包名保持一致，均为 `dsh-tool-gitbash`。
- **本地校验**：Husky 的 `commit-msg` 钩子运行 commitlint，`pre-push` 检查本次 push 新增的提交。允许类型：`feat`、`fix`、`perf`、`refactor`、`docs`、`test`、`build`、`ci`、`chore`、`revert`。
- **CI**：Ubuntu / Windows × Node 22/24/26 运行 `pnpm run check` 与 `pnpm run build`；独立的 package job 会检查空白字符、lint、`publint`、发布包文件清单，并在隔离 DSH profile 中执行真实安装冒烟测试。
- **发布**：release-please 管理版本号和变更日志。合并 Release PR 后创建 `vX.Y.Z` tag 和 GitHub Release，重跑校验，再执行 `pnpm stage publish --access public --no-git-checks`，最后由维护者在 npmjs.com 确认暂存版本。
- **版本规则**：0.x 阶段 `feat` 升 minor，`fix` 升 patch，破坏性变更（`!` 或 `BREAKING CHANGE`）升 minor。
- **npm 暂存发布**：使用 OIDC trusted publishing；需在 npmjs.com 为该仓库配置 trusted publisher 并只勾选 “npm stage publish”。若 OIDC 返回 404，可按 workflow 注释改用 granular `NPM_TOKEN`。

</details>