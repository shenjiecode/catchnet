import type { ReactNode } from 'react';
import type {
  PreparationAction,
  PreparationAnswer,
  PreparationQuestion,
} from '../../shared/preparation-dialogue';
import { GLOBAL_ASSISTANT_ACTION_FIELDS } from '../../shared/assistant-fields';
import { displayUserTerms } from '../../shared/assistant-presentation';
import { Button } from './Button';
import { Field } from './FormControls';

const actionLabels: Record<PreparationAction, string> = {
  general: '填写项目资料',
  testing: '设置测试规则',
  execution: '选择运行环境',
  credentials: '填写账号或上传数据',
  automation: '设置触发规则',
  files: '上传配置文件',
  readiness: '查看依赖检查',
  models: '连接 AI',
  github: '配置 GitHub',
  servers: '管理执行服务器',
  browser: '设置浏览器工具',
  'object-storage': '设置对象存储',
  'local-data': '设置数据保留',
  system: '打开系统设置',
  'handoff-global': '配置罗网',
  'initialize-environment': '初始化并验证环境',
  'initialize-scenarios': '准备测试场景',
  'formal-test': '打开发起测试',
};
export type PreparationAnswerDraft = PreparationAnswer & { other?: boolean };

export function PreparationQuestions({
  questions,
  disabled,
  actionsDisabled,
  stale,
  onAction,
  answers,
  onChange,
  renderFields,
}: {
  renderFields?: (question: PreparationQuestion) => ReactNode;
  questions: PreparationQuestion[];
  disabled: boolean;
  actionsDisabled?: boolean;
  stale: boolean;
  onAction: (action: PreparationAction) => void;
  answers: Record<string, PreparationAnswerDraft>;
  onChange: (id: string, value: Partial<PreparationAnswerDraft>) => void;
}) {
  const answer = onChange;
  // Only group adjacent questions. Never reorder the model's questions and actions.
  const groups = questions.reduce<PreparationQuestion[][]>((groups, question) => {
    const previous = groups.at(-1);
    if (question.kind !== 'action' && previous && previous[0].kind !== 'action')
      previous.push(question);
    else groups.push([question]);
    return groups;
  }, []);
  const businessQuestions = questions.filter((question) => question.kind !== 'action');
  return (
    <section className="preparation-questions" aria-label="AI 需要你确认">
      {stale && businessQuestions.length > 0 && (
        <p role="status">准备条件已变化，旧问题不能提交；未发送回答会保留。</p>
      )}
      {groups.map((group) => {
        const action = group[0];
        const fields = action.fields?.length
          ? action.fields
          : GLOBAL_ASSISTANT_ACTION_FIELDS[action.action ?? ''];
        const inline = Boolean(fields?.length && renderFields);
        if (action.kind === 'action')
          return (
            <fieldset
              key={action.id}
              className={`preparation-config-action${inline ? ' preparation-config-action-inline' : ''}`}
              disabled={actionsDisabled ?? disabled}
            >
              <legend className="visually-hidden">{displayUserTerms(action.prompt, true)}</legend>
              {!inline && (
                <span className="preparation-utility-mark" aria-hidden="true">
                  配置
                </span>
              )}
              <div>
                <strong>{displayUserTerms(action.prompt, true)}</strong>
                <p>{displayUserTerms(action.reason, true)}</p>
                {action.recommendation && (
                  <p className="question-recommendation">
                    {displayUserTerms(action.recommendation, true)}
                  </p>
                )}
              </div>
              {inline && renderFields
                ? renderFields({ ...action, fields: [...fields!] })
                : action.action && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => onAction(action.action!)}
                    >
                      {actionLabels[action.action]}
                      <span aria-hidden="true">↓</span>
                    </Button>
                  )}
            </fieldset>
          );
        return (
          <div className="preparation-question-sheet" key={group[0].id}>
            <div className="preparation-question-heading">
              <strong>需要你确认</strong>
            </div>
            {group.map((question) => (
              <fieldset key={question.id} className="question-card" disabled={disabled || stale}>
                <legend>
                  <span className="question-number" aria-hidden="true">
                    {String(businessQuestions.indexOf(question) + 1).padStart(2, '0')}
                  </span>
                  {displayUserTerms(question.prompt, true)}
                  <small aria-hidden="true">
                    {
                      {
                        single: '单选',
                        multiple: '多选',
                        confirm: '确认',
                        text: '补充',
                        action: '',
                      }[question.kind]
                    }
                  </small>
                </legend>
                <p>{displayUserTerms(question.reason, true)}</p>
                {question.recommendation && (
                  <p className="question-recommendation">
                    {displayUserTerms(question.recommendation, true)}
                  </p>
                )}
                {question.kind === 'text' ? (
                  <Field label="你的回答">
                    <textarea
                      rows={2}
                      maxLength={2000}
                      value={answers[question.id]?.text ?? ''}
                      onChange={(event) => answer(question.id, { text: event.target.value })}
                    />
                  </Field>
                ) : (
                  <>
                    <div className="question-options">
                      {(question.kind === 'single' || question.kind === 'multiple') &&
                        question.options?.map((option) => (
                          <label key={option}>
                            <input
                              type={question.kind === 'single' ? 'radio' : 'checkbox'}
                              name={question.id}
                              checked={answers[question.id]?.values?.includes(option) ?? false}
                              onChange={(event) =>
                                answer(question.id, {
                                  ...(question.kind === 'single'
                                    ? { text: undefined, other: false }
                                    : {}),
                                  values:
                                    question.kind === 'single'
                                      ? [option]
                                      : event.target.checked
                                        ? [...(answers[question.id]?.values ?? []), option]
                                        : answers[question.id]?.values?.filter(
                                            (value) => value !== option,
                                          ),
                                })
                              }
                            />
                            <span>{displayUserTerms(option, true)}</span>
                          </label>
                        ))}
                      {question.kind === 'confirm' &&
                        [true, false].map((value) => (
                          <label key={String(value)}>
                            <input
                              type="radio"
                              name={question.id}
                              checked={answers[question.id]?.confirmed === value}
                              onChange={() =>
                                answer(question.id, {
                                  confirmed: value,
                                  text: undefined,
                                  other: false,
                                })
                              }
                            />
                            <span>{value ? '同意这个业务选择' : '不同意，请重新考虑'}</span>
                          </label>
                        ))}
                      <label className="question-other">
                        <input
                          type={question.kind === 'multiple' ? 'checkbox' : 'radio'}
                          name={question.id}
                          checked={Boolean(answers[question.id]?.other)}
                          onChange={(event) =>
                            answer(question.id, {
                              other: event.target.checked,
                              text: undefined,
                              ...(question.kind !== 'multiple'
                                ? { values: undefined, confirmed: undefined }
                                : {}),
                            })
                          }
                        />
                        <span>其他</span>
                      </label>
                    </div>
                    {answers[question.id]?.other && (
                      <Field label="你的其他方案">
                        <input
                          maxLength={2000}
                          value={answers[question.id]?.text ?? ''}
                          onChange={(event) => answer(question.id, { text: event.target.value })}
                          placeholder="说说你的选择或限制…"
                        />
                      </Field>
                    )}
                  </>
                )}
              </fieldset>
            ))}
          </div>
        );
      })}
    </section>
  );
}
