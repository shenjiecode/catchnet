<p align="center">
  <img src="public/brand/logo-color.png" alt="Catchnet" width="160" />
</p>

# Catchnet

English | [简体中文](README.zh.md)

**Catchnet (罗网)** is a self-hosted **AI scenario testing harness** built around one principle: **trust audited execution evidence, not agent self-reports**.

It reads project requirements, Git diffs, and existing scenarios, plans targeted tests, drives real browsers or CLI commands inside pinned execution environments, and requires an **independent vision-capable Reviewer** to verify screenshots and traces before archiving scenarios, reports, and confirmed bugs back to GitHub.

### Why Catchnet

- **4-Session Separation (Zero Self-Grading)**: Every normal Run isolates four sessions — **Main (Plan) → Runner (Execute) → Vision Reviewer (Audit) → Main (Finalize)** — passing only immutable, controlled artifacts. A Runner's narrative never counts as proof.
- **Local-First Evidence Storage**: Immutable screenshots and traces work out of the box on local storage with zero cloud setup; S3-compatible object storage is optional for long-term/remote retention.
- **Unified Catchnet Assistant**: Guided floating side panel and workspace help connect model providers, configure test environments, and prepare projects without writing config boilerplate by hand ([Assistant Guide](docs/assistant.md)).
- **Git-Native & Reproducible**: Every Run pins an immutable `target_commit` and execution Docker image, keeps scenarios and final Markdown reports in `docs/scenario-testing/` on the target repository's `scenario-testing` branch, and never mutates product code.
- **Multi-Project Concurrency**: One administrator can manage multiple repositories with bounded cross-project concurrency (default `2`, configurable `1–8`) and strict per-project serialization.

```text
  GitHub Repo (pinned target_commit)
        │
        ▼
  [1. Main · Plan] ──► controlled test plan ──► [2. Runner · Execute]
                                                  (Playwright MCP / CLI in Docker)
                                                         │
                                                  immutable screenshots & traces
                                                         ▼
  [4. Main · Archive] ◄── audited verdict ◄── [3. Vision Reviewer · Audit]
        │
        ▼
  GitHub `scenario-testing` branch (`docs/scenario-testing/scenarios & reports`)
```

> Current version: **0.8.0** · [GitHub Releases](https://github.com/shenjiecode/catchnet/releases) · Licensed under **AGPL-3.0-only**. Use trusted repositories and non-production environments only.

- [Quick start (Docker Compose)](#quick-start-docker-compose)
- [How it works](#how-it-works)
- [Getting started](#getting-started)
- [Native development](#native-development)
- [Development and validation](#development-and-validation)
- [Operations and security](#operations-and-security)
- [Versions](#versions)
- [Name and migration](#name-and-migration)
- [License](#license)

## Quick start (Docker Compose)

Prefer Docker Compose. Local evidence storage is enabled automatically when object storage is not configured, so you only need Docker, an admin password, and a master key to get started.

> **Security notice**: Catchnet accesses the Docker Engine via its socket and has substantial host privileges. Deploy in a trusted environment, restrict access to both service and socket, and place deployed instances behind HTTPS with `CATCHNET_ALLOWED_ORIGIN` set.

```bash
# 1. Set secrets (replace with long random values; never commit real secrets)
export CATCHNET_ADMIN_PASSWORD='replace-with-a-long-random-password'
export CATCHNET_MASTER_KEY='replace-with-a-long-random-master-key'
# On Linux, set CATCHNET_DOCKER_GID if /var/run/docker.sock is not owned by GID 0:
# export CATCHNET_DOCKER_GID="$(stat -c '%g' /var/run/docker.sock)"

# 2. Build and initialize a new empty data volume
docker compose build
docker compose run --rm --no-deps catchnet npm run db:migrate
docker compose run --rm --no-deps catchnet npm run db:multi-project -- backup /data/upgrade-backup
docker compose run --rm --no-deps catchnet npm run db:multi-project -- upgrade-empty /data/upgrade-backup
docker compose run --rm --no-deps catchnet npm run db:multi-project -- verify

# 3. Start Catchnet and verify health
docker compose up -d --build
curl --fail http://127.0.0.1:3000/health
```

Open the console at <http://127.0.0.1:3000/>. Compose binds the host port to `127.0.0.1` and persists data in the `catchnet-data` volume (`docker compose down` preserves data).

- The administrator password initializes an empty database and does not overwrite an existing password hash. The master key derives Secret Store encryption keys; neither plaintext value is stored in SQLite. Docker Secret files are supported via `CATCHNET_ADMIN_PASSWORD_FILE` and `CATCHNET_MASTER_KEY_FILE`.
- `CATCHNET_MAX_CONCURRENT_PROJECTS` defaults to `2` (integers `1–8`; invalid values prevent startup). Projects sharing test accounts or application databases still require operator-managed data isolation.
- **Upgrading an existing instance?** Read [Existing instances & legacy migration](#name-and-migration) first — do not run `upgrade-empty` on a populated database.

## How it works

A normal Run uses three test-role configurations (`Main`, `Runner`, `Reviewer`, plus an independent `Assistant` configuration for guided setup) and creates **four isolated sessions**: `Main · Plan → Runner → Reviewer → Main · Finalize`. Default thinking levels are `low`, `off`, `low`, and `off`.

- Each Run pins an immutable `target_commit`. Test code must first enter the target repository's `scenario-testing` branch.
- Main can maintain scenarios under `docs/scenario-testing/scenarios/`, but cannot change product code. Scenario changes requiring review go through pull requests.
- Scenarios and final reports live under `docs/scenario-testing/` in the target repository. Catchnet retains detailed Run records in SQLite, while screenshots and traces default to immutable local evidence snapshots (or optional S3-compatible object storage).
- Model, browser, and storage settings belong to the deployment. Repository tokens, test accounts, execution servers, and cleanup settings belong to individual projects.
- Execution images are prepared from pinned commits, and Runs record immutable image IDs. Catchnet supports managed test applications, remote execution servers / Docker Compose, existing test environments, and repository-only testing. Images isolate toolchains; they are not a sandbox for malicious code.

## Getting started

1. Sign in and connect your Provider and **Catchnet Assistant** model, then use the floating assistant / side panel for guided setup. Independent global settings remain available for manual administration. Formal tests separately require Main, Runner, and an image-capable Reviewer, plus applicable browser/storage settings. See the [Catchnet Assistant guide](docs/assistant.md).
2. Connect a trusted GitHub repository. Private repositories require a token that can read repository identity. New projects remain paused until explicitly enabled.
3. Configure a non-production URL, execution server or Dockerfile (where needed), and paired test account / cleanup credentials.
4. Prepare or rebuild the execution image, inspect readiness checks, and explicitly check and enable the project.
5. If the `scenario-testing` branch does not exist, select and confirm a trusted source ref on the testing page. Otherwise, incorporate new changes or start a normal Run.
6. Follow live execution progress on the testing page and audit verdicts, reports, visual evidence, and archive status in test history.

The HTTP API requires an administrator session: `/api/account`, `/api/deployment`, `/api/deployment/secrets/:key`, and project-scoped `/api/projects/:projectId/...`. Secret APIs return configuration status and masked values only.

## Native development

Use Node.js 24 and npm. When `better-sqlite3` has no matching prebuilt binary, Linux requires `python3`, `make`, and `g++`. Windows requires Python 3 and Visual Studio 2022 Build Tools with the Desktop development with C++ workload (MSVC + Windows SDK). Re-run `npm ci` after installing them and verify SQLite with `npm run doctor`. An installation using `--ignore-scripts` is not a substitute for a working runtime.

The following commands assume the database has already been initialized or upgraded:

```bash
npm ci
npm run doctor
npm run build
npm start
```

The default address is `127.0.0.1:3000`, and the default data directory is `/data` (override with `CATCHNET_DATA_DIR` for local development). `npm run dev` starts Vite and the Fastify development server concurrently.

## Development and validation

The Dockerfile's `quality` and `runtime` targets pin the Node image digest and use the lockfile's Playwright Chromium so CI and production share the exact same browser.

```bash
docker build --target quality --tag catchnet:quality .
docker run --rm --init --ipc=host catchnet:quality npm run test:e2e
docker build --target runtime --tag catchnet:runtime .
```

Override mirror defaults with `NODE_IMAGE`, `NPM_REGISTRY`, `PLAYWRIGHT_DOWNLOAD_HOST`, `DEBIAN_MIRROR`, and `DEBIAN_SECURITY_MIRROR` (see [Dockerfile](Dockerfile) and [compose.yaml](compose.yaml)). Do not commit local `.env` files.

```bash
npm run test:acceptance:preflight # Readiness inspection; no model calls or acceptance claim
npm run test:acceptance:local     # Real Pi SDK with local controlled services; no external credentials
npm run test:acceptance:live      # Connectivity checks and verification of completed real Runs
npm run test:acceptance:release   # Public quality checks, local, and live
```

`local` uses temporary Git, SQLite, browser, and model-protocol services through production Pi sessions. Local test doubles can prove only `local.status=passed`. Missing live inputs produce a blocked status and a nonzero exit code. Until live passes, `release.status` remains blocked or failed. `npm run test:acceptance` is an alias for local acceptance; CI does not read live secrets.

Reports default to `.cynos/acceptance/<timestamp>-<mode>/`. See the [release verification guide](docs/release-verification.md) for inputs, reruns, multi-project history checks, GitHub smoke tests, and browser preflight.

## Operations and security

- Use non-production environments, synthetic data, and dedicated accounts. Keep secrets out of Git, logs, and reports; use Secret Store or Docker Secrets.
- Project Run containers receive the current source copy without the Docker socket, Catchnet database, master key, other project directories, test account credentials, or cleanup tokens.
- Startup reconciles leftover Run containers using the database's `instance_id` labels before recovering the queue. Image deletion requires matching instance, project, build, and target labels with no active references.
- Verify ownership of unlabeled resources manually; do not run global `docker image prune` on a shared Docker Engine.

`npm run ops:inventory` provides a read-only inventory of instance containers, image references, and candidate space. See the [operations guide](docs/operations.md) for backup, recovery, and drills.

## Versions

See [GitHub Releases](https://github.com/shenjiecode/catchnet/releases) for published versions.

| Version                                                              | Main changes                                                                                                                                                                                   | Notes                                                                            |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **0.8.0**                                                            | Full Catchnet brand & bilingual docs, Unified Catchnet Assistant, optional local-first evidence storage, AI test environment preparation, execution servers, bounded multi-project concurrency | First public `Catchnet` release on `main` ([Assistant guide](docs/assistant.md)) |
| [0.7.1](https://github.com/shenjiecode/catchnet/releases/tag/v0.7.1) | Release-checker regression, inexpensive preflight, evidence verification, documentation                                                                                                        | [Validation plan](docs/changes/luowang-v071-release-verification/plan.md)        |
| [0.7.0](https://github.com/shenjiecode/catchnet/releases/tag/v0.7.0) | Console redesign with project configuration, preparation, tests, history, and scenarios                                                                                                        | Project isolation and production APIs                                            |
| [0.6.2](https://github.com/shenjiecode/catchnet/releases/tag/v0.6.2) | Onboarding, runtime diagnosis, Docker inventory, frozen model evaluation                                                                                                                       | Deployment and troubleshooting improvements                                      |
| [0.6.1](https://github.com/shenjiecode/catchnet/releases/tag/v0.6.1) | Multiple projects per administrator, execution images, offline upgrade                                                                                                                         | Offline DB upgrade required                                                      |
| 0.6.0                                                                | Built-in code reading, pinned read receipts, plan references                                                                                                                                   | [Evidence](docs/changes/luowang-code-understanding/plan.md)                      |

## Name and migration

The English name is **Catchnet**, the Chinese name remains **罗网**, and the repository is [`shenjiecode/catchnet`](https://github.com/shenjiecode/catchnet).

<details>
<summary>Existing instances &amp; legacy LuoWang (v0.6.x / v0.7.x) migration details</summary>

Catchnet uses `CATCHNET_*` environment variables, `catchnet.db`, the `catchnet` Compose service, and the `catchnet-data` volume. Docker labels, report protocols, and Secret Store encryption domain identifiers changed from the old English name (`luowang`), with no legacy-name compatibility layer.

Stop and back up legacy instances (database, master key, Run artifacts) before deploying Catchnet with a fresh volume and reconfiguring credentials. Renaming an old database file is insufficient because encrypted secrets use a different encryption domain.

For historical v0.6.0 single-project to multi-project offline upgrades, stop the service, back up all artifacts, and run:
`npm run db:multi-project -- inspect` → `backup <new-directory>` → `upgrade-project <backup-directory> <reviewed-fingerprint>` → `verify` (early v0.6.1 dev instances may also run `upgrade-index <new-backup-directory>`). See [the historical upgrade plan](docs/changes/luowang-multi-project/plan.md).

Historical `docs/changes/luowang-*` paths and archived prototypes under `docs/archive/` retain their original names for traceability.

</details>

## License

GNU Affero General Public License v3.0-only (`AGPL-3.0-only`). Personal and commercial use, modification, distribution, and charging fees are allowed. Distribution of covered derivatives and network access to modified versions require compliance with AGPL's corresponding-source and notice obligations. See [LICENSE](LICENSE).
