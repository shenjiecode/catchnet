import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type {
  PreparationAttachment,
  PreparationAttachmentInput,
} from '../../shared/preparation-attachments';
import { GLOBAL_ASSISTANT_ID } from '../../shared/assistant';
import type { AssistantProposal as Proposal } from '../../shared/assistant-fields';
import {
  PREPARATION_PROGRESS_LABELS,
  type PreparationQuestion,
  type PreparationAnswer,
  type PreparationExchange,
  type PreparationProgressStage,
} from '../../shared/preparation-dialogue';
import { ApiError, requestJson, toUserMessage } from '../api';
import { useNavigationBlocker } from '../app/navigation';
import { PreparationQuestions, type PreparationAnswerDraft } from './PreparationQuestions';
import { displayUserTerms } from '../../shared/assistant-presentation';
import { PreparationMessage } from './PreparationMessage';
import { PreparationComposer } from './PreparationComposer';
import { BusyOverlay } from './BusyOverlay';
import { AssistantProposal } from './AssistantProposal';
import { AssistantFields } from './AssistantFields';
import { Button } from './Button';
import { useAppMessage } from './AppMessageProvider';
import { useAppDialog } from './AppDialogProvider';

type Task = {
  id: string;
  status: 'running' | 'completed' | 'needs_input' | 'failed' | 'cancelled';
  startedAt: string;
  activity: string;
  progressStage?: PreparationProgressStage;
  model: string;
  thinking?: string;
  summary?: string;
  error?: string;
  stale?: boolean;
  requirements?: string;
  attachments?: PreparationAttachment[];
  questions?: PreparationQuestion[];
  conversation?: PreparationExchange[];
  proposal?: Proposal;
};
const endpoint = '/api/assistant/global';
const GLOBAL_PROGRESS_LABELS = {
  ...PREPARATION_PROGRESS_LABELS,
  reading: '正在读取罗网设置',
  understanding: '正在分析当前问题和已有设置',
};
export function GlobalAssistantChat() {
  const notify = useAppMessage(),
    dialog = useAppDialog();
  const [task, setTask] = useState<Task | null>(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [starting, setStarting] = useState(false),
    [stopping, setStopping] = useState(false),
    [error, setError] = useState(''),
    [outage, setOutage] = useState(false),
    [configurationBusy, setConfigurationBusy] = useState(false);
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(() => new Set());
  const [text, setText] = useState(''),
    [attachments, setAttachments] = useState<PreparationAttachmentInput[]>([]),
    [reply, setReply] = useState<{
      taskId: string | null;
      answers: Record<string, PreparationAnswerDraft>;
    }>({ taskId: null, answers: {} });
  const stream = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  const working = task?.status === 'running',
    selected = Object.values(reply.answers).filter(
      (a) => a.other || a.values?.length || a.text?.trim() || typeof a.confirmed === 'boolean',
    ),
    obsolete = selected.length > 0 && (task?.id !== reply.taskId || Boolean(task.stale));
  const reload = useCallback(async () => {
    const response = await requestJson<{ task: Task | null }>(endpoint);
    setTask(response.task);
    return response.task;
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void requestJson<{ task: Task | null }>(endpoint, { signal: controller.signal })
      .then((r) => setTask(r.task))
      .catch((c) => {
        if (!controller.signal.aborted) setError(toUserMessage(c, '读取对话失败'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const changed = () => {
      if (!working && !busy) void reload().catch(() => undefined);
    };
    window.addEventListener('catchnet:configuration-changed', changed);
    return () => window.removeEventListener('catchnet:configuration-changed', changed);
  }, [working, busy, reload]);
  useEffect(() => {
    const node = stream.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [task?.id, task?.status, task?.summary]);
  useEffect(() => {
    if (!working) return;
    let cancelled = false,
      fetching = false;
    const timer = setInterval(() => {
      if (fetching) return;
      fetching = true;
      void requestJson<{ task: Task | null }>(endpoint)
        .then((r) => {
          if (cancelled) return;
          setTask(r.task);
          setOutage(false);
          if (r.task?.status !== 'running') {
            setStopping(false);
            if (r.task?.error) notify.error(r.task.error);
            else
              notify.info(
                r.task?.status === 'needs_input' ? '有信息需要你补充' : '助手已整理本轮建议',
              );
          }
        })
        .catch(() => {
          if (!cancelled) setOutage(true);
        })
        .finally(() => {
          fetching = false;
        });
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [working, notify]);
  useNavigationBlocker(
    busy || working
      ? () => false
      : text.trim() || attachments.length || selected.length
        ? () => ({
            title: '离开助手对话？',
            message: '未发送的回答、文字和附件将丢失，已发送历史保留。',
            confirmLabel: '离开',
            cancelLabel: '继续编辑',
            danger: true,
          })
        : null,
  );
  async function send(fallback = '') {
    if (busy || working || loading || configurationBusy) return;
    if (dirtyFields.size) {
      notify.info('配置表单还有未保存输入，请先保存；消息和附件会保留。');
      return;
    }
    if (obsolete) {
      notify.error('未发送的回答已过期，请先明确清除；消息和附件会保留');
      return;
    }
    if (selected.some((a) => a.other && !a.text?.trim())) {
      notify.error('已选择“其他”的问题需要填写具体说明；回答和消息尚未发送。');
      return;
    }
    if (task && !selected.length && !text.trim() && !attachments.length && !fallback) {
      notify.error('请选择回答、输入消息或添加附件后再发送');
      return;
    }
    const answers: PreparationAnswer[] = selected.map(({ other, ...a }) =>
      other ? { questionId: a.questionId, text: a.text } : a,
    );
    const replying = task?.status === 'needs_input' && !task.stale;
    setStarting(true);
    setBusy(true);
    setError('');
    follow.current = true;
    try {
      const response = await requestJson<{ task: Task }>(
        replying ? `${endpoint}/${task.id}/reply` : endpoint,
        {
          method: 'POST',
          body: JSON.stringify({
            requirements:
              text.trim() || fallback || (!task ? '请帮我检查罗网设置，并提出下一步建议。' : ''),
            attachments,
            ...(replying ? { answers } : {}),
          }),
        },
      );
      setTask(response.task);
      setText('');
      setAttachments([]);
      setReply({ taskId: null, answers: {} });
      notify.info('助手分析已开始');
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'PREPARATION_QUESTION_STALE' && task)
        setTask({ ...task, stale: true });
      const message = toUserMessage(cause, '发送失败，输入已保留');
      setError(message);
      notify.error(message);
    } finally {
      setBusy(false);
      setStarting(false);
    }
  }
  function analyzeAfterProposal(request: string) {
    if (busy || working || loading || configurationBusy) return;
    if (text.trim() || attachments.length || selected.length) {
      notify.info('有未发送内容，请先发送或清空后再继续。');
      document.querySelector<HTMLTextAreaElement>('#global-assistant-feedback textarea')?.focus();
      return;
    }
    void send(request);
  }
  function reanalyzeProposal() {
    analyzeAfterProposal('请根据当前已保存的设置和之前的配置目标，重新分析并提出需要的配置调整。');
  }
  function continueConfiguration() {
    analyzeAfterProposal(
      '请根据最新设置和之前的明确选择，继续引导尚未完成或确认的一项配置，并提供对话内入口。',
    );
  }
  async function stop() {
    if (!task || !working) return;
    setStopping(true);
    try {
      await requestJson(`${endpoint}/${task.id}`, { method: 'DELETE' });
      notify.info('停止请求已提交，等待任务结束');
    } catch (c) {
      setStopping(false);
      const m = toUserMessage(c, '停止失败，可以重试');
      setError(m);
      notify.error(m);
    }
  }
  async function clearObsolete() {
    if (
      await dialog.confirm({
        title: '清除过期回答？',
        message: '仅清除旧问题的未发送回答，文字和附件会保留。',
        confirmLabel: '清除过期回答',
      })
    ) {
      setReply({ taskId: null, answers: {} });
      notify.success('过期回答已清除，消息与附件已保留');
    }
  }
  return (
    <section className="global-assistant-chat" aria-label="全站助手对话">
      {(working || starting) && (
        <BusyOverlay
          title="罗网助手正在分析"
          assistant
          detail={!starting && !stopping ? task?.activity : undefined}
          activity={
            stopping
              ? '正在停止分析…'
              : starting
                ? '正在开始分析…'
                : task?.progressStage
                  ? (GLOBAL_PROGRESS_LABELS[task.progressStage] ?? '正在分析你的问题')
                  : '正在分析你的问题'
          }
          stopping={stopping}
          stopDisabled={starting}
          onStop={() => void stop()}
          stopLabel="停止分析"
        >
          {outage && (
            <p role="alert">
              暂时无法更新分析进度，正在重新连接。任务未被取消，你仍可尝试停止分析。
            </p>
          )}
          {error && <p role="alert">{error}</p>}
        </BusyOverlay>
      )}
      <div
        className="preparation-chat-stream"
        role="log"
        aria-label="全站助手历史"
        ref={stream}
        tabIndex={0}
        onScroll={() => {
          const n = stream.current;
          if (n) follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 64;
        }}
      >
        {loading && <p role="status">正在读取对话…</p>}
        {!task && !loading && (
          <div className="assistant-welcome">
            <img src="/brand/assistant/welcome-ui.webp" alt="" />
            <h3>一起把罗网准备好</h3>
            <p>告诉我你想完成什么，我会结合已有设置，帮你确认下一步。</p>
            <Button type="button" variant="primary" disabled={busy} onClick={() => void send()}>
              检查现有设置
            </Button>
          </div>
        )}
        {(task?.conversation ?? []).map((turn, index) => (
          <Fragment key={turn.taskId}>
            <PreparationMessage
              role="user"
              global
              projectId={GLOBAL_ASSISTANT_ID}
              text={userText(turn.requirements, task?.conversation?.[index - 1])}
              attachments={turn.attachments}
            />
            <PreparationMessage
              role={turn.summaryRole ?? 'assistant'}
              global
              projectId={GLOBAL_ASSISTANT_ID}
              text={turn.summary}
            >
              {turn.questions.map((q) => (
                <p key={q.id}>{displayUserTerms(q.prompt, true)}</p>
              ))}
              {turn.proposal && (
                <AssistantProposal proposal={turn.proposal} precedingText={turn.summary} readOnly />
              )}
            </PreparationMessage>
          </Fragment>
        ))}
        {task && (
          <>
            <PreparationMessage
              role="user"
              global
              projectId={GLOBAL_ASSISTANT_ID}
              text={userText(task.requirements, task.conversation?.at(-1))}
              attachments={task.attachments}
            />
            {!working && (
              <PreparationMessage
                role={task.error ? 'system' : 'assistant'}
                global
                projectId={GLOBAL_ASSISTANT_ID}
                text={task.error ?? task.summary}
                current
              >
                {task.questions?.length ? (
                  <PreparationQuestions
                    questions={task.questions}
                    disabled={busy || obsolete}
                    actionsDisabled={busy}
                    stale={Boolean(task.stale)}
                    answers={reply.taskId === task.id ? reply.answers : {}}
                    onChange={(id, value) =>
                      setReply((r) => ({
                        taskId: task.id,
                        answers: {
                          ...(r.taskId === task.id ? r.answers : {}),
                          [id]: {
                            questionId: id,
                            ...(r.taskId === task.id ? r.answers[id] : {}),
                            ...value,
                          },
                        },
                      }))
                    }
                    onAction={() => notify.error('该项暂不支持对话内配置，请使用顶部的手动设置。')}
                    renderFields={(q) => (
                      <AssistantFields
                        scope={{ kind: 'global' }}
                        fields={q.fields!}
                        resourceId={q.resourceId}
                        onBusyChange={setConfigurationBusy}
                        onDirtyChange={(dirty) =>
                          setDirtyFields((current) => {
                            if (current.has(q.id) === dirty) return current;
                            const next = new Set(current);
                            if (dirty) next.add(q.id);
                            else next.delete(q.id);
                            return next;
                          })
                        }
                        taskId={task.id}
                        disabled={busy}
                        onSaved={() => {
                          void reload().catch(() => undefined);
                        }}
                      />
                    )}
                  />
                ) : null}
                {task.proposal && task.proposal.origin !== 'form' && (
                  <AssistantProposal
                    proposal={task.proposal}
                    precedingText={task.error ?? task.summary}
                    stale={task.stale && task.proposal.status !== 'saved'}
                    endpoint={`${endpoint}/${task.id}/proposals/${task.proposal.id}/save`}
                    onReanalyze={reanalyzeProposal}
                    onContinue={continueConfiguration}
                    reanalyzeDisabled={busy || working || loading}
                    onSaved={() => {
                      void reload().catch(() => undefined);
                    }}
                  />
                )}
                {task.stale &&
                  !task.proposal &&
                  task.questions?.some((q) => q.kind !== 'action') && (
                    <p role="status">
                      配置已变化。核对已保存结果后，可补充消息重新分析；不会自动继续。
                    </p>
                  )}
                {(!task.proposal || task.proposal.origin === 'form') &&
                  (task.proposal?.status === 'saved' ||
                    task.status === 'failed' ||
                    task.status === 'cancelled' ||
                    task.stale ||
                    task.status === 'completed') && (
                    <Button
                      type="button"
                      variant={
                        task.stale ||
                        task.status === 'completed' ||
                        task.proposal?.status === 'saved'
                          ? 'primary'
                          : 'secondary'
                      }
                      disabled={busy || obsolete || configurationBusy}
                      onClick={
                        task.stale ||
                        task.status === 'completed' ||
                        task.proposal?.status === 'saved'
                          ? continueConfiguration
                          : () => void send('请基于当前已保存设置继续完成本轮分析。')
                      }
                    >
                      {task.stale ||
                      task.status === 'completed' ||
                      task.proposal?.status === 'saved'
                        ? '继续配置'
                        : '重试分析'}
                    </Button>
                  )}
              </PreparationMessage>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      {obsolete && (
        <p role="status">
          未发送的回答已过期，不会自动丢弃。
          <Button type="button" variant="secondary" onClick={() => void clearObsolete()}>
            清除过期回答
          </Button>
        </p>
      )}
      <PreparationComposer
        compact
        formId="global-assistant-feedback"
        value={text}
        onChange={setText}
        attachments={attachments}
        onAttachments={setAttachments}
        disabled={busy || loading || configurationBusy}
        working={working}
        stopping={stopping}
        onStop={() => void stop()}
        onSubmit={() => void send()}
        answerStatus={selected.length ? `${selected.length} 个回答待发送` : undefined}
      />
    </section>
  );
}
function userText(text: string | undefined, previous?: PreparationExchange) {
  const answers = previous?.answers
    .map((a) =>
      [
        displayUserTerms(previous.questions.find((q) => q.id === a.questionId)?.prompt ?? '', true),
        ...(a.values ?? []).map((v) => `• ${displayUserTerms(v, true)}`),
        a.confirmed === undefined ? '' : a.confirmed ? '同意' : '不同意',
        a.text,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
  return [answers, text].filter(Boolean).join('\n\n') || '请检查已有设置并提出下一步建议。';
}
