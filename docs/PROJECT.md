# 罗网（Catchnet）项目理解

> 本文件由 Cynos 项目理解流程维护。它记录跨代码和需求的稳定项目理解，不代替具体需求的 intent、spec 或 plan。

当前开发版的英文名为 Catchnet，仓库为 `shenjiecode/catchnet`；内部环境变量、数据库、资源和协议标识已同步更名，不兼容旧开发实例。中文名与 Logo 不变，历史需求路径和验收记录保持可追溯。新部署与旧实例备份/重建规则见 `README.zh.md`“名称与迁移”。

## 项目解决的问题

罗网是一个独立部署的 AI 场景测试 Harness。它面向已经使用 AI 参与需求和开发的软件项目，把分散在需求、代码、运行行为、临时测试和人工判断中的信息，收敛为可持续维护的业务场景、可审核的测试执行和可追溯的正式结果。

项目的主要使用者是负责配置测试环境、触发测试、审核场景资产和处理测试结果的项目负责人或测试操作者。开发和需求系统消费罗网写入 GitHub 的报告与 Issue，但不由罗网直接调度。

项目公开托管在 `shenjiecode/catchnet`，采用 GNU Affero General Public License v3.0（AGPL-3.0）。许可证允许商业使用，但要求分发的衍生作品继续使用同一许可证；修改版通过网络提供服务时，也必须向用户提供完整对应源码。

## 关键概念

- **目标仓库与项目**：v0.6.0 已发布版一个部署只管理一个仓库；v0.6.1允许同一管理员建立多个项目，每项目绑定一个经验证的 GitHub 仓库及非生产测试环境。
- **场景测试分支**：默认名为 `scenario-testing`。产品代码、需求文档、长期场景和正式报告只有进入该分支后，才属于罗网的正式测试事实。
- **场景资产**：描述业务结果的长期 Markdown 文件。状态仅有 `draft`、`approved`、`deprecated`；标签用于检索和加权，不构成测试套件。
- **Run**：针对一个不可变 `target_commit` 的测试运行，记录 `base_commit`、实际纳入分析的提交、触发来源、场景结果和证据。
- **角色隔离**：Main 负责理解变化、维护/选择场景和形成计划；Runner 执行；Reviewer 在独立上下文中审核；新的 Main 汇总最终报告。
- **代码读取依据（v0.6.0）**：规划 Main 使用随版本发布的代码深读方法。固定源码工具生成本 Run 的读取回执，计划引用由 Harness 核验；Reviewer 可查询引用范围。回执证明材料返回过，不能证明模型理解正确。版本效果与验收记录见 `changes/luowang-code-understanding/plan.md`。
- **推进**：只更新罗网数据库中“上一次已完成测试目标”，用于确定下一批范围，不代表对整个 Git 分支覆盖率的推断。
- **归档与索引**：测试主流程先产生本地工件；独立归档任务负责 Git、SQLite、PR 和 Issue 副作用；索引任务再从 Git 重建网站读模型。
- **项目开发分支**：`main` 保存正式发布历史，`develop` 集成下一版本，短期 `feat/*` 和 `fix/*` 通过 PR 合入；目标仓库中的 `scenario-testing` 只保存被测项目的测试事实，不参与罗网项目的开发和发布。

## 主要系统边界

罗网的长期进程统一承载网站、HTTP API、认证、配置、触发器、项目队列、Agent 调度、归档和仓库索引。它连接以下外部系统：

- GitHub 仓库、Pull Request 和 Issue；
- 模型 Provider 与 Pi Agent Runtime；
- 目标项目的测试或预发布环境；
- Playwright 浏览器能力；
- S3-compatible 对象存储。

场景和正式 Markdown 报告以目标仓库 Git 为事实源。SQLite 保存控制台配置、加密 Secret、详细 Run 记录和可重建的网站缓存。本地运行目录保存尚未完成归档的工件。截图、trace 等大文件存入对象存储，Git 报告只记录稳定地址。

## 有意设计的决定

- 罗网与写需求、写代码和修复 Bug 的 Agent 解耦；它只报告问题，不修改产品代码或调度修复。
- 已发布 MVP 固定为单租户、单仓库、单测试分支、单测试环境、单实例顺序执行；v0.6.1改为单管理员多项目，仍全局一次只执行一个 Run。
- 项目并行开发版支持跨项目有界并行、项目内串行；准备中尚无 Run 的请求也占容量。waiting_archive 释放全局容量但继续阻塞本项目后续请求。启动上限默认 2，可显式设为 1；它不保证共享测试应用或外部依赖的隔离。发布与验收状态见 `changes/luowang-project-concurrency/plan.md`。
- 测试选择由 AI 综合需求、累计 diff、历史 Run/Issue 和场景语义完成，不维护手工 suite。
- Runner 的结论必须经过独立 Reviewer 审核；角色通过落盘工件交接，不共享完整对话。
- 运行期间不持续把每次工具调用结构化写入数据库；完成后再批量、幂等归档。
- `blocked`、`interrupted`、验证证据缺失和归档失败不能伪装为通过或错误推进；测试后临时数据清理单独告警，不改变已验证的功能结论。
- 选定场景的固定原文在正式 Runner 开始前从已验证工作场景冻结，作为 Reviewer 专属动态上下文，避免 Main 摘要删弱期望；不是另一份长期工件或通用仓库读取能力。输入保真规则见 `changes/luowang-expectation-integrity/spec.md`，模型效果验证状态另见其 plan。
- 角色单向交接：plan → execution → review → report；最终 Main 只读 plan/review，不存在 Runner 报告草稿。Harness 在最后统一清理并追加真实收尾记录，按 `docs/changes/luowang-single-handoff/spec.md` 执行。
- 专用非生产目标可显式配置按 Run 的 HTTP 清理地址，配合 Secret Store 内独立 Token；默认不启用，不把 Token 交给 Agent，也不向 Agent 提供任意 URL/SQL 删除能力。先删除再独立查询，失败只告警。契约和已验证边界见 `changes/luowang-run-scoped-cleanup/spec.md` 与 `changes/luowang-run-scoped-cleanup/plan.md`。
- 场景变更需要人工确认时通过短生命周期 Run 产生 PR，不让 Agent 进程跨小时等待审批。
- 浏览器执行需求由 Main 随计划显式声明；零场景理由由 Reviewer 独立判断。Harness 不用计划关键词决定业务含义，只核验真实能力、结构和安全边界，按 `docs/changes/luowang-model-semantic-decisions/spec.md` 执行。
- Main 只产生场景目录内的 patch；Archiver 只原样发布已验证场景 patch，并只为当前 Run 新增正式报告，不能改写产品、需求或历史报告。
- 管理员初始密码只从 `CATCHNET_ADMIN_PASSWORD` 建立 Argon2id 哈希，不提供匿名初始化或默认密码，已有哈希不被环境变量覆盖。
- 不引入完整 Gitflow 的 release/hotfix 分支；正式版本紧急修复仍使用 `fix/*`，合入 `main` 后同步回 `develop`。
- MVP 验收使用独立样例仓库和独立本地或非生产样例应用，不把罗网项目仓库纳入目标仓库配置，也不建立实例互测架构。
- Playwright 浏览器不是宿主机依赖：`Dockerfile` 在构建时依据 lockfile 安装精确 Chromium，`quality` 与 `runtime` 镜像复用同一份浏览器；Node 基础镜像、npm 包和 Playwright 浏览器默认走可覆盖的国内镜像源，以降低 CI 和服务器环境差异。
- 项目执行镜像按项目及固定目标提交准备和复用，目标项目的语言、依赖与命令在独立 Run 容器中运行；罗网服务仍负责调度、浏览器、模型和归档。执行服务器改造接入本机/SSH 上的 Docker/Compose、临时应用启动和 Run 清理，不发布生产应用，真实远程验证进度见 `changes/luowang-execution-server-redesign/plan.md`。
- AI 测试环境改造提供用户发起的启动配置草案、手动保存和文件/脚本初始化。生成文件在固定源码准备副本物化，数据文件通过受控存储在运行阶段注入；普通触发先检查待测批次，无批次不运行。沿用原队列和正常四 Session，具体范围及未完成的真实验收见 `changes/luowang-ai-test-environment/plan.md`。

## 重要约束和风险

- 罗网具有读取仓库、执行命令、访问测试环境和保存凭据的高权限；Secret 必须最小暴露并与被测命令环境隔离。
- 当前系统不是恶意代码沙箱，只允许执行操作者信任且已进入场景测试分支的代码，禁止连接生产环境。v0.6.1 服务访问 Docker Engine 属于高权限部署操作，项目执行容器不能获得 Docker socket、主密钥或其他项目工作目录。
- 场景测试分支应禁止 force-push 和 rebase；历史断裂时必须停止自动测试并由操作者重新指定起点。
- Git、Issue、PR、对象存储和数据库归档都必须支持幂等重试，避免重复发布或错误推进。
- 正式结论依赖测试环境、凭据、浏览器/模型能力和证据可用性；缺少必要条件时应明确 blocked。

## 开发中的统一助手

`changes/catchnet-unified-assistant/` 将准备从测试 Main 分离为项目负责人，新增全站配置助手。两者对外统一为罗网助手，共用 `agents.assistant`，但不共用历史、资料或权限；加上 Main/Runner/Reviewer 共四组模型配置，正常正式测试仍四个隔离 Session。独立全局设置保留，悬浮入口/侧栏与项目工作区通过受控字段及明确保存提案复用既有 owner；不引入云端账号/免费模型额度、另一套配置库或 Run 执行链。本轮真实模型/初始化/正式 Run 与部署状态以该目录 Plan 为准，不属于下述已发布版本事实。

## 开发中的可选对象存储

`changes/catchnet-optional-evidence-storage/` 将未完整配置 OSS 的新测试接入本机存证，使用当前测试目录内的 Harness 不可变快照、项目鉴权读取与已有保留期；完整 OSS 配置继续用于云端，故障不静默回退。历史引用与结论不迁移/重写。工程与真实验收状态见该目录 Plan，不属于下述已发布基线。

## 当前基线

已发布版本为 v0.7.1，tag 固定在 main 发布提交 `857697b00c61af6bdab30738581630fb5cc6ab6b`。发布后复核得到 `local=passed/live=passed/release=passed`，其中 live 复核读取既有候选及 Run 事实，并非为新部署实例重跑模型；5 个场景设计模型效果 AC 仍为 not_run。准确适用范围见 `changes/luowang-v071-release-verification/plan.md`。项目并行属于下一阶段开发，不属于此发布基线。

v0.6.1 建立了离线升级、项目 App、调度、控制台和执行镜像。两个 Node 目标与一个 Python 目标完成交替真实 Run 和故障隔离验证；历史持久测试实例的隔离副本完成迁移、恢复、历史内容核对及备份回退演练。发布和最终验收记录见[多项目 Plan](changes/luowang-multi-project/plan.md)，行为边界以同目录 Spec 为准；v0.6.1 tag 固定在 main 发布提交 `33d068ff72c104129e8a945a8e17bb30fa5208e9`。下面的 MVP 描述仅保留历史基线，当前多项目规则由上述 Spec 覆盖。

当前 MVP 的已确认产品、架构、安全和验收边界记录在 `docs/changes/luowang-harness-mvp/spec.md`，分阶段实现顺序和每阶段证明记录在同目录 `plan.md`。当前已完成 Phase 0–8，并在 Phase 9 增加了 `npm run test:acceptance` 聚合验收入口：包括 GitHub Repository Service、场景分支控制、Markdown 索引、Agent Run、headless 浏览器与 OSS 证据、幂等归档、SQLite FIFO 自动化队列与恢复、场景生命周期，以及展示 Git、场景、Run、当前执行、队列、后台任务和依赖健康事实的运维控制台。Phase 9 使用隔离的本地样例仓库和 Cynos 官网登录/注册样例应用验证本地 AC；真实 `cynos-ai/cynos-website` smoke 仍须显式提供非生产权限和凭据。目标测试项目固定为 `cynos-ai/cynos-website`，其凭证只保存在 Catchnet 本地被忽略的 `.env` 或网站 Secret Store，不进入项目理解文档和 Git。
