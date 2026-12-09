<p align="center">
  <img src="public/brand/logo-color.png" alt="Catchnet 罗网" width="160" />
</p>

# Catchnet（罗网）

[English](README.md) | 简体中文

**罗网（Catchnet）** 是一个自托管的 **AI 场景测试 Harness**，核心原则只有一条：**只信经独立复核的执行证据，不信 Agent 的口头自述**。

它读取目标项目的需求、代码变更和已有场景，规划测试，在固定提交与容器环境中驱动真实浏览器或命令行执行，并要求**独立视觉 Reviewer** 审核截图与轨迹证据后，再把正式场景、测试报告与确认的 Bug 归档到 GitHub。

### 核心亮点

- **四独立会话隔离（绝不自测自批）**：每次正式 Run 严格隔离四个 Session —— **Main（规划）→ Runner（执行）→ 视觉 Reviewer（独立复核）→ Main（汇总归档）**，角色间仅交换受控不可变工件，Runner 的自述不能替代执行证据。
- **开箱即用的本机不可变存证**：未配置云端对象存储时默认启用本机不可变证据快照，无需先折腾 OSS/S3 即可跑通完整流程；生产或长期归档可按需接入 S3 兼容对象存储。
- **统一罗网助手（Catchnet Assistant）**：悬浮助手与侧边对话工作区引导完成模型连接、测试环境方案生成、项目初始化与配置保存（详见[罗网助手说明](docs/assistant.zh.md)）。
- **Git 原生与强可复现**：每次 Run 固定不可变的 `target_commit` 与执行镜像 ID，场景与正式 Markdown 报告归档到目标仓库 `scenario-testing` 分支的 `docs/scenario-testing/`，从不修改产品源码。
- **多项目有界并行**：单个管理员可管理多个仓库，跨项目支持有界并行（默认 `2`，可配 `1–8`），同项目严格串行。

```text
  GitHub 目标仓库（固定 target_commit）
        │
        ▼
  [1. Main · 规划] ──► 受控测试计划 ──► [2. Runner · 执行]
                                         (Docker + Playwright MCP / CLI)
                                                │
                                         不可变截图与执行轨迹
                                                ▼
  [4. Main · 归档] ◄── 独立审核结论 ◄── [3. 视觉 Reviewer · 复核]
        │
        ▼
  GitHub `scenario-testing` 分支（`docs/scenario-testing/scenarios & reports`）
```

> 当前版本：**0.8.0** · [GitHub Releases](https://github.com/shenjiecode/catchnet/releases) · 协议 **AGPL-3.0-only**。仅连接可信仓库与非生产环境。

- [快速启动（Docker Compose）](#快速启动docker-compose)
- [项目如何工作](#项目如何工作)
- [第一次使用](#第一次使用)
- [原生开发](#原生开发)
- [开发与验收](#开发与验收)
- [运维与安全](#运维与安全)
- [版本迭代](#版本迭代)
- [名称与迁移](#名称与迁移)
- [许可证](#许可证)

## 快速启动（Docker Compose）

优先使用 Docker Compose。未配置 OSS/S3 时会自动启用本机证据存储，只需 Docker、管理员密码和主密钥即可启动。

> **安全提示**：服务通过 Docker socket 调用宿主机 Engine，具有较高权限。请仅部署在可信环境，限制服务和 socket 访问范围；对外部署时使用 HTTPS/反向代理并配置 `CATCHNET_ALLOWED_ORIGIN`。

```bash
# 1. 设置凭据（请替换为长随机值，切勿提交到 Git）
export CATCHNET_ADMIN_PASSWORD='replace-with-a-long-random-password'
export CATCHNET_MASTER_KEY='replace-with-a-long-random-master-key'
# Linux 主机若 /var/run/docker.sock 不属于 GID 0，请设置 CATCHNET_DOCKER_GID：
# export CATCHNET_DOCKER_GID="$(stat -c '%g' /var/run/docker.sock)"

# 2. 构建并初始化新的空数据卷
docker compose build
docker compose run --rm --no-deps catchnet npm run db:migrate
docker compose run --rm --no-deps catchnet npm run db:multi-project -- backup /data/upgrade-backup
docker compose run --rm --no-deps catchnet npm run db:multi-project -- upgrade-empty /data/upgrade-backup
docker compose run --rm --no-deps catchnet npm run db:multi-project -- verify

# 3. 启动服务并验证健康状态
docker compose up -d --build
curl --fail http://127.0.0.1:3000/health
```

打开控制台 <http://127.0.0.1:3000/>。Compose 默认仅绑定 `127.0.0.1`，数据持久化在 `catchnet-data` 卷（`docker compose down` 不会删除数据）。

- 管理员密码仅用于空库初始化，不覆盖已有密码哈希；主密钥用于派生 Secret Store 加密密钥，两者明文均不写入 SQLite。支持通过 `CATCHNET_ADMIN_PASSWORD_FILE` 与 `CATCHNET_MASTER_KEY_FILE` 使用 Docker Secret。
- `CATCHNET_MAX_CONCURRENT_PROJECTS` 缺省为 `2`（接受 `1–8` 整数，非法值会阻止启动）。共享测试账号或应用数据库的项目仍需人工确保数据隔离。
- **已有旧实例需要升级？** 请先阅读[名称与迁移](#名称与迁移)，不要对已有数据的数据库执行 `upgrade-empty`。

## 项目如何工作

正常 Run 使用 Main、Runner、Reviewer 三组测试角色配置（另有独立的“罗网助手”配置用于对话引导），创建**四个隔离 Session**：`Main · 规划 → Runner → Reviewer → Main · 最终汇总`。阶段默认 thinking 为 `low`、`off`、`low`、`off`。

- 每个 Run 固定不可变的 `target_commit`，测试代码必须先进入目标仓库的 `scenario-testing` 分支。
- Main 可维护 `docs/scenario-testing/scenarios/` 下的场景，但不能修改产品代码；需审核的场景变更通过 PR 处理。
- 场景与正式报告保存在目标仓库 `docs/scenario-testing/`；详细 Run 记录由罗网保存在 SQLite，截图与轨迹默认使用本机不可变存证（也可按需接入 S3 兼容对象存储）。
- 模型、浏览器、存储属于部署级全局设置；仓库 Token、执行服务器、测试账号和清理配置属于各项目独立配置。
- 执行镜像按固定提交准备，Run 记录不可变镜像 ID。支持受管测试应用、远程执行服务器/Docker Compose、已有测试环境或仅测试仓库；镜像隔离项目工具链，不是恶意代码安全沙箱。

## 第一次使用

1. 登录后先配置模型 Provider 与**罗网助手**模型，随后通过悬浮助手或侧边对话引导其余设置；独立全局设置始终支持手动维护。正式测试另需 Main、Runner、支持图像的 Reviewer 三组模型及适用的浏览器/存储配置（详见[罗网助手说明](docs/assistant.zh.md)）。
2. 在“项目”页连接可信 GitHub 仓库（私有仓库需提供对应读取 Token），新项目默认暂停。
3. 按需配置非生产测试地址、执行服务器或 Dockerfile，以及成对的测试账号与数据清理配置。
4. 准备或重建执行镜像，检查就绪状态并明确启用项目。
5. 若目标仓库尚无 `scenario-testing` 分支，在“测试”页选择并确认可信来源引用进行初始化；分支已存在时可纳入新变更或直接发起普通 Run。
6. 在“测试”页实时跟踪执行进度，在“测试记录”审核结论、报告、截图证据与归档状态。

HTTP API 要求管理员会话：`/api/account`、`/api/deployment`、`/api/deployment/secrets/:key` 与项目作用域 `/api/projects/:projectId/...`。Secret API 仅返回配置状态和掩码。

## 原生开发

需要 Node.js 24 和 npm。`better-sqlite3` 没有匹配预编译包时，Linux 需要 `python3`、`make` 和 `g++`；Windows 需要 Python 3 和 Visual Studio 2022 Build Tools 的“使用 C++ 的桌面开发”工作负载（MSVC + Windows SDK）。安装后重新运行 `npm ci`，并以 `npm run doctor` 验证 SQLite 加载成功（不要使用 `--ignore-scripts`）。

以下命令假设数据库已完成初始化或升级：

```bash
npm ci
npm run doctor
npm run build
npm start
```

默认监听 `127.0.0.1:3000`，数据目录默认为 `/data`（本地开发可设置 `CATCHNET_DATA_DIR`）。`npm run dev` 会同时启动 Vite 前端与 Fastify 后端开发服务器。

## 开发与验收

Dockerfile 的 `quality` / `runtime` targets 固定 Node 镜像 digest 与 lockfile 对应的 Playwright Chromium，保证 CI 与生产使用同一份浏览器，不依赖宿主机 Chromium。

```bash
docker build --target quality --tag catchnet:quality .
docker run --rm --init --ipc=host catchnet:quality npm run test:e2e
docker build --target runtime --tag catchnet:runtime .
```

默认镜像源可通过 `NODE_IMAGE`、`NPM_REGISTRY`、`PLAYWRIGHT_DOWNLOAD_HOST`、`DEBIAN_MIRROR`、`DEBIAN_SECURITY_MIRROR` 覆盖（见 [`Dockerfile`](./Dockerfile) 与 [`compose.yaml`](./compose.yaml)）。不要提交本地 `.env`。

```bash
npm run test:acceptance:preflight # 准备预检，不调用模型，不代表验收通过
npm run test:acceptance:local     # 无外部凭据，真实 Pi SDK + 本地可控服务
npm run test:acceptance:live      # 实时连通性检查 + 已完成真实 Run 的事实复核
npm run test:acceptance:release   # 公共质量 + local + live
```

`local` 使用临时 Git、SQLite、浏览器和模型协议服务，真实经过生产 Pi Session；本地 test double 只能证明 `local.status=passed`。`live` 缺少必需输入时为 blocked 并非零退出；live 未通过时 `release.status` 保持 blocked/failed。`npm run test:acceptance` 只是 local 的兼容别名，CI 不读取 live Secret。

结果默认保存到 `.cynos/acceptance/<timestamp>-<mode>/`。详细规则见[发布复核操作说明](docs/release-verification.md)。

## 运维与安全

- 仅使用非生产环境、合成数据和专用测试账号。Secret 禁止进入 Git、日志或报告；正式部署请使用 Secret Store 或 Docker Secret。
- 项目 Run 容器只接收当前源码副本，不挂载 Docker socket、罗网数据库、主密钥、其他项目目录、测试账号或清理 Token。
- 启动时按数据库 `instance_id` 标签回收本实例遗留 Run 容器再恢复队列；镜像清理严格校验实例/项目/构建标签及引用状态。
- 无标签资源请人工确认归属，切勿在共享 Docker Engine 上执行全局 `docker image prune`。

`npm run ops:inventory` 可只读盘点本实例容器、镜像与可回收空间。备份与演练见[运维说明](docs/operations.md)。

## 版本迭代

正式发布内容以 [GitHub Releases](https://github.com/shenjiecode/catchnet/releases) 为准。

| 版本                                                                 | 主要变化                                                                                                      | 说明                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **0.8.0**                                                            | 完整 Catchnet 品牌与双语文档、统一罗网助手、可选本机优先存证、AI 测试环境准备、远程执行服务器与多项目有界并行 | `main` 首个正式 Catchnet 版本（[助手说明](docs/assistant.zh.md)）        |
| [0.7.1](https://github.com/shenjiecode/catchnet/releases/tag/v0.7.1) | 发布检查器回归、廉价预检、证据复核规则与文档整理                                                              | [实施与验收记录](docs/changes/luowang-v071-release-verification/plan.md) |
| [0.7.0](https://github.com/shenjiecode/catchnet/releases/tag/v0.7.0) | 重构控制台：工作台、项目配置/准备/测试/记录/场景页面，部署级系统设置                                          | 保持多项目归属与执行隔离                                                 |
| [0.6.2](https://github.com/shenjiecode/catchnet/releases/tag/v0.6.2) | 首次接入、运行环境诊断、Docker 资源盘点、冻结模型评测复核                                                     | 改善部署与排障                                                           |
| [0.6.1](https://github.com/shenjiecode/catchnet/releases/tag/v0.6.1) | 单管理员多项目、项目执行镜像与离线升级                                                                        | 需离线升级数据库                                                         |
| 0.6.0                                                                | 内置代码深读方法、固定版本读取回执与计划引用                                                                  | [实施与验收](docs/changes/luowang-code-understanding/plan.md)            |

## 名称与迁移

项目英文名为 **Catchnet**，中文名仍为 **罗网**，正式仓库为 [`shenjiecode/catchnet`](https://github.com/shenjiecode/catchnet)。

<details>
<summary>已有旧实例与早期 LuoWang（v0.6.x / v0.7.x）迁移说明</summary>

Catchnet 统一使用 `CATCHNET_*` 环境变量、`catchnet.db`、`catchnet` Compose 服务和 `catchnet-data` 数据卷；Docker 标签、报告协议及加密域标识已与旧英文名区分，不提供旧命名兼容层。

旧开发实例请先停机备份数据库、主密钥和运行工件，再使用新配置与独立数据卷重建并重新配置凭据（旧库不可仅靠改名复用，因加密域已变更）。

历史 v0.6.0 单项目升级至多项目的离线命令顺序为：`npm run db:multi-project -- inspect` → `backup <新目录>` → `upgrade-project <备份目录> <已审 fingerprint>` → `verify`（早期 v0.6.1 开发版可能还需执行 `upgrade-index <新的备份目录>`）。详见[多项目升级计划](docs/changes/luowang-multi-project/plan.md)。

历史 `docs/changes/luowang-*` 路径及归档于 `docs/archive/` 的早期原型文件保留原名，保证证据可追溯。

</details>

## 许可证

GNU Affero General Public License v3.0-only（AGPL-3.0-only）。允许个人和商业使用、修改、分发和收费；分发衍生作品或通过网络向用户提供修改版时，须按 AGPL 提供完整对应源码并保留版权及许可证声明。详见 [`LICENSE`](./LICENSE)。
