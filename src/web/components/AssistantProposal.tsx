import { useState } from 'react';
import {
  ASSISTANT_VALUE_LABELS,
  assistantFields,
  type AssistantProposal as Proposal,
} from '../../shared/assistant-fields';
import {
  displayUserTerms,
  groupAssistantChanges,
  type AssistantChangeGroup,
} from '../../shared/assistant-presentation';
import { MarkdownView } from './MarkdownView';
import { requestJson, toUserMessage } from '../api';
import { Button } from './Button';
import { useAppMessage } from './AppMessageProvider';
import { useAppDialog } from './AppDialogProvider';

export function AssistantProposal({
  proposal,
  endpoint,
  stale,
  readOnly = false,
  precedingText,
  onSaved,
  onReanalyze,
  onContinue,
  continueLabel = '继续配置',
  reanalyzeDisabled = false,
}: {
  proposal: Proposal;
  endpoint?: string;
  stale?: boolean;
  readOnly?: boolean;
  precedingText?: string;
  onSaved?: () => void;
  onReanalyze?: () => void;
  onContinue?: () => void;
  continueLabel?: string;
  reanalyzeDisabled?: boolean;
}) {
  const notify = useAppMessage(),
    dialog = useAppDialog();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const saved = proposal.status === 'saved';
  async function save() {
    if (!endpoint || busy || saved || stale) return;
    const warnings = proposal.warnings ?? (proposal.impact ? [proposal.impact] : []);
    if (
      warnings.length > 0 &&
      !(await dialog.confirm({
        title: '保存这些设置？',
        message: warnings.map((warning) => displayUserTerms(warning)).join('\n\n'),
        confirmLabel: '保存设置',
      }))
    )
      return;
    setBusy(true);
    setError('');
    try {
      await requestJson(endpoint, { method: 'POST', body: '{}' });
      notify.success('设置已保存');
      window.dispatchEvent(
        new CustomEvent('catchnet:configuration-changed', { detail: proposal.scope }),
      );
      onSaved?.();
    } catch (cause) {
      const message = toUserMessage(cause, '保存失败，请重试');
      setError(message);
      notify.error(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="assistant-proposal" aria-label={saved ? '已保存的设置' : '待保存的设置'}>
      <h4 role={saved ? 'status' : undefined}>{saved ? '已保存设置' : '待保存设置'}</h4>
      {proposal.reason.trim() !== precedingText?.trim() && (
        <MarkdownView content={proposal.reason} label="修改理由" userTerms />
      )}
      <dl>
        {groupAssistantChanges(proposal.changes).map((group) => (
          <div key={group.key}>
            <dt>
              {group.role
                ? group.label
                : (assistantFields(proposal.scope)[group.key]?.label ?? group.label)}
            </dt>
            <dd>
              <span>{formatGroup(group, 'current')}</span>
              <span aria-label="建议改为"> → </span>
              <strong>{formatGroup(group, 'value')}</strong>
            </dd>
          </div>
        ))}
      </dl>
      {!saved && !readOnly && (proposal.warnings?.length ?? 0) > 0 && (
        <ul aria-label="保存前须知">
          {proposal.warnings!.map((warning, index) => (
            <li key={index}>{displayUserTerms(warning)}</li>
          ))}
        </ul>
      )}
      {readOnly && !saved && <p>历史设置，仅供查看。</p>}
      {!readOnly && (!saved || onReanalyze || onContinue) && (
        <>
          {stale && !saved && <p role="status">旧方案已失效，请重新分析。</p>}
          <div className="assistant-proposal-actions">
            {saved && onContinue && (
              <Button
                type="button"
                variant="primary"
                disabled={busy || reanalyzeDisabled}
                onClick={onContinue}
              >
                {continueLabel}
              </Button>
            )}
            {!saved && (!stale || !onReanalyze) && (
              <Button
                type="button"
                variant="primary"
                disabled={busy || stale || reanalyzeDisabled}
                onClick={() => void save()}
              >
                {busy ? '保存中…' : '保存设置'}
              </Button>
            )}
            {onReanalyze && (
              <Button
                type="button"
                variant={stale && !saved ? 'primary' : 'secondary'}
                disabled={busy || reanalyzeDisabled}
                onClick={onReanalyze}
              >
                {saved ? '调整配置' : '重新分析'}
              </Button>
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <details className="assistant-source-details">
        <summary>说明与技术信息</summary>
        {(saved || readOnly) &&
          proposal.warnings?.map((warning, index) => (
            <p key={index}>{displayUserTerms(warning)}</p>
          ))}
        {proposal.receipt && <p>操作记录：{proposal.receipt}</p>}
        {proposal.impact && <MarkdownView content={proposal.impact} label="补充说明" userTerms />}
        {proposal.changes.map((c) => (
          <p key={c.field}>
            <code>{c.field}</code>：
            <code>
              {String(c.current ?? '未设置')} → {String(c.value)}
            </code>
          </p>
        ))}
      </details>
    </section>
  );
}
const THINKING_LABELS: Record<string, string> = {
  off: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
};
function formatGroup(group: AssistantChangeGroup, side: 'current' | 'value'): string {
  if (
    side === 'current' &&
    group.role &&
    group.changes.some((c) => c.field.endsWith('.model') && !c.current)
  )
    return '未配置';
  const order = ['providerSourceId', 'model', 'thinking'];
  const changes = group.role
    ? [...group.changes].sort(
        (a, b) =>
          order.indexOf(a.field.split('.').at(-1)!) - order.indexOf(b.field.split('.').at(-1)!),
      )
    : group.changes;
  const values = changes.map((change) => {
    const value = change[side];
    const text =
      (side === 'current' ? change.currentLabel : change.valueLabel) ?? format(value, change.field);
    return group.role && change.field.endsWith('.thinking')
      ? `思考：${THINKING_LABELS[String(value)] ?? text}`
      : text;
  });
  return values
    .filter((value, index) => value !== '未设置' || values.indexOf(value) === index)
    .join(' · ');
}
function format(value: unknown, field: string) {
  if (field.endsWith('.providerSourceId') && value) return '已选模型服务';
  if (typeof value === 'string' && ASSISTANT_VALUE_LABELS[field]?.[value])
    return ASSISTANT_VALUE_LABELS[field][value];
  return value === null || value === undefined || value === ''
    ? '未设置'
    : typeof value === 'boolean'
      ? value
        ? '开启'
        : '关闭'
      : Array.isArray(value)
        ? value.join('、') || '无'
        : String(value);
}
