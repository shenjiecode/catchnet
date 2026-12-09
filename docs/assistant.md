# Catchnet Assistant

[中文](assistant.zh.md) · [Home](../README.md)

> Development-worktree feature, not released. This change's real-model language, remote initialization and formal joint Run checks remain `not_run`. See the [implementation plan](changes/catchnet-unified-assistant/plan.md) for layered evidence.

## Connect your AI

Use the home-page Connect AI service action or the floating character. Existing services only prompt for missing credentials or an assistant model, without repeat registration. Dedicated conversational setup does not embed the complete model/role settings page or call a model.

Reuse an existing source or register a Provider and securely enter its API Key. Save explicitly. Connection verification sends a probe and may incur charges; saving is not verification. Confirm the assistant model to save only that selection and enter dialogue without starting analysis. Explicitly reusing Main's model is optional. The highest supported thinking level is recommended, with More options available. Manual settings is a secondary top link; the testing team can be configured later.

There are four configuration groups: Assistant, Main, Runner and Reviewer. The two assistant scopes share the assistant selection, not conversations or authority. Groups may explicitly reuse the same underlying model. No official cloud account, hosted model or free-credit service is involved; Main is never silently borrowed.

## Panel and scope

- Desktop defaults to a transparent half-body character, explicitly collapsible to a compact avatar; phones remain compact. Clicking the character/label opens dialogue. Wide screens show a side panel; narrow screens use a full-screen panel. Closing preserves sent history and does not cancel background tasks. Unsent content has leave protection.
- Home/global pages use Global scope; project pages identify the current project. Navigation cannot silently reinterpret an old conversation as another project's context.
- Complex project preparation can expand to the full workspace. Panel and workspace use one editor instance, history and task, preserving drafts/attachments rather than starting another analysis.
- Project-to-global work requires an explicit handoff. Project code, attachments and the complete conversation are not copied, and project Sessions do not gain global tools.

## Suggestions, saves and execution

The assistant selects necessary business questions, options and controlled field subsets from facts rather than defaulting to whole settings forms. Bottom Send combines answers, text and reference attachments, including partial answers. Failed sends retain input. Other requires an explanation; stale answers must be explicitly cleared.

Settings proposals show current/proposed values, reason and impact. Requested fields produce a preview before an explicit Save settings action. Answers, previews and continued dialogue do not write configuration. Manual changes and credential/file/resource revisions invalidate old proposals. Duplicate saves do not reapply changes. Save receipts are system records, not AI verification claims.

Credentials, files and connections retain dedicated controlled components/management entries. Do not put them into chat or reference attachments. Individual credential/resource saves confirm only that operation, not complete configuration or connectivity. Saving enabled commit/scheduled triggers may cause the existing scheduler to arrange tests; review that impact first.

Continue analysis is explicit and reads newly saved facts. Saving each item does not automatically invoke a model. Analysis shows real events, elapsed time and cancellation, not invented percentages or remaining time.

## Project initialization

- **Environment:** save the applicable plan first, then explicitly initialize/validate. Reuse existing servers, Docker/Compose, file injection, capacity and cleanup. Downloads, account/data preparation and external services can have real side effects. Preparation checks are not business-test passes.
- **Long-lived scenarios:** the assistant reads pinned source/scenarios and suggests candidates. Prepare scenario initialization request opens the existing test-request page with initialization selected. Review source/merge authorization and explicitly submit there. Chat does not directly execute or push Git.
- Initialization retains existing static Main, reconnaissance Runner, candidate Main, required validation, Reviewer, finalization/archiving and approval policy. Normal Runs still use four isolated Sessions. Design, generation, execution and passed outcomes remain distinct.

Independent global settings and advanced project settings remain available when AI fails. A broken assistant alone does not block otherwise-ready formal tests. Refresh, reconnect and restart do not automatically save, reinvoke models or initialize. Restart interruptions remain visible.

## Upgrade and operation

No SQL tables or destructive cleanup are added, so there is no new offline schema-upgrade command. Legacy configuration reads yield an empty assistant selection, never an implicit copy of Main. Old preparation records retain original provenance; new tasks record scoped assistant roles and instruction hashes. Project preparation retains `environment.generation`; global conversation uses `system_metadata` key `assistant.global`, not a second configuration store.

Before deployment, check activity and back up database, master key and Run artifacts according to the [operations guide](operations.md). Roll back with matching software and the complete pre-upgrade backup, not a claim of legacy support for new assistant history. Preserve existing volumes/history. Page/configuration reads do not probe models; existing independent background dependency monitoring is not assistant connection verification.
