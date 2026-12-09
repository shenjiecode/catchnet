# Unified Catchnet Assistant and AI-First Guidance

[中文](intent.zh.md) · [Specification](spec.md) · [Plan](plan.md)

- Date: 2026-10-16
- Status: requirements captured from the user discussion; not implementation or release authorization.

## Problem

The preparation workspace already supports dialogue, business questions and inline settings. However, embedding an entire settings group still makes users interpret implementation details. For example, a recommendation about automatic testing opens both commit-trigger and scheduled-trigger panels without narrowing the decision.

Global settings remain form-first. Project preparation borrows the testing Main configuration, mixing assistant, preparation and testing responsibilities. Exposing a separate model setting for every internal responsibility would instead suggest that users need five different models.

## Desired outcomes

1. An accessible assistant conversation guides global and project preparation, while global settings remain an independent manual administration page. The model chooses necessary questions, options, order and components from evidence, rather than handing users a complete settings page.
2. Complete manual advanced settings remain available and share the same configuration facts; manual changes cannot be silently overwritten.
3. One public Catchnet Assistant identity and one assistant model configuration, with an explicit global/current-project scope.
4. Separate internal website assistant, project lead and testing-team responsibilities. Future assistance beyond configuration is possible, but general operations automation is not promised in this change.
5. The project lead can understand projects, prepare and initialize environments, and initialize/maintain long-lived test scenarios—not merely answer configuration questions.
6. A deterministic bootstrap works without AI; advanced recovery remains available when AI fails.
7. Users can distinguish suggestions, saved changes, execution and genuinely verified outcomes.

## Impact

Assistant entry points and identity, global/project settings, model configuration, role instructions and tools, configuration proposals, environment/scenario initialization, history and task recovery. Testing planning, execution, independent review and finalization must retain clear boundaries.

## Constraints

- Shared identity and model configuration do not imply shared permissions, sessions or project context.
- Roles need not use different underlying models; Provider registrations and credentials are not duplicated.
- Secrets and file contents retain controlled input/storage boundaries rather than becoming chat material.
- Answering questions is not authorization to save, enable automatic testing, initialize or start formal tests.
- Reuse execution, Git publication, scenario and Secret owners; do not add bypass paths.
- Preserve existing configuration, history and assets. These documents do not authorize data deletion, target-repository changes or live model execution.

## Non-goals

Arbitrary generated UI/code/API calls or host shell; five independent Providers/models/resident processes; new tenancy/authorization platforms; production deployment; automatic business-code repair; rewriting historical reports; equating generated scenarios or a running environment with passed tests.

## Items to refine

The product direction is settled. Before implementation, map existing initialization stages to the project-lead responsibilities and design the controlled proposal protocol, migration and rollback. The Plan tracks this work; it is not completed design or acceptance evidence.
