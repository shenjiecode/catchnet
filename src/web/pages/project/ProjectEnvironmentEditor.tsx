import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AssistantFields } from '../../components/AssistantFields';
import { AssistantProposal } from '../../components/AssistantProposal';
import type { AssistantProposal as Proposal } from '../../../shared/assistant-fields';
import type {
  PreparationAttachment,
  PreparationAttachmentInput,
} from '../../../shared/preparation-attachments';
import { displayUserTerms } from '../../../shared/assistant-presentation';
import { PreparationMessage, PreparationComposer, BusyOverlay } from '../../components/ui';
import {
  PREPARATION_PROGRESS_LABELS,
  type PreparationProgressStage,
} from '../../../shared/preparation-dialogue';
import type {
  PreparationAction,
  PreparationAnswer,
  PreparationQuestion,
  PreparationExchange,
} from '../../../shared/preparation-dialogue';
import {
  PreparationQuestions,
  type PreparationAnswerDraft,
  useAppDialog,
} from '../../components/ui';
import { Button, Dialog, Field, StatusLabel, useAppMessage } from '../../components/ui';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { AppLink, useNavigationBlocker } from '../../app/navigation';
import { ApiError, requestJson, toUserMessage } from '../../api';
import type { ProjectConfiguration } from '../../project-types';
import {
  ENVIRONMENT_STAGES,
  type EnvironmentValidationTask,
} from '../../../shared/environment-preparation';
import type { PreparationInput } from '../../../shared/project-preparation';

type Draft = {
  generatedDefinition: NonNullable<ProjectConfiguration['generatedDefinition']>;
  runtime: ProjectConfiguration['runtime'];
};
type Task = {
  id: string;
  status: 'running' | 'completed' | 'needs_input' | 'failed' | 'cancelled';
  draft: Draft | null;
  error: string | null;
  targetCommit: string | null;
  filesRead?: number;
  startedAt?: string;
  lastActivityAt?: string;
  activity?: string;
  progressStage?: PreparationProgressStage;
  model?: string;
  thinking?: string;
  definitionAttempts?: number;
  lastToolError?: string | null;
  missingInputs?: PreparationInput[];
  questions?: PreparationQuestion[];
  conversation?: PreparationExchange[];
  requirements?: string;
  attachments?: PreparationAttachment[];
  summary?: string;
  reviewState?: 'pending' | 'applied' | 'discarded';
  stale?: boolean;
  proposal?: Proposal;
};

export function ProjectEnvironmentEditor({
  projectId,
  configuration,
  disabled,
  onSave,
  recommendation,
  hasUnsavedConfiguration = false,
  managedFiles = [],
  onOpenSettings,
  refreshKey,
  onOpenConfiguration,
  configurationContent,
  configurationFocusKey,
  onWorkingChange,
}: {
  projectId: string;
  onOpenConfiguration: () => void;
  configurationContent?: import('react').ReactNode;
  configurationFocusKey?: string;
  onWorkingChange: (working: boolean) => void;
  onOpenSettings: (action: PreparationAction) => void;
  refreshKey?: unknown;
  configuration: ProjectConfiguration;
  disabled: boolean;
  onSave: (patch: Partial<ProjectConfiguration>, taskId?: string) => Promise<boolean>;
  recommendation?: { reason: string; targetCommit: string } | null;
  hasUnsavedConfiguration?: boolean;
  managedFiles?: Array<{ path: string; serviceName: string | null; purpose?: string }>;
}) {
  const notify = useAppMessage();
  const dialog = useAppDialog();
  const [task, setTask] = useState<Task | null>(null);
  const [validation, setValidation] = useState<EnvironmentValidationTask | null>(null);
  const [error, setError] = useState('');
  const [progressUnavailable, setProgressUnavailable] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [requirements, setRequirements] = useState('');
  const [attachments, setAttachments] = useState<PreparationAttachmentInput[]>([]);
  const [replyDraft, setReplyDraft] = useState<{
    taskId: string | null;
    answers: Record<string, PreparationAnswerDraft>;
  }>({ taskId: null, answers: {} });
  const selectedAnswers = Object.values(replyDraft.answers).filter(
    (answer) =>
      answer.other ||
      answer.values?.length ||
      answer.text?.trim() ||
      typeof answer.confirmed === 'boolean',
  );
  const obsoleteAnswers =
    selectedAnswers.length > 0 && (replyDraft.taskId !== task?.id || Boolean(task?.stale));
  const activeAnswers = replyDraft.taskId === task?.id ? replyDraft.answers : {};
  const workspaceRef = useRef<HTMLElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);
  useLayoutEffect(() => {
    const chat = chatRef.current;
    const form = chat?.querySelector<HTMLElement>('.preparation-inline-configuration');
    if (!chat || !form) return;
    chat.scrollTop += form.getBoundingClientRect().top - chat.getBoundingClientRect().top - 16;
    form.focus({ preventScroll: true });
  }, [configurationFocusKey]);
  useLayoutEffect(() => {
    const resize = () => {
      const node = workspaceRef.current;
      if (node)
        node.style.setProperty(
          '--preparation-height',
          `${Math.max(400, window.innerHeight - node.getBoundingClientRect().top - 12)}px`,
        );
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  const [filesOpen, setFilesOpen] = useState(false);
  const [includeFailure, setIncludeFailure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [configurationBusy, setConfigurationBusy] = useState(false);
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState<'generation' | 'validation' | null>(null);
  const [stopping, setStopping] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState<boolean | null>(null);
  const saved = configuration.runtimeMode === 'managed' ? configuration.generatedDefinition : null;
  const current = saved ? { generatedDefinition: saved, runtime: configuration.runtime } : null;
  const working = task?.status === 'running' || validation?.status === 'running';
  const analysisBusy = task?.status === 'running' || starting === 'generation';
  const locked =
    disabled || busy || configurationBusy || working || hasUnsavedConfiguration || loading;
  useEffect(() => {
    const chat = chatRef.current;
    if (!followTail.current || !chat) return;
    const current = chat.querySelector<HTMLElement>('[data-current-response]');
    chat.scrollTop =
      current && (task?.status === 'needs_input' || pendingDraft)
        ? current.getBoundingClientRect().top - chat.getBoundingClientRect().top + chat.scrollTop
        : chat.scrollHeight;
  }, [task?.id, task?.status, task?.activity, validation?.status, loading]);
  useEffect(() => {
    onWorkingChange(Boolean(working || starting));
    return () => onWorkingChange(false);
  }, [working, starting, onWorkingChange]);
  useEffect(() => {
    if (!working) setStopping(false);
  }, [working]);
  const pendingDraft =
    task?.status === 'completed' &&
    Boolean(task.draft) &&
    (!task.reviewState || task.reviewState === 'pending');
  let draft: Draft | null = current;
  let invalidJson = false;
  if (editing !== null) {
    try {
      const value = JSON.parse(editing) as Draft;
      if (
        !value.generatedDefinition ||
        typeof value.generatedDefinition.sourceCommit !== 'string' ||
        typeof value.generatedDefinition.summary !== 'string' ||
        !Array.isArray(value.generatedDefinition.files) ||
        !value.generatedDefinition.files.every(
          (file) => file && typeof file.path === 'string' && typeof file.content === 'string',
        ) ||
        !Array.isArray(value.runtime?.composeServices) ||
        !value.runtime.composeServices.every((service) => typeof service === 'string') ||
        !Array.isArray(value.runtime?.initializationSteps ?? []) ||
        !(value.runtime.initializationSteps ?? []).every(
          (step) => step && typeof step.service === 'string' && typeof step.command === 'string',
        )
      )
        throw new Error();
      const plan = value.generatedDefinition.preparation;
      if (
        !plan ||
        !['scope', 'data', 'externalServices'].every(
          (key) => typeof plan[key as 'scope'] === 'string',
        ) ||
        !plan.account ||
        !['none', 'provided', 'generated'].includes(plan.account.mode) ||
        typeof plan.account.description !== 'string' ||
        !Array.isArray(plan.decisions) ||
        !plan.decisions.every((item) => typeof item === 'string') ||
        !Array.isArray(plan.evidence) ||
        !plan.evidence.every((item) => typeof item === 'string')
      )
        throw new Error();
      if (
        value.runtime.preparationChecks !== undefined &&
        (!Array.isArray(value.runtime.preparationChecks) ||
          !value.runtime.preparationChecks.every(
            (check) =>
              check && typeof check.label === 'string' && typeof check.command === 'string',
          ))
      )
        throw new Error();
      draft = value;
    } catch {
      invalidJson = true;
      draft = null;
    }
  }
  const manualEdits =
    editing !== null &&
    (invalidJson || JSON.stringify(draft) !== JSON.stringify(pendingDraft ? task.draft : current));
  const plan = draft?.generatedDefinition.preparation;
  const needsRefresh = pendingDraft && task.stale;
  const changes = current && draft && editing !== null ? describeChanges(current, draft) : [];
  const validationCurrent =
    configuration.runtimeMode === 'managed' && validation && !validation.stale && editing === null;
  const passed = validationCurrent && validation.status === 'passed';

  useEffect(() => {
    let cancelled = false;
    setTask(null);
    setValidation(null);
    setEditing(null);
    setError('');
    setRequirements('');
    setAttachments([]);
    setReplyDraft({ taskId: null, answers: {} });
    setProgressUnavailable(false);
    setFilesOpen(false);
    setIncludeFailure(false);
    setLoading(true);
    void Promise.all([
      requestJson<{ task: Task | null }>(`/api/projects/${projectId}/environment-generation`),
      requestJson<{ task: EnvironmentValidationTask | null }>(
        `/api/projects/${projectId}/environment-validation`,
      ),
    ])
      .then(([generation, check]) => {
        if (cancelled) return;
        const value = generation.task;
        setTask(value);
        setValidation(check.task);
        if (
          value?.status === 'completed' &&
          value.draft &&
          (!value.reviewState || value.reviewState === 'pending')
        )
          setEditing(JSON.stringify(value.draft, null, 2));
      })
      .catch((cause) => {
        if (!cancelled) setError(toUserMessage(cause, '无法读取准备状态，请刷新重试'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useNavigationBlocker(
    manualEdits || requirements.trim() || attachments.length || selectedAnswers.length
      ? () => ({
          title: '离开准备对话？',
          message: '未发送的回答、消息、附件或手动编辑将丢失，已发送的对话和原始草案会保留。',
          confirmLabel: '离开',
          cancelLabel: '继续编辑',
          danger: true,
        })
      : null,
  );

  useEffect(() => {
    if (!working) return;
    let cancelled = false;
    let fetching = false;
    const timer = setInterval(() => {
      if (fetching) return;
      fetching = true;
      void (async () => {
        try {
          if (task?.status === 'running') {
            const { task: next } = await requestJson<{ task: Task }>(
              `/api/projects/${projectId}/environment-generation/${task.id}`,
            );
            if (cancelled) return;
            setTask(next);
            setProgressUnavailable(false);
            if (next.status === 'completed' && next.draft) {
              setEditing(JSON.stringify(next.draft, null, 2));
              notify.success('准备方案已生成，请确认测试范围和业务选择');
            } else if (next.status === 'completed') notify.success('准备建议已生成，请核对后继续');
            else if (next.status === 'needs_input') notify.info('有信息需要你补充');
            else if (next.status === 'failed') notify.error(next.error ?? '分析失败');
            else if (next.status === 'cancelled') notify.info('分析已停止');
          }
          if (validation?.status === 'running') {
            const { task: next } = await requestJson<{ task: EnvironmentValidationTask | null }>(
              `/api/projects/${projectId}/environment-validation`,
            );
            if (cancelled) return;
            setValidation(next);
            if (next?.status === 'passed') notify.success('已完成配置中的准备核验，临时资源已清理');
            else if (next && next.status !== 'running')
              notify.error(next.failure?.message ?? '准备验证未通过');
          }
        } catch (cause) {
          if (!cancelled) {
            if (task?.status !== 'running' || (cause instanceof ApiError && cause.status === 404))
              setError(toUserMessage(cause, '无法读取准备进度'));
            setProgressUnavailable(true);
            if (cause instanceof ApiError && cause.status === 404) {
              setTask(null);
              setValidation(null);
            }
          }
        } finally {
          fetching = false;
        }
      })();
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [projectId, task?.id, task?.status, validation?.status, working, notify]);

  useEffect(() => {
    if (busy || working) return;
    let cancelled = false;
    void requestJson<{ task: EnvironmentValidationTask | null }>(
      `/api/projects/${projectId}/environment-validation`,
    )
      .then(({ task: next }) => {
        if (!cancelled) setValidation(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, configuration, busy, working]);

  useEffect(() => {
    if (working || busy) return;
    let cancelled = false;
    void requestJson<{ task: Task | null }>(`/api/projects/${projectId}/environment-generation`)
      .then(({ task: next }) => {
        if (!cancelled) setTask(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey, working, busy]);

  async function replyToQuestions(answers: PreparationAnswer[]) {
    if (!task || configurationBusy) return;
    if (dirtyFields.size) {
      notify.info('配置表单还有未保存输入，请先保存；消息和附件会保留。');
      return;
    }
    followTail.current = true;
    setStarting('generation');
    await operate(async () => {
      try {
        const result = await requestJson<{ task: Task }>(
          `/api/projects/${projectId}/environment-generation/${task.id}/reply`,
          {
            method: 'POST',
            body: JSON.stringify({
              answers,
              requirements,
              attachments,
              useValidationFailure: Boolean(validation?.failure) && includeFailure,
            }),
          },
        );
        setTask(result.task);
        setEditing(null);
        setRequirements('');
        setAttachments([]);
        setReplyDraft({ taskId: null, answers: {} });
        notify.success(
          answers.length
            ? `已发送 ${answers.length} 项回答${requirements.trim() || attachments.length ? '及补充内容' : ''}，继续分析`
            : '消息已发送，继续分析',
        );
      } finally {
        setStarting(null);
      }
    });
  }

  async function operate(operation: () => Promise<void>) {
    setProgressUnavailable(false);
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (cause) {
      const message = toUserMessage(cause, '操作失败');
      setError(message);
      notify.error(message);
    } finally {
      setBusy(false);
    }
  }
  function generate(useValidationFailure = false) {
    if (configurationBusy) return;
    if (dirtyFields.size) {
      notify.info('配置表单还有未保存输入，请先保存；消息和附件会保留。');
      return;
    }
    setStarting('generation');
    void operate(async () => {
      try {
        const result = await requestJson<{ task: Task }>(
          `/api/projects/${projectId}/environment-generation`,
          {
            method: 'POST',
            body: JSON.stringify({
              requirements:
                requirements.trim() ||
                (attachments.length
                  ? ''
                  : task
                    ? '请根据当前配置继续分析。'
                    : '请分析项目并提出测试准备建议。'),
              attachments,
              useValidationFailure,
              replyToTaskId: task?.id,
            }),
          },
        );
        setTask(result.task);
        setEditing(null);
        setRequirements('');
        setAttachments([]);
        setReplyDraft({ taskId: null, answers: {} });
        notify.success('消息已发送，开始分析');
      } finally {
        setStarting(null);
      }
    });
  }
  function sendPreparation() {
    if (locked || starting) return;
    if (obsoleteAnswers) {
      notify.error('问题已过期，未发送的回答仍保留。请先清除过期回答，再重新分析。');
      return;
    }
    if (task?.status === 'needs_input' && task.questions?.length && !task.stale) {
      if (selectedAnswers.some((answer) => answer.other && !answer.text?.trim())) {
        notify.error('已选择“其他”的问题需要填写具体说明；回答和消息尚未发送。');
        return;
      }
      const answers = selectedAnswers.map(({ questionId, values, text, confirmed }) => ({
        questionId,
        values,
        text: text?.trim() || undefined,
        confirmed,
      }));
      if (
        !answers.length &&
        !requirements.trim() &&
        !attachments.length &&
        task.questions.some((question) => question.kind !== 'action')
      ) {
        notify.info('请选择回答、输入消息或添加附件后再发送；可以只回答部分问题。');
        return;
      }
      void replyToQuestions(answers);
    } else {
      followTail.current = true;
      requestGeneration(Boolean(validation?.failure) && includeFailure);
    }
  }
  async function clearObsoleteAnswers() {
    if (
      await dialog.confirm({
        title: '清除过期回答？',
        message: '这些回答尚未发送，问题已过期，不能作为当前确认。清除后仍保留输入框文字和附件。',
        confirmLabel: '清除过期回答',
        cancelLabel: '保留回答',
        danger: true,
      })
    ) {
      setReplyDraft({ taskId: null, answers: {} });
      notify.success('已清除过期回答，消息与附件已保留');
    }
  }
  function reanalyzeProposal() {
    if (locked || starting) return;
    if (requirements.trim() || attachments.length || selectedAnswers.length) {
      notify.info('有未发送内容，请先发送或清空后再重新分析。');
      workspaceRef.current
        ?.querySelector<HTMLTextAreaElement>('.preparation-composer textarea')
        ?.focus();
      return;
    }
    requestGeneration(Boolean(validation?.failure) && includeFailure);
  }
  function requestGeneration(useValidationFailure = false) {
    if (manualEdits) setConfirmRegenerate(useValidationFailure);
    else generate(useValidationFailure);
  }
  async function validate() {
    followTail.current = true;
    setStarting('validation');
    try {
      const result = await requestJson<{ task: EnvironmentValidationTask }>(
        `/api/projects/${projectId}/environment-validation`,
        { method: 'POST', body: '{}' },
      );
      setValidation(result.task);
      notify.success('准备验证已开始：会实际启动项目，结束后清理临时环境');
    } finally {
      setStarting(null);
    }
  }
  function stopPreparation() {
    setStopping(true);
    void operate(async () => {
      try {
        if (task?.status === 'running')
          await requestJson(`/api/projects/${projectId}/environment-generation/${task.id}`, {
            method: 'DELETE',
          });
        else if (validation?.status === 'running')
          await requestJson(`/api/projects/${projectId}/environment-validation/${validation.id}`, {
            method: 'DELETE',
          });
        notify.success('停止请求已提交，等待任务结束和资源清理');
      } catch (cause) {
        setStopping(false);
        throw cause;
      }
    });
  }
  function save(andValidate: boolean) {
    void operate(async () => {
      const value = JSON.parse(editing!) as Draft;
      const applied = await onSave(
        {
          runtimeMode: 'managed',
          startType: 'compose',
          executionDockerfile: '',
          generatedDefinition: value.generatedDefinition,
          runtime: value.runtime,
        },
        pendingDraft ? task.id : undefined,
      );
      if (!applied) return;
      setEditing(null);
      if (task) setTask({ ...task, reviewState: 'applied' });
      setValidation((previous) => (previous ? { ...previous, stale: true } : null));
      if (andValidate) {
        try {
          await validate();
        } catch (cause) {
          throw new Error(`方案已保存，但未能开始验证：${toUserMessage(cause, '请稍后重试')}`);
        }
      }
    });
  }
  const generationInterrupted = task?.status === 'failed' || task?.status === 'cancelled';
  const systemResponse = generationInterrupted || Boolean(error);
  const awaitingInput = task?.status === 'needs_input';
  const hasSummary = task?.status === 'completed' && Boolean(task.summary) && !task.stale;
  const summaryReady = configuration.runtimeMode !== 'managed' && hasSummary;
  const goal =
    task?.conversation?.find((turn) => turn.requirements)?.requirements ||
    task?.requirements ||
    saved?.preparation.scope ||
    '准备项目场景测试';
  const status = loading
    ? '读取准备状态…'
    : task?.status === 'running'
      ? '正在分析项目'
      : validation?.status === 'running'
        ? '正在验证准备条件'
        : needsRefresh || (awaitingInput && task.stale)
          ? '配置已变化，需要重新分析'
          : editing !== null
            ? '方案待确认'
            : awaitingInput
              ? '需要你补充信息'
              : task?.status === 'failed'
                ? '分析未完成'
                : task?.status === 'cancelled'
                  ? '分析已停止'
                  : passed
                    ? '准备核验已通过'
                    : validationCurrent && validation.status === 'failed'
                      ? '准备验证未通过'
                      : saved
                        ? '方案已保存，待验证'
                        : hasSummary
                          ? '准备建议已整理'
                          : '等待分析项目';
  const nextStep =
    needsRefresh || (awaitingInput && task.stale)
      ? '请重新分析，核对更新后的配置。'
      : editing !== null
        ? '核对下方方案；确认后将保存并实际验证环境。'
        : awaitingInput
          ? '完成下面的问题或操作，再继续分析。'
          : passed
            ? '可以进入测试页建立或运行场景；准备核验不代表业务测试通过。'
            : saved
              ? '验证将实际启动环境，结束后清理临时资源。'
              : hasSummary
                ? '根据对话中的建议继续准备。'
                : '补充测试目标，或直接开始分析。';

  return (
    <section ref={workspaceRef} className="preparation-chat-workspace environment-editor">
      {analysisBusy && (
        <BusyOverlay
          title="正在分析项目"
          assistant
          detail={
            !stopping && starting !== 'generation' && task?.status === 'running'
              ? task.activity
              : undefined
          }
          activity={
            stopping
              ? '正在停止分析，请稍候…'
              : starting === 'generation'
                ? '正在开始分析…'
                : task?.progressStage
                  ? (PREPARATION_PROGRESS_LABELS[task.progressStage] ?? '正在分析项目，请稍候…')
                  : '正在分析项目，请稍候…'
          }
          stopping={stopping}
          stopDisabled={starting === 'generation'}
          onStop={stopPreparation}
          stopLabel="停止分析"
        >
          {progressUnavailable && (
            <p role="alert">
              暂时无法更新分析进度，正在重新连接。任务未被取消，你仍可尝试停止分析。
            </p>
          )}
          {error && !progressUnavailable && <p role="alert">{error}</p>}
        </BusyOverlay>
      )}
      <header className="preparation-chat-heading">
        <div className="preparation-chat-goal">
          <span>当前目标</span>
          <h3 title={goal}>{goal}</h3>
        </div>
        <div className="preparation-chat-heading-actions">
          <StatusLabel
            tone={awaitingInput || editing !== null ? 'warning' : passed ? 'success' : 'neutral'}
          >
            {status}
          </StatusLabel>
          <Button
            type="button"
            variant="link"
            disabled={Boolean(working || starting)}
            onClick={onOpenConfiguration}
          >
            高级配置
          </Button>
        </div>
      </header>
      <div
        ref={chatRef}
        className="preparation-chat-stream"
        role="log"
        aria-label="准备对话"
        tabIndex={0}
        onScroll={() => {
          const node = chatRef.current;
          if (node)
            followTail.current = node.scrollHeight - node.scrollTop - node.clientHeight < 64;
        }}
      >
        {!task && !saved && !loading && !starting && !working && (
          <section className="preparation-intro" role="group" aria-label="项目分析引导">
            <img
              className="assistant-intro-character"
              src="/brand/assistant/welcome-ui.webp"
              alt=""
            />
            <h4 className="preparation-intro-title">先让罗网了解这个项目</h4>
            <p>读取项目代码和已有设置，找出测试所需的条件，再与你确认缺项。</p>
            <Button type="submit" form="preparation-feedback" variant="primary" disabled={locked}>
              分析项目
            </Button>
            <p className="preparation-intro-hint">也可以先在下方补充测试目标，再发送。</p>
          </section>
        )}
        {(task?.conversation ?? []).map((exchange, index) => (
          <Fragment key={exchange.taskId}>
            <PreparationMessage
              role="user"
              projectId={projectId}
              text={preparationUserText(exchange.requirements, task?.conversation?.[index - 1])}
              attachments={exchange.attachments}
            />
            {(exchange.summary || exchange.questions.length > 0) && (
              <PreparationMessage
                role={exchange.summaryRole ?? 'assistant'}
                projectId={projectId}
                text={exchange.summary}
              >
                {exchange.proposal && (
                  <AssistantProposal
                    proposal={exchange.proposal}
                    precedingText={exchange.summary}
                    readOnly
                  />
                )}
                {exchange.questions.length > 0 && (
                  <div className="preparation-history-card">
                    {exchange.questions.map((question) => (
                      <p key={question.id}>{displayUserTerms(question.prompt, true)}</p>
                    ))}
                  </div>
                )}
              </PreparationMessage>
            )}
          </Fragment>
        ))}
        {task && (
          <PreparationMessage
            role="user"
            projectId={projectId}
            text={preparationUserText(task.requirements, task.conversation?.at(-1))}
            attachments={task.attachments}
          />
        )}
        {working || starting ? (
          analysisBusy ? null : (
            <PreparationMessage role="assistant" projectId={projectId}>
              <p role="status" className="preparation-chat-activity">
                {validation?.steps.at(-1)
                  ? ENVIRONMENT_STAGES[validation.steps.at(-1)!.stage]
                  : '正在开始验证…'}
              </p>
              <details className="preparation-progress-details">
                <summary>查看进度详情</summary>
                <p>
                  罗网助手 · {task?.model || '正在解析模型'} · 思考等级 {task?.thinking ?? ''}
                </p>
                <p>已读取 {task?.filesRead ?? 0} 个源码文件 · 总时限 30 分钟</p>
                {task?.lastToolError && <p>{task.lastToolError}</p>}
              </details>
            </PreparationMessage>
          )
        ) : (
          (task || saved || validation || error || hasUnsavedConfiguration) && (
            <PreparationMessage
              role={systemResponse ? 'system' : 'assistant'}
              projectId={projectId}
              current
              text={
                systemResponse
                  ? undefined
                  : task?.summary ||
                    (editing !== null ? draft?.generatedDefinition.summary : '') ||
                    nextStep
              }
            >
              {hasUnsavedConfiguration && (
                <p role="status">有未保存的设置，请打开配置详情先保存或放弃修改。</p>
              )}
              {(task?.error || error) && (
                <p className="notice notice-error" role="alert">
                  {error || task?.error}
                </p>
              )}
              {generationInterrupted && (
                <div className="preparation-start-actions">
                  <Button
                    type="submit"
                    form="preparation-feedback"
                    variant="secondary"
                    disabled={locked}
                  >
                    重试分析
                  </Button>
                </div>
              )}
              {invalidJson && (
                <p role="alert">
                  配置内容不完整，请
                  <Button type="button" variant="link" onClick={() => setFilesOpen(true)}>
                    打开方案与文件修正
                  </Button>
                </p>
              )}
              {pendingDraft && task.stale && (
                <p className="notice notice-warning">
                  草案生成后准备条件已变化，不能保存。请重新分析项目。
                </p>
              )}
              {recommendation && (
                <p className="notice notice-warning">
                  建议重新分析：{recommendation.reason} ·{' '}
                  <code>{recommendation.targetCommit.slice(0, 8)}</code>
                </p>
              )}

              {task?.status === 'needs_input' && Boolean(task.questions?.length) && (
                <PreparationQuestions
                  key={task.id}
                  questions={task.questions!}
                  disabled={locked || obsoleteAnswers}
                  actionsDisabled={locked}
                  stale={Boolean(task.stale)}
                  onAction={(action) => {
                    if (action !== 'initialize-environment') return onOpenSettings(action);
                    if (configuration.runtimeMode !== 'managed' || !saved) {
                      notify.error('请先保存托管环境方案，再初始化并验证；外部环境不由罗网启动。');
                      return;
                    }
                    void dialog
                      .confirm({
                        title: '初始化并验证已保存环境？',
                        message:
                          '按已保存快照构建、启动、初始化与核验，可能联网下载并访问已配置的非生产服务。结束后回收临时环境；不代表业务测试通过。',
                        confirmLabel: '开始初始化与验证',
                      })
                      .then((yes) => {
                        if (yes) void operate(validate);
                      });
                  }}
                  renderFields={(question) => (
                    <AssistantFields
                      scope={{ kind: 'project', projectId }}
                      fields={question.fields!}
                      onBusyChange={setConfigurationBusy}
                      onDirtyChange={(dirty) =>
                        setDirtyFields((current) => {
                          if (current.has(question.id) === dirty) return current;
                          const next = new Set(current);
                          if (dirty) next.add(question.id);
                          else next.delete(question.id);
                          return next;
                        })
                      }
                      taskId={task.id}
                      disabled={locked}
                      onSaved={() => {
                        void requestJson<{ task: Task }>(
                          `/api/projects/${projectId}/environment-generation`,
                        ).then((r) => setTask(r.task));
                        window.dispatchEvent(
                          new CustomEvent('catchnet:configuration-changed', {
                            detail: { kind: 'project', projectId },
                          }),
                        );
                      }}
                    />
                  )}
                  answers={activeAnswers}
                  onChange={(id, value) =>
                    setReplyDraft((current) => ({
                      taskId: task.id,
                      answers: {
                        ...(current.taskId === task.id ? current.answers : {}),
                        [id]: { ...current.answers[id], ...value, questionId: id },
                      },
                    }))
                  }
                />
              )}
              {task?.status === 'needs_input' && Boolean(task.missingInputs?.length) && (
                <section className="preparation-todos">
                  <h4>需要你补充 · {task.missingInputs?.length ?? 0} 项</h4>
                  <ul>
                    {task.missingInputs?.map((item, index) => (
                      <li key={index}>
                        <div>
                          <strong>{item.item}</strong>
                          <p>{item.reason}</p>
                        </div>
                        {item.destination && item.destination !== 'decision' ? (
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() =>
                              onOpenSettings(item.destination === 'files' ? 'files' : 'credentials')
                            }
                          >
                            {item.destination === 'account'
                              ? '安全填写测试账号'
                              : item.destination === 'data'
                                ? '上传测试数据'
                                : '上传配置文件'}
                          </Button>
                        ) : (
                          <a className="text-link" href="#preparation-feedback">
                            补充业务判断
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {task?.proposal && task.proposal.origin !== 'form' && (
                <AssistantProposal
                  proposal={task.proposal}
                  precedingText={systemResponse ? undefined : task.summary}
                  stale={task.stale && task.proposal.status !== 'saved'}
                  endpoint={`/api/projects/${projectId}/environment-generation/${task.id}/proposals/${task.proposal.id}/save`}
                  onReanalyze={reanalyzeProposal}
                  onContinue={reanalyzeProposal}
                  continueLabel="继续准备"
                  reanalyzeDisabled={Boolean(locked || starting)}
                  onSaved={() => {
                    void requestJson<{ task: Task }>(
                      `/api/projects/${projectId}/environment-generation`,
                    ).then((r) => setTask(r.task));
                  }}
                />
              )}
              {task?.proposal?.origin === 'form' && task.proposal.status === 'saved' && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={Boolean(locked || starting)}
                  onClick={reanalyzeProposal}
                >
                  继续准备
                </Button>
              )}
              {draft && plan && (
                <details className="settings-details preparation-plan" open={editing !== null}>
                  <summary>{editing !== null ? '待确认方案' : '已保存方案'}</summary>
                  <Button
                    type="button"
                    variant="link"
                    disabled={loading || working || Boolean(starting)}
                    onClick={() => setFilesOpen(true)}
                  >
                    方案与文件 · {draft.generatedDefinition.files.length}
                  </Button>
                  <>
                    <dl className="preparation-facts">
                      <div>
                        <dt>测试范围</dt>
                        <dd>{plan.scope}</dd>
                      </div>
                      <div>
                        <dt>测试环境</dt>
                        <dd>使用独立环境，结束后清理容器和数据；保留构建缓存、配置及上传原件。</dd>
                      </div>
                      <div>
                        <dt>初始数据</dt>
                        <dd>{plan.data}</dd>
                      </div>
                      <div>
                        <dt>测试身份</dt>
                        <dd>{plan.account.description}</dd>
                      </div>
                      <div>
                        <dt>外部服务</dt>
                        <dd>{plan.externalServices}</dd>
                      </div>
                    </dl>
                    {plan.decisions.length > 0 && (
                      <div className="preparation-decisions">
                        <h4>请确认这些业务选择</h4>
                        <ul>
                          {plan.decisions.map((decision, index) => (
                            <li key={index}>{decision}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <details className="settings-details">
                      <summary>AI 的分析依据</summary>
                      <ul>
                        {plan.evidence.map((item, index) => (
                          <li key={index}>{item}</li>
                        ))}
                      </ul>
                      <p>
                        依据源码 <code>{draft.generatedDefinition.sourceCommit.slice(0, 8)}</code>
                        ；读取代码不代表已经验证。
                      </p>
                    </details>
                  </>
                  {changes.length > 0 && (
                    <div>
                      <h4>与已保存方案相比</h4>
                      <ul>
                        {changes.map((change) => (
                          <li key={change}>{change}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </details>
              )}

              {validation && (
                <details className="settings-details preparation-validation">
                  <summary>
                    验证记录 ·{' '}
                    {validation.stale || editing !== null || configuration.runtimeMode !== 'managed'
                      ? '历史结果'
                      : {
                          running: '进行中',
                          passed: '准备核验通过',
                          failed: '未通过',
                          cancelled: '已停止',
                        }[validation.status]}
                  </summary>
                  {validation && (
                    <>
                      {validation.targetCommit && (
                        <p>
                          验证源码 <code>{validation.targetCommit.slice(0, 8)}</code>
                          {validation.finishedAt
                            ? ` · ${new Date(validation.finishedAt).toLocaleString('zh-CN')}`
                            : ''}
                        </p>
                      )}
                      <ol className="environment-validation-steps">
                        {validation.steps.map((step, index) => (
                          <li key={index}>
                            <span>
                              {ENVIRONMENT_STAGES[step.stage]} ·{' '}
                              {step.durationMs == null
                                ? step.status === 'running'
                                  ? '计时中'
                                  : '耗时未记录'
                                : step.durationMs < 1000
                                  ? '不到 1 秒'
                                  : `${(step.durationMs / 1000).toFixed(1)} 秒`}
                            </span>
                            <StatusLabel
                              tone={
                                step.status === 'passed'
                                  ? 'success'
                                  : step.status === 'failed'
                                    ? 'danger'
                                    : 'neutral'
                              }
                            >
                              {{ running: '进行中', passed: '通过', failed: '未通过' }[step.status]}
                            </StatusLabel>
                            {step.message && <p>{step.message}</p>}
                          </li>
                        ))}
                      </ol>
                      {(['data', 'account'] as const)
                        .filter((kind) => !validation.steps.some((step) => step.stage === kind))
                        .map((kind) => (
                          <p key={kind}>
                            {kind === 'data' ? '必要测试数据' : '测试账号登录与身份'}：未验证。
                            {configuration.runtime.preparationChecks?.some(
                              (check) => check.kind === kind,
                            )
                              ? '尚未执行到该核验。'
                              : '当前方案未配置专门核验，可让 AI 补充。'}
                          </p>
                        ))}
                      {validation.status !== 'running' && (
                        <p>
                          {validation.cleanupConfirmed
                            ? '临时资源已清理；正式测试时会重新准备环境。'
                            : '资源清理尚未确认，恢复流程会继续核对。'}
                        </p>
                      )}
                      {validation.failure && (
                        <a className="text-link" href="#preparation-feedback">
                          在下方补充意见，让 AI 提出修正
                        </a>
                      )}
                    </>
                  )}
                </details>
              )}

              {validation?.failure && (
                <p className="notice notice-error" role="alert">
                  {validation.stale || editing !== null || configuration.runtimeMode !== 'managed'
                    ? '上次验证：'
                    : ''}
                  {validation.failure.message}
                </p>
              )}
              {validation && validation.status !== 'running' && !validation.cleanupConfirmed && (
                <p className="notice notice-warning" role="status">
                  临时资源清理尚未确认，请查看验证记录。
                </p>
              )}
              {(editing !== null || (!awaitingInput && (saved || summaryReady))) && (
                <div className="form-actions">
                  {editing !== null ? (
                    <>
                      <Button
                        type="button"
                        disabled={locked || invalidJson || (pendingDraft && task.stale)}
                        onClick={() => save(true)}
                      >
                        确认方案，保存并验证
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={locked || invalidJson || (pendingDraft && task.stale)}
                        onClick={() => save(false)}
                      >
                        仅保存方案
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={locked}
                        onClick={() =>
                          void operate(async () => {
                            if (pendingDraft) {
                              await requestJson(
                                `/api/projects/${projectId}/environment-generation/${task.id}/discard`,
                                { method: 'POST', body: '{}' },
                              );
                              setTask({ ...task, reviewState: 'discarded' });
                            }
                            setEditing(null);
                            notify.success('草案已放弃，保留已保存方案');
                          })
                        }
                      >
                        放弃草案
                      </Button>
                    </>
                  ) : (
                    <>
                      {saved && !passed && !awaitingInput && (
                        <Button
                          type="button"
                          disabled={locked}
                          onClick={() => void operate(validate)}
                        >
                          验证已保存方案
                        </Button>
                      )}
                      {(passed || summaryReady) && !awaitingInput && (
                        <AppLink className="button" to={{ name: 'project-test', projectId }}>
                          {summaryReady ? '前往测试页' : '开始测试'}
                        </AppLink>
                      )}
                      {passed && (
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={locked}
                          onClick={() => void operate(validate)}
                        >
                          重新验证
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
            </PreparationMessage>
          )
        )}
        {!analysisBusy &&
          (configurationContent || (task?.stale && task.status === 'needs_input')) && (
            <PreparationMessage role="system" projectId={projectId}>
              {configurationContent || <p>准备条件已变化，请重新分析后继续。</p>}
              <Button
                type="button"
                className="preparation-continue-analysis"
                disabled={locked || Boolean(starting)}
                onClick={() => {
                  if (selectedAnswers.length || requirements.trim() || attachments.length)
                    sendPreparation();
                  else requestGeneration();
                }}
              >
                继续分析
              </Button>
            </PreparationMessage>
          )}
        {loading && <p role="status">读取对话…</p>}
      </div>
      <PreparationComposer
        value={requirements}
        onChange={setRequirements}
        attachments={attachments}
        onAttachments={setAttachments}
        disabled={disabled || busy || loading || hasUnsavedConfiguration}
        working={Boolean(working || starting)}
        stopping={stopping || Boolean(starting)}
        onStop={stopPreparation}
        onSubmit={sendPreparation}
        answerStatus={
          selectedAnswers.length > 0 && (
            <p
              className={`preparation-answer-status${obsoleteAnswers ? ' is-stale' : ''}`}
              role="status"
            >
              {obsoleteAnswers
                ? '未发送的回答已过期，不会自动丢弃。'
                : `${selectedAnswers.length} 项回答将一起发送`}
              {obsoleteAnswers && (
                <Button
                  type="button"
                  variant="link"
                  disabled={locked}
                  onClick={() => void clearObsoleteAnswers()}
                >
                  清除过期回答
                </Button>
              )}
            </p>
          )
        }
      >
        {validation?.failure && (
          <label className="preparation-composer-option">
            <input
              type="checkbox"
              checked={includeFailure}
              disabled={locked}
              onChange={(event) => setIncludeFailure(event.target.checked)}
            />
            附上最近一次验证失败
          </label>
        )}
        {hasUnsavedConfiguration && <p role="status">请先保存或放弃配置修改。</p>}
      </PreparationComposer>

      {(draft || editing !== null) && (
        <Dialog open={filesOpen} title="方案与文件" onClose={() => setFilesOpen(false)}>
          <div className="preparation-technical">
            <StatusLabel tone={editing !== null ? 'warning' : 'neutral'}>
              {editing !== null ? '待确认草案 · 尚未保存' : '已保存方案'}
            </StatusLabel>
            <p>生成文件只用于测试准备，不修改目标仓库。关闭窗口不会丢弃当前编辑。</p>
            {draft && (
              <>
                <dl className="environment-summary">
                  <div>
                    <dt>应用服务</dt>
                    <dd>{draft.runtime.applicationService}</dd>
                  </div>
                  <div>
                    <dt>依赖与工具</dt>
                    <dd>
                      {draft.runtime.composeServices
                        .filter((value) => value !== draft.runtime.applicationService)
                        .join('、') || '无额外服务'}
                    </dd>
                  </div>
                  <div>
                    <dt>测试命令位置</dt>
                    <dd>
                      {draft.runtime.commandService} · {draft.runtime.workingDirectory}
                    </dd>
                  </div>
                  <div>
                    <dt>端口 / 健康检查</dt>
                    <dd>
                      {draft.runtime.servicePort} · {draft.runtime.healthPath}
                    </dd>
                  </div>
                </dl>
                <h4>初始化步骤</h4>
                <ol>
                  {(draft.runtime.initializationSteps ?? []).map((step, index) => (
                    <li key={index}>
                      <details>
                        <summary>
                          {step.service} · 最长 {step.timeoutSeconds} 秒 · 查看命令
                        </summary>
                        <pre>{step.command}</pre>
                      </details>
                    </li>
                  ))}
                </ol>
                {(draft.runtime.preparationChecks ?? []).map((check, index) => (
                  <details key={index}>
                    <summary>{check.label} · 核验命令</summary>
                    <pre>{check.command}</pre>
                  </details>
                ))}
                {managedFiles.length > 0 && (
                  <>
                    <h4>已提供的文件</h4>
                    <ul>
                      {managedFiles.map((file) => (
                        <li key={file.path}>
                          <code>{file.path}</code> →{' '}
                          {file.serviceName ??
                            (file.purpose === 'data'
                              ? draft.runtime.commandService
                              : draft.runtime.applicationService)}
                        </li>
                      ))}
                    </ul>
                    <p>已上传不等于已使用，实际使用由初始化与配置引用决定。</p>
                  </>
                )}
                <details>
                  <summary>查看生成的配置文件（{draft.generatedDefinition.files.length}）</summary>
                  {draft.generatedDefinition.files.map((file) => (
                    <details key={file.path}>
                      <summary>{file.path}</summary>
                      <pre>{file.content}</pre>
                    </details>
                  ))}
                </details>
              </>
            )}
            <details>
              <summary>高级：查看 / 编辑原始 JSON</summary>
              {editing !== null && current && (
                <details>
                  <summary>上次保存的配置</summary>
                  <pre>{JSON.stringify(current, null, 2)}</pre>
                </details>
              )}
              <Field label="配置内容（JSON）">
                <textarea
                  rows={18}
                  disabled={locked}
                  value={editing ?? JSON.stringify(current, null, 2)}
                  onChange={(event) => setEditing(event.target.value)}
                />
              </Field>
            </details>
            {invalidJson && <p role="alert">JSON 格式或必要字段不完整，请修正后保存。</p>}
          </div>
        </Dialog>
      )}

      {confirmRegenerate !== null && (
        <ConfirmDialog
          open
          title="按反馈重新生成方案？"
          message="将参考 AI 原始草案和你的要求生成新方案；当前未保存的手动 JSON 编辑不会保留。已保存方案不变。"
          confirmLabel="重新生成"
          cancelLabel="继续编辑"
          onClose={() => setConfirmRegenerate(null)}
          onConfirm={() => {
            const withFailure = confirmRegenerate;
            setConfirmRegenerate(null);
            generate(withFailure);
          }}
        />
      )}
    </section>
  );
}

function preparationUserText(requirements: string | undefined, repliedTo?: PreparationExchange) {
  const answers = repliedTo?.answers
    .map((answer) => {
      const question = repliedTo.questions.find((question) => question.id === answer.questionId);
      const value =
        answer.confirmed === undefined
          ? [
              ...(answer.values ?? []).map((value) => `• ${displayUserTerms(value, true)}`),
              answer.text,
            ]
              .filter(Boolean)
              .join('\n')
          : [answer.confirmed ? '同意' : '不同意', answer.text].filter(Boolean).join('\n');
      return `${displayUserTerms(question?.prompt ?? '回答', true)}\n${value}`;
    })
    .join('\n\n');
  return [answers, requirements].filter(Boolean).join('\n\n') || '请分析项目并提出准备建议。';
}

function describeChanges(before: Draft, after: Draft): string[] {
  const labels: Record<string, string> = {
    workingDirectory: '工作目录',
    prepareCommand: '准备命令',
    startCommand: '启动命令',
    servicePort: '应用端口',
    healthPath: '健康检查路径',
    healthTimeoutSeconds: '健康检查等待时间',
    composeFile: 'Compose 文件',
    composeServices: '服务列表',
    applicationService: '应用服务',
    commandService: '测试工具服务',
    initializationSteps: '初始化步骤',
    preparationChecks: '数据与账号核验',
  };
  const changes = Object.entries(labels)
    .filter(
      ([key]) =>
        JSON.stringify(before.runtime[key as keyof Draft['runtime']]) !==
        JSON.stringify(after.runtime[key as keyof Draft['runtime']]),
    )
    .map(([, label]) => `调整${label}`);
  if (
    JSON.stringify(before.generatedDefinition.preparation) !==
    JSON.stringify(after.generatedDefinition.preparation)
  )
    changes.unshift('更新测试范围、数据或身份准备说明');
  for (const file of after.generatedDefinition.files) {
    const previous = before.generatedDefinition.files.find((entry) => entry.path === file.path);
    if (!previous) changes.push(`新增文件 ${file.path}`);
    else if (previous.content !== file.content) changes.push(`修改文件 ${file.path}`);
  }
  for (const file of before.generatedDefinition.files)
    if (!after.generatedDefinition.files.some((entry) => entry.path === file.path))
      changes.push(`移除文件 ${file.path}`);
  return changes;
}
