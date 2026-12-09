# Unified Catchnet Assistant Specification

[中文](spec.zh.md) · [Intent](intent.md) · [Plan](plan.md)

- Date: 2026-10-16
- Status: engineering integrated and locally verified in layers. This change's real-model language, initialization and formal joint Run acceptance remain not_run. Authorized local development-instance update/read-only checks completed on 2026-10-21; not released. See Plan.
- Working baseline: `feat/preparation-workspace`, including uncommitted preparation dialogue, inline configuration and branding work; not a clean release baseline.

## 1. Scope and precedence

This change covers global/project assistant defaults, model configuration groups, scope isolation, AI-guided configuration and project-lead preparation/initialization responsibilities.

It supersedes the [AI test environment specification](../luowang-ai-test-environment/spec.md) where preparation borrows Main or whole settings groups are the default conversational interaction. Existing inline forms are controlled-input/advanced-maintenance foundations, not proof that this change is complete.

It overrides only the [Production Closure](../luowang-v07-production-closure/spec.md) restriction on three configurable Agent groups/no fourth model group by adding one shared assistant group. Normal Runs retain four isolated Sessions; no fifth testing Session is added. Fixed targets, review, archiving and Secret rules otherwise remain unchanged.

Applicable boundaries continue from the [layout convention](../../cynos-default-project-layout.md), [semantic decisions](../luowang-model-semantic-decisions/spec.md), [code understanding](../luowang-code-understanding/spec.md), [project concurrency](../luowang-project-concurrency/spec.md) and [single handoff](../luowang-single-handoff/spec.md).

## 2. One identity, four configurations, five logical responsibilities

### Public experience

Use one Catchnet Assistant identity and voice. Following the latest 2026-10-21 feedback, remove the persistent Assistant/Global identity block and generic suggestion/save/execution explanations from the panel. Retain closing, settings and necessary switching. Project context and concrete changes communicate actual scope; server isolation remains unchanged.

The latest launcher feedback supersedes the collapsible design: desktop uses only the clickable character, without a text box, collapse/expand action or persisted preference. Phones still automatically use the compact avatar.

Expose four model configuration groups: Catchnet Assistant, Main, Runner and Reviewer. Reuse existing Provider registrations, model registrations and controlled credentials. The assistant's source, model and thinking policy have one owner shared by both assistant scopes. Different groups may use the same underlying model, subject to their actual capability requirements; a text model does not acquire vision through reuse.

Preparation remains quality-first: recommend the highest available thinking level by default. An explicitly saved shared assistant thinking policy applies to both assistant scopes, without a hidden project override. Internal configuration keys are an implementation decision, not a user concept.

### Internal responsibilities

- Website assistant: understand Catchnet configuration/status and guide global setup; not an unrestricted site-wide operations agent.
- Project lead: understand the current project, establish preparation requirements, propose configuration/scenarios and organize environment/test-set initialization.
- Main: plan formal testing, select/maintain scenarios, and produce the report in a separate finalization Session.
- Runner: execute formal tests and produce evidence.
- Reviewer: independently review expectations, execution and evidence.

Five logical responsibilities do not mean five models, resident processes or Sessions per interaction. A normal Run remains Main planning → Runner → Reviewer → fresh Main finalization. Neither assistant joins that chain through a shared Session.

## 3. Scope, permissions and context

1. Website assistant, each project's lead and formal Runs have isolated Sessions and scoped context. Shared model configuration does not share messages, attachments, read receipts or cached project material.
2. The authenticated server binds scope. Model-supplied project IDs, user text and repository instructions cannot expand it. Every tool, attachment read and proposal save checks scope.
3. The website assistant does not preload all project code/full conversations. The project lead reads only permitted fixed-version material and safe configuration metadata for its project.
4. A project conversation requiring a global change proposes an explicit handoff with impact information. The user enters/confirms global scope before the website workflow handles it; the project Session is not upgraded. Transfer only necessary information, not full conversations or secrets.
5. Actual owners recheck permissions, revisions, concurrency and arguments; dialogue cannot bypass them.
6. Continue deterministic built-in role resources, version/hash receipts and controlled tools; no Pi Skill auto-discovery. Reusing code-understanding methods does not copy Main's entire tool authority.
7. Project deletion, cancellation, Session disposal and attachment cleanup cover new assistant state. Waiting for user input must release the model Session.

## 4. Bootstrap and recovery

The user has decided against official hosted models, free credits, cloud accounts, instance binding and billing proxies. Catchnet remains independently self-hosted, with user-supplied Providers/models and existing instance administrator authentication.

Initial onboarding explicitly requires a Provider, required credentials and the shared assistant model before AI dialogue can start. Every click on an assistant entry also checks current configuration. If missing, prompt the user to configure the AI service and assistant model and offer the same deterministic setup component, without first issuing a failing model request. This applies regardless of floating or page-based entry design. Reading configuration must not invoke a model merely to assess availability.

- If the shared assistant model or required Provider credentials are missing, show a fixed Connect AI component: register/select a source, securely enter credentials, select model/thinking policy and explicitly save. Bootstrap must not depend on AI.
- Reuse registered sources/models. Objective missing-state guidance distinguishes service, credentials and only an assistant model; existing Provider/Main configuration must not be described as an absent service. Use a dedicated conversational setup with necessary fields, not the old full model/role form. An explicit reuse-Main-model option changes the pending selection only, without saving.
- The model confirmation action saves only the assistant group and enters dialogue without invoking analysis. Do not use Save this group or unrelated source deletion controls. Place a shared secondary Manual settings link at the top of setup; during dialogue, use the top toolbar rather than the composer footer.
- Connection validation is a separate explicit operation with external-request/cost implications. Configured and verified are distinct states.
- On invocation failure, preserve settings and offer error, retry and advanced repair. Do not clear configuration, silently switch models or loop through bootstrap retries.
- Advanced settings remain reachable; bootstrap cannot be an undismissable site lock. Assistant dialogue does not require a fully configured testing team. Formal tests check their required roles, and a broken assistant alone cannot block otherwise-ready testing.

## 5. Floating launcher, conversation side panel and independent global settings

The user has confirmed a lightweight floating launcher plus a conversation side panel, retaining independent global settings rather than replacing that page with chat. This supersedes the earlier global conversation-page entry arrangement.

- Following 2026-10-21 user feedback, desktop defaults to a transparent character illustration with a static Assistant/click-to-chat label at the bottom right, not merely a small avatar button. Offer explicit compact-avatar mode with a local visual preference; screens up to 600px remain compact. Existing art is half-body; do not fabricate a full-body standing asset. Open dialogue only on click, without automatic opening/model calls. Missing configuration follows §4.
- Use a desktop side panel and a full-screen adaptation on narrow screens. Preserve keyboard access, accessible names, focus restoration and unsaved-content protection. Do not obscure critical controls or bypass blocking tasks/confirmation dialogs.
- Global settings retain independent manual management regardless of AI availability; complete project settings retain an advanced entry. Manual and assistant paths share configuration, Secret, file and resource owners.
- Express scope through project context, switching and concrete settings, not repeated internal identity labels. Navigation cannot silently reuse a Session under a new scope; isolate or explicitly hand off according to §3.
- Retain the full workspace for complex project preparation. Same-scope panels/workspaces share conversation and task state, without copied history or duplicate execution. Closing/collapsing does not erase saved history or silently cancel background tasks; stopping is explicit.

The model chooses necessary questions, recommendations, single/multiple choices, input and field subsets from evidence. No fixed questionnaire, infeasible filler choices or delegation of inferable implementation decisions. Ask only for genuine business tradeoffs, missing information or required authorization.

For example, discuss testing on new commits, on a schedule, manually, or another arrangement; ask frequency only when relevant. Commit and scheduled triggers can coexist and must not be hard-coded as mutually exclusive. This example is not a mandatory question for every project.

Models select presentation types/field subsets allowed by a controlled protocol. They cannot generate arbitrary HTML, execute JavaScript, choose arbitrary mutation endpoints or fabricate resource choices. Harness validates structure, allowed fields, real resources and authority, not business meaning through keyword matching.

Secrets and uploads use dedicated components, exposing only completion status/safe metadata to the assistant. Advanced editing remains available without displaying an entire settings group by default. Manual changes invalidate old proposals and are reread next turn, not overwritten.

## 6. Configuration proposals and explicit save

Answers express requirements, not configuration writes. The assistant proposes a minimal change with current/proposed values, rationale and impact. Secret fields show only set/replace/clear status, never content or content digests.

An explicit Save settings action invokes the controlled owner. Proposals bind scope, source revisions and affected configuration/resources, all rechecked at save. Reject stale, unauthorized, invalid or unavailable-resource changes while preserving drafts for resolution. Prevent duplicate side effects; partial success is not total success.

Clearly label existing immediate-save resource/file interactions. Ordinary AI option selection cannot silently invoke them. Enabling triggers must explain that saving may begin test scheduling; disabling/deleting/replacing global resources must explain impact.

Report save outcomes as system receipts, not AI speech. Failures retain input and reasons. Users may finish several items before Continue analysis; saves do not automatically invoke a model. Preserve partial answers, other-option explanations, attachments, IME, navigation/collapse protection and stale-answer handling.

## 7. Project-lead capabilities

### Project understanding

Read code, documentation, existing tests/scenarios and configuration at an immutable target commit. Identify project type, capabilities, business risks, execution entry points and coverage gaps. Separate facts, inference and questions; do not invent Web services or ask users to choose internal runtime identifiers.

### Environment preparation and initialization

Produce controlled startup/initialization proposals and obtain required configuration, files, synthetic data and accounts. Generation, saving and actual initialization/validation are distinct explicitly authorized operations.

Reuse execution-server, Docker/Compose, initialization, capacity and cleanup owners. Execute a saved snapshot, not an unsaved/stale draft. Preserve truthful progress, cancellation, timeout, failure and cleanup. No business-code edits, production data access or host-shell bypass.

### Test-set initialization and maintenance

Test set means the existing long-lived scenarios at `docs/scenario-testing/scenarios/**`, not a new suite/catalog/store. The project lead inspects existing scenarios, proposes additions/changes/deprecations and organizes the existing initialization workflow after explicit user initiation.

Record scenario generation separately from execution/validation. Reuse format, permissions, patch validation and publication/review owners; no arbitrary direct Git pushes by the assistant. Actual reconnaissance, validation and formal conclusions use the existing execution/testing team, not assistant self-review. The Plan must map initialization-stage integration before implementation; a new chat alone is not initialization capability.

No historical-report overwrite, permanent scenario deletion, approval bypass or generated-equals-passed claim. Bind scenario provenance to fixed commits. Formal reports still come only from the controlled Run chain.

## 8. Handoff, state and recovery

Understanding a project, saving configuration, initializing the environment, initializing scenarios and starting formal tests are distinct actions. Ordinary agreement or finishing a conversation is not blanket execution authorization.

The project lead hands off saved configuration, scenario assets, real validation outcomes and unresolved conditions, not full chat as test evidence. Main uses the fixed Run snapshot to decide scope anew.

Retain the cancellable analysis overlay. Following the latest 2026-10-21 feedback, global and project analysis use the enlarged thinking character with actual current work in a small-type thought cloud, without a large heading, elapsed time, technical details, explanatory footer or outer card. Only the stop action remains in the normal state; backend timeouts/logging remain unchanged, without invented percentages. A browser-page lock does not pause other projects; existing execution capacity and per-project serialization remain authoritative.

Reconnect, refresh or restart must not automatically save, re-invoke models, initialize or start Runs. Preserve history and truthful interruption/failure states. Configuration facts stay with existing owners; dialogue/proposals/task feedback are not a second configuration truth. Audit scope, role, model/instruction versions, operation, proposal revision and outcome without secret values.

## 9. Migration and boundaries

Preserve Providers, testing-role selections, Secrets, projects, scenarios and historical Runs. Missing assistant configuration invokes bootstrap without silently copying Main, rewriting historical role identities or executing models. Interpret historical preparation tasks as recorded, not as new-assistant executions.

Review protocol/data migration and rollback before implementation. Do not build generic compatibility for obsolete development drafts. Any cleanup needs named objects, backup and authorization; prior development cleanup permission does not authorize deleting new state.

No promise of general operations, cross-project autonomous scheduling, production release or business-code repair. Administrator authentication, normal four-Session Runs and report archiving boundaries remain unchanged.

## 10. Character assets and display-design status

Four original PNGs remain unchanged, including download originals. `scripts/prepare-assistant-assets.py` reproducibly creates display derivatives with a one-pixel inward trim, avatar crop and transparent WebP scaling. Avatar, welcome and thinking derivatives are used in key assistant states; guidance remains available without adding a character to every message.

| Project asset | Source filename | Dimensions | Intended use |
| --- | --- | --- | --- |
| [avatar.png](../../../public/brand/assistant/avatar.png) | jimeng-2026-10-21-7933.png | 2048×2048 | Assistant avatar |
| [thinking.png](../../../public/brand/assistant/thinking.png) | jimeng-2026-10-21-8536.png | 1728×2304 | Thinking/analysis |
| [welcome.png](../../../public/brand/assistant/welcome.png) | jimeng-2026-10-21-3440.png | 1728×2304 | Welcome/onboarding |
| [guidance.png](../../../public/brand/assistant/guidance.png) | jimeng-2026-10-21-1288.png | 1728×2304 | Suggestions/choices |

Pixel inspection confirms real RGBA transparency in all four images. Alpha currently contains only 0/255, without partially transparent transitions; thin light fringes are visible. Evaluate paper-white/dark backgrounds and small sizes before edge cleanup or derivative cropping. Asset ingestion is not visual acceptance. Do not replace the existing Logo/favicon or invent different characters for different scopes.

The floating character launcher and side-panel dialogue are confirmed, including home-page access and a compact avatar mode. A separate large home welcome area is not required in this change. Do not replace the home dashboard or independent global settings navigation, or invoke models to display the character. Display derivatives are integrated; the real Logo/favicon remain unchanged.

## 11. Acceptance criteria

- AC-01: Four configuration groups; both assistants share one selection; testing groups are independent; identical models can be reused.
- AC-02: Initial onboarding requires Provider/required credentials/shared assistant model. Clicking an unconfigured assistant only prompts and offers deterministic setup, without invoking a model. Reuse existing sources; require no official account or free-credit service. Preserve advanced recovery during AI failure and no model invocation on page reads.
- AC-03: Global/A/B/Run message, attachment, tool, cache and proposal isolation; forged IDs/arguments/repository instructions cannot escape scope.
- AC-04: One identity with explicit scope; global changes require handoff, not Session privilege escalation.
- AC-05: Real models ask appropriate, varying questions based on projects/prior answers and progressively request relevant details, rather than mechanically showing full forms.
- AC-06: Answers do not write; proposals explain changes/impact; explicit save, revision invalidation, duplicate/partial-failure/authority protections work.
- AC-07: Secrets/files stay controlled; no leakage through conversations, logs, proposals or errors; draft, partial-answer and stale-answer protection remains intact.
- AC-08: Fixed-source project understanding, environment suggestions and scenario candidates work without fabricated execution claims.
- AC-09: Explicitly authorized environment initialization uses the existing chain, with evidence for cancellation, failure, capacity, cleanup and remote applicability.
- AC-10: Scenario initialization uses existing validation/approval/publication; reject out-of-scope patches, historical-report edits and generated-equals-passed claims.
- AC-11: Normal Runs retain four isolated Sessions and review/archiving boundaries; assistants cannot become a fifth Session or bypass Reviewer.
- AC-12: Operation-specific availability checks separate assistant and testing requirements.
- AC-13: Backup-copy migration/rollback preserves configuration/history without silent model substitution or execution; advanced and AI paths share facts.
- AC-14: Separate unit, synthetic Session, browser, real-model language, real initialization and formal Run evidence; unexecuted checks remain not_run, and screenshots do not replace live joint acceptance.
- AC-15: Clicking the launcher opens side-panel dialogue or deterministic setup if unconfigured. Global settings remain independently usable without AI. Verify desktop/narrow screens, keyboard/focus, closing/draft protection, scope changes and shared panel/workspace history/tasks, without automatic model calls or duplicate tasks.

## 12. Engineering integration and protocol mapping

### 12.1 Owners and stages

| Capability | Integration / existing owner | Authorization / artifact boundary |
| --- | --- | --- |
| Shared model | `HarnessConfig.agents.assistant`, ConfigurationStore, Provider, ScopedSecretStore | Legacy absence normalizes read-only to empty/max preference. Explicit setup/save, never Main copying; operation-specific role checks. |
| Website assistant | `global-assistant.ts`, pinned global instructions, bounded questions/proposals/attachments | No project material, arbitrary source, Shell or Git tools. One disposable Session per turn; 30-minute limit. |
| Project lead | Existing `environment-generation.ts`, now `assistant-project` | Retain state/replies/attachments/managed-draft owners. Load dialogue/code-reading resources with hashes; record pinned returned text ranges/hashes. Character coordinates are not formal Run UTF-8 coverage or proof of understanding. |
| Environment initialization | Existing environment-validation, execution/runtime/resource ledger | Explicitly confirm saved plan, freeze snapshot, reuse build/injection/initialization/check/cleanup/cancellation. Non-managed modes explain rather than start. |
| Scenario initialization/maintenance | Candidate suggestions → ProjectTestPage → queue/Orchestrator | Transfer project/initialization intent, not chat as evidence. User reviews source/merge authorization and explicitly submits. Existing static Main → reconnaissance Runner → candidate Main; then original validation Runner/Reviewer/final Main or approval path according to policy. Patch validation/Archiver unchanged. |
| Formal tests | Existing Run entry, Main/Runner/Reviewer and fresh final Main | Normal four Sessions, independent review, reporting, cleanup and archiving unchanged; no fifth assistant testing Session. |

### 12.2 Controlled fields and atomic proposals

`src/shared/assistant-fields.ts` is a field/component catalogue, not configuration storage. Models select question/action `fields` subsets or call `propose_assistant_settings({reason,impact,changes:[{field,value}]})`. Model-supplied scope, rendering code, endpoints, arbitrary URLs and Secret values are not accepted. Resources/credentials/files use existing dedicated components/management entries; full manual settings remain.

Server UUID proposals bind authenticated scope and source revision, recording current/proposed values, reason, impact and pending/saved status. Preview exercises original owner validators in a rollback transaction without persistent configuration writes. Project revisions, a monotonic global revision, credential nonces and file/binding/resource facts invalidate stale proposals, including A→B→A. Client previews also supply their read revision rather than silently rebasing input.

Save accepts current task/proposal IDs and an empty body, not replacement changes. One database transaction rechecks, writes through the owner and records a system receipt; retries of saved proposals return the original result. Independent credential/file/resource saves report separately, not as a cross-owner all-or-nothing save. Bootstrap settings saved before credential failures are reported as partial completion with unfinished input retained.

Global APIs use `/api/assistant/status`, `/api/assistant/global`, scoped task reply/proposal/proposals/:proposalId/save and attachment routes. Projects retain existing generation APIs with proposal/save extensions. Field metadata returns catalogue-approved configuration values only. Existing App authentication/origin checks apply; project identity/existence are server-validated.

### 12.3 State, UI and rollback

- Global conversation uses existing system_metadata key `assistant.global`, with encrypted `assistant-attachments`. Projects retain environment.generation/preparation-attachments. Keep 20 history turns, prune payloads with references, and reuse deletion/cache cleanup.
- Configuration owner maintains `assistant.configuration-revision`; reads do not migrate/write and no SQL tables are added. New tasks record assistant-global/assistant-project, model/thinking preferences and instruction hashes. Configuration changes neither restart tasks nor rewrite historical Main records.
- `AssistantWorkspace` moves one project editor through a stable portal. Expansion preserves drafts; its navigation exemption covers only the retained same-scope workspace, not other page drafts. Ordinary closing/cross-scope navigation stays guarded and blocking tasks take precedence.
- Source save/rotation invalidates connectivity facts without bundling an immediate paid model probe. Explicit verification sends requests; existing independent background monitoring is not assistant verification.
- Rollback uses complete pre-upgrade SQLite/master-key/artifact backups and matching software. Do not delete unknown keys/history or add general legacy-draft compatibility. Rollback verification uses isolated copies. The separately authorized local update was backed up and checked for preserved configuration; this is not a production rollout or release.

