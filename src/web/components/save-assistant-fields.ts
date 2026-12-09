import type { AssistantChange, AssistantProposal } from '../../shared/assistant-fields';
import { displayUserTerms } from '../../shared/assistant-presentation';
import { requestJson } from '../api';
import type { ConfirmOptions } from './AppDialogProvider';

export const ASSISTANT_OSS_CREDENTIAL_FIELDS = [
  { key: 'ossAccessKeyId', label: '对象存储 Access Key ID' },
  { key: 'ossAccessKeySecret', label: '对象存储 Access Key Secret' },
] as const;

/** Only fixed Secret Store routes. Never include these values in a proposal or model message. */
export async function saveAssistantOssCredentials(
  values: Readonly<Record<string, string>>,
  onSaved: (key: string) => void,
  request: typeof requestJson = requestJson,
) {
  for (const { key } of ASSISTANT_OSS_CREDENTIAL_FIELDS) {
    if (!values[key]) continue;
    await request(`/api/deployment/secrets/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value: values[key] }),
    });
    onSaved(key);
  }
}

export type PreparedAssistantFieldSave = {
  endpoint: string;
  revision: string;
  changes: AssistantChange[];
  proposal: AssistantProposal;
};

/** One user save action; retain the existing authoritative validation and idempotent commit. */
export async function saveAssistantFields(
  endpoint: string,
  revision: string,
  changes: AssistantChange[],
  confirm: (options: ConfirmOptions) => Promise<boolean>,
  options: {
    pending?: PreparedAssistantFieldSave | null;
    onPrepared: (value: PreparedAssistantFieldSave) => void;
    request?: typeof requestJson;
  },
): Promise<AssistantProposal | null> {
  const request = options.request ?? requestJson;
  let prepared = options.pending;
  if (
    !prepared ||
    prepared.endpoint !== endpoint ||
    prepared.revision !== revision ||
    JSON.stringify(prepared.changes) !== JSON.stringify(changes)
  ) {
    const result = await request<{ task: { proposal: AssistantProposal } }>(
      `${endpoint}/proposal`,
      {
        method: 'POST',
        body: JSON.stringify({ revision, proposal: { reason: '保存你填写的设置。', changes } }),
      },
    );
    prepared = {
      endpoint,
      revision,
      changes: structuredClone(changes),
      proposal: result.task.proposal,
    };
    options.onPrepared(prepared);
  }
  const proposal = prepared.proposal;
  const warnings = proposal.warnings ?? (proposal.impact ? [proposal.impact] : []);
  if (
    warnings.length &&
    !(await confirm({
      title: '保存这些设置？',
      message: warnings.map((warning) => displayUserTerms(warning)).join('\n\n'),
      confirmLabel: '保存设置',
    }))
  )
    return null;
  const result = await request<{ task: { proposal: AssistantProposal } }>(
    `${endpoint}/proposals/${encodeURIComponent(proposal.id)}/save`,
    { method: 'POST', body: '{}' },
  );
  if (result.task?.proposal?.id !== proposal.id || result.task.proposal.status !== 'saved')
    throw new Error('无法确认保存结果，输入已保留，请重试');
  return result.task.proposal;
}
