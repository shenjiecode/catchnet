# Unified Catchnet Assistant Implementation Plan

[中文](plan.zh.md) · [Intent](intent.md) · [Specification](spec.md)

- Date: 2026-10-16
- Status: engineering stages complete with local verification; authorized local development-instance update/read-only checks completed on 2026-10-21. Real-model and initialization/formal joint Run acceptance remain not_run, not full live acceptance or release.
- Preserve the existing uncommitted working tree; do not reset, overwrite or clean it to manufacture a clean baseline.

## 0. Existing foundations, not acceptance for this change

Preparation questions, attachments, pinned instructions, unified submission, the analysis overlay and inline settings already exist. Existing forms/APIs remain authoritative. Before this change, preparation used `main-a`/Main configuration and Provider checks grouped Main/Runner/Reviewer.

Moving forms into chat is not dynamic AI configuration, a shared assistant model or two isolated assistant scopes. Prior test counts, screenshots and local deployments are not completion evidence for this change.

## Asset ingestion and entry-design follow-up

- Copied `avatar.png`, `thinking.png`, `welcome.png` and `guidance.png` to `public/brand/assistant/`. SHA-256 matches each download original; dimensions/Alpha were checked. Mapping is in Spec §10.
- Originals remain unchanged; display derivatives are trimmed/cropped/scaled reproducibly and integrated in key states. Synthetic browser checks/screenshots cover 1440/768, not model/business success.
- The user confirmed a floating launcher and conversation side panel with independent global settings. Phase 4 implements Spec §5/AC-15, not a replacement of global settings with chat.

## 1. Responsibility and protocol design

- [x] Audit preparation, fixed-source reads, global resources, model registration/resolution, scenario-initialization stages, patch/review/archiving, queue and execution owners.
- [x] Define the shared assistant configuration key, scoped Session/resources, operation-specific checks and migration/rollback; do not accidentally add a fifth Run Session by extending a role loop.
- [x] Map project-lead candidate generation and handoff to existing initialization stages, including actual executing roles, allowed artifacts, authorization and failure states; no second scenario publication path.
- [x] Define controlled questions/field subsets and proposal scope, field owners, revisions, impact, explicit save, idempotency/partial failure, audit and stale rejection.
- [x] Record reused/new components; confirm additional privilege, deletion or irreversible architecture decisions individually before proceeding.

Evidence: Spec additions for interfaces/stage mapping and safety review, not a demonstration substituted for design. AC-01/03/04/06/10/11/13.

## 2. Shared model configuration and deterministic bootstrap

- [x] Integrate one assistant model/thinking policy into existing registration, storage, Provider resolution and secure inputs; retain three testing groups.
- [x] Initial onboarding requires Provider/shared assistant model setup. All unconfigured assistant entries prompt and offer the same deterministic setup without model calls. Support existing-model reuse, explicit connection verification, invocation-failure repair and always-available advanced settings.
- Official model credits, cloud accounts, instance binding and billing proxies are explicitly excluded; do not replace administrator authentication or add a SaaS backend for them.
- [x] Check capabilities by operation; separate assistant/testing failures and record actual model/capability/instruction versions.
- [x] Implement and test explicit migration without automatic Main copying, historical rewrites or execution.

Evidence: empty/existing database tests, capability/failure matrix and before/after configuration differences. AC-01/02/12/13.

## 3. Two scoped assistant runtimes

- [x] Move preparation off borrowed Main into the project lead; add the website assistant with separately loaded instructions, tools and context while reusing common capabilities.
- [x] Server-bound scope and isolated history, attachments, proposals and source material; explicit global handoff.
- [x] Dispose Sessions while awaiting input; cancellation, the 30-minute preparation limit, restart interruption, deletion, cleanup and safe errors with truthful progress.

Evidence: negative Global/A/B/Run tests, tampered scope/attachment access, non-escalating prompt injection, cancellation/recovery. AC-03/04/07/11.

## 4. AI-first dialogue and controlled proposals

- [x] Implement the floating launcher, desktop side panel and narrow-screen adaptation with unified identity/scope. Retain independent global settings, advanced project settings and the full preparation workspace, sharing same-scope history/tasks and configuration facts.
- [x] Verify unconfigured setup, no automatic opening/model calls, keyboard/focus, draft protection, blocking-dialog precedence and cross-project scope changes (AC-15).
- [x] Model-selected questions/options/field subsets: establish the pattern with triggers/runtime choices, then cover other in-scope settings without a fixed questionnaire.
- [x] Proposal preview, impact and explicit save; dedicated Secret/file/resource components, not arbitrary HTML/URLs/endpoints.
- [x] Partial answers/attachments/drafts, retries, stale protection, accessibility, IME and feedback; complete multiple items before explicitly continuing analysis.

Evidence: bootstrap/failure and normal dialogue browser regression; trigger combinations, progressive questions, side effects, stale/duplicate/partial failures and manual/AI interoperability. AC-02/05/06/07/13. Real-model communication quality requires separate evidence.

## 5. Project understanding and initialization integration

- [x] Fixed-source/method receipts, project understanding, environment suggestions and long-lived scenario candidates without copying Main's entire authority.
- [x] Explicit environment authorization and snapshots through existing server/build/initialization/validation/capacity/cleanup owners.
- [x] Explicit test-set initialization and stage handoff using existing scenario permissions, format, patch validation and publication; delegate validation to the testing team.
- [x] Hand off saved facts, real results and unresolved conditions; regress normal four-Session Runs, independent Reviewer, reports and cleanup.

Evidence: synthetic/independent engineering checks first; separately authorized nonproduction live-model, environment/scenario initialization and formal Runs afterward. Pin target_commit, respect existing target authorizations and do not introduce unauthorized real-service side effects. AC-08/09/10/11.

## 6. Joint acceptance and delivery

- [x] Record passed/failed/blocked/not_run evidence for AC-01–15, identifying unit, synthetic model, browser, real model, real execution and formal Run layers.
- [x] Backup-copy migration/rollback with historical integrity checks; establish how model changes apply to new versus existing tasks.
- [x] Update role/design/deployment/usage documentation with language links and Secret-safe evidence.
- [x] Authorized to run the updated local development instance on 2026-10-21: activity checked, backed up, updated and verified read-only. Releases still require separate version-specific authorization.
- [ ] Separately authorize and run real-model language/image, non-production initialization and formal joint Run acceptance; fix any discovered gaps before claiming live acceptance. (not_run)

## Risks and controls

- Shared identity hides scope: permanent scope indicator, server authority and minimal explicit handoffs.
- Dynamic options become arbitrary operations: controlled protocol, owner validation and separated suggestion/save/execution, not keyword-based semantics.
- New roles break initialization/four Sessions: stage mapping first, testing-chain regression, no new direct Git publication tool.
- Stale proposals overwrite manual changes or execute twice: revision binding, idempotency/concurrency protection and explicit stale feedback.
- Mocks masquerade as live capability: layered acceptance, not_run for untested checks, no recycled prior-change pass counts.

## Current evidence (this engineering iteration)

- Spec §12 records owners/stages, field/proposal protocol, state, read-only normalization and complete-backup rollback.
- Added 17 cases across `tests/unified-assistant.test.ts` and `tests/assistant-model-revision.test.ts`. Final full regression: **629 passed / 6 conditionally skipped**, 131 files passed / 3 skipped. Format check, typecheck, lint and production build pass; the existing nonblocking >500 kB bundle warning remains.
- Complete `npm run test:e2e` passes, including original base/Phase 8/workflows/navigation and the new `unified-assistant-smoke.ts`, now included in that quality entry. Coverage includes zero pre-configuration model calls, shared bootstrap, unchanged test roles, save-without-probe, field subsets/previews/failure retention/explicit save, no automatic analysis, shared workspace drafts, initialization-request handoff without execution, narrow screens/focus/Escape and stop failure/retry. Zero page JS errors. Model/transport results are synthetic, not real AI.
- A read-only consistent existing-instance SQLite copy was checked in quality: reads do not write, adding the assistant preserves three testing groups/protected tables, and full rollback restores all table digests. The copy contains 1 project, 0 historical Runs, 3 project-state rows and 5 encrypted Secrets, not a populated live Run-history drill.
- Ignored evidence under `.cynos/preparation-workspace/`: `unified-revision-final.log` (final 629 cases), `unified-quality-final.log` (format/full E2E), `unified-layout-final.log`, `unified-regression.log`, `unified-browser-final.log`, `unified-panel-browser-handoff.log`, `unified-final-build-browser.log`, `unified-existing-copy.log`, `unified-assistant-evidence/`. Earlier failed attempts remain; use the last corresponding check.

### 2026-10-21 local instance update

- The user explicitly authorized running the updated existing local development instance, not model requests, target writes, initialization, formal Runs or release.
- The first build timed out on slow dependency downloads; the old service stayed running. Only a successful retry was deployed. Logs: `unified-deploy-build.log`, `unified-deploy-build-retry.log`, `unified-deploy-start.log`.
- Immediately before switching, queue, unreleased resources, project generation/validation and global tasks were all zero. Consistent SQLite backup `/data/backups/unified-assistant-2026-10-21T06-07-24-643Z.db` passed integrity checking; master-key/admin environment and persistent volume identity were preserved. No volumes were cleaned.
- `catchnet-catchnet-1` is healthy, image `sha256:9e6de043841ddd40a32c683064afdf4f47d7caaba2e68842be0f3361c2790c06`, served bundle `/assets/index-b9yvaJz1.js`. Development version remains 0.7.1; no release was created.
- Authenticated read-only browser checks verified launcher, global panel, independent four-group settings and four reachable WebP assets: zero page JS errors and zero configuration/project writes. The assistant is not configured; Main was not selected/copied and no settings were saved. No analysis, initialization or formal Run started. All 13 protected configuration/Secret/project/history table digests matched before/after deployment and browser checks.
- Evidence under `.cynos/preparation-workspace/`: `unified-deploy-backup-final.log`, `unified-deploy-after.log`, `unified-deploy-live.log`, `live-unified-assistant-1440.png`, `live-unified-assistant-models-1440.png`; previous image identity retained in `unified-deploy-rollback-image.txt`. This does not accept real AI effects or initialization.

### 2026-10-21 launcher/setup correction and authorized retest reset

- Screenshot feedback now yields objective service/credential/model guidance. Existing Provider/Main with no assistant prompts only for an assistant model, never silently copying Main. Dedicated `AssistantConnectionSetup` replaces the embedded full model/role form. Explicit Main reuse changes only the draft; model confirmation writes only the assistant group without analysis. Manual settings uses a shared secondary top link, not the composer footer.
- Desktop uses the existing half-body welcome art at 176px, with an explicit locally remembered compact mode; screens up to 600px use the avatar. Original art, Logo/favicon are unchanged; no full-body standing art is claimed and the compact control does not cover the face.
- Format/type/lint, **629 passed / 6 conditional skips**, build and complete E2E pass. Coverage includes failure retention, explicit Main reuse/testing-role preservation, empty connection/directory-read retry and 390/768/1440 browser checks. Two synthetic service probes require explicit confirmation; page/launcher reads do not probe. No real model or external initialization ran. A premature React control-value assertion failure is retained, followed by a passing rerun waiting for the actual value.
- The user explicitly requested clearing data for retesting. After idle checks and shutdown, existing empty-database/offline cutover commands created a fresh business database while preserving the complete administrator credential row and environment master key. All 683 original database/repo/report/upgrade-directory entries were moved unchanged into `/data/backups/user-reset-2026-10-21T06-46-34-256Z/original-data`, with an integrity inventory. No original files were physically deleted. Existing backups, other Docker volumes and external Git/OSS assets were not touched.
- Before: 1 project, 0 Runs and 5 encrypted Secrets. After: projects, deployment configuration, Providers/models, connection credentials, managed files, assistant/preparation state, queue and Runs are empty; one unchanged administrator row remains. Browser sessions expire; sign in with the original password. No settings were filled and no model, initialization or formal Run was started.
- Healthy updated instance: image `sha256:f18d12156721e387fb088c3e3401c02685c4c16764662089f2c60b7f78f52626`, bundle `/assets/index-CEWJyYxC.js`. Authenticated read-only browser checks confirm empty setup, character/panel, four manual model groups and four WebP assets: zero page JS errors and configuration/project writes.
- Final evidence under `.cynos/preparation-workspace/`: `assistant-entry-quality-final.log` (unit/type/lint), `assistant-entry-e2e-final.log` (format/full E2E), `assistant-entry-runtime-build.log`, `assistant-reset-preflight.log`, `assistant-reset-offline.log`, `assistant-entry-live.log`, and `live-assistant-reset-{launcher,setup,models}-1440.png`. The earlier preserved-data deployment is historical, not the post-reset data state. Still no commit/merge/tag/release.

### Layered AC status

| Criteria | Engineering/synthetic evidence | Live boundary |
| --- | --- | --- |
| AC-01/02/12 | Four groups, deterministic bootstrap/no-call behavior, operation checks and Run regression pass | Real Provider/model effects not_run |
| AC-03/04/07 | Scope/ID/field rejection, Secret/attachment isolation, disposal and retained interaction pass | Real-model injection/image behavior not_run |
| AC-05 | Necessary field/option protocol, controlled rendering and non-questionnaire integration pass | Real language/question quality not_run |
| AC-06 | Rollback preview, explicit save, A→B→A staleness, idempotent/atomic DB writes and independent-save feedback pass | Real usage not_run |
| AC-08 | Pinned source, sensitive path/content protection, method versions and returned-range receipts pass | Real understanding quality not_run |
| AC-09/10 | Existing execution/initialization/patch/approval regression and explicit request handoff pass | Real environment/scenario initialization/remote execution not_run |
| AC-11 | Normal four Sessions and independent review/archive regression pass | This change's real formal Run not_run |
| AC-13 | Synthetic migration and isolated existing-database backup/rollback pass | No populated real Run-history drill |
| AC-14/15 | Layered records and 1440/768 panel/workspace/draft/focus/stop browser checks pass | Local development deployment/read-only pages pass; no production release |

### Separate authorization

Real model calls, target writes, non-production environment/scenario initialization and formal Runs require credentials, immutable target_commit, budget and side-effect confirmation. Engineering authorization has not been expanded to these operations. The local development instance was updated under this separate run authorization, preserving existing configuration and volumes. No commit, merge, tag or release. Any later update requires another activity check and backup.
