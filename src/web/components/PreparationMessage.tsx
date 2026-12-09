import type { ReactNode } from 'react';
import { displayUserTerms } from '../../shared/assistant-presentation';
import type { PreparationAttachment } from '../../shared/preparation-attachments';
import { MarkdownView } from './MarkdownView';

export function PreparationMessage({
  role,
  text,
  attachments = [],
  projectId,
  global = false,
  children,
  current = false,
}: {
  role: 'user' | 'assistant' | 'system';
  text?: string;
  attachments?: PreparationAttachment[];
  projectId: string;
  global?: boolean;
  children?: ReactNode;
  current?: boolean;
}) {
  return (
    <article
      className={`preparation-message preparation-message-${role}`}
      data-current-response={current || undefined}
      aria-label={role === 'user' ? '你的消息' : role === 'assistant' ? '罗网的消息' : '操作记录'}
    >
      <span className="preparation-message-author">
        {role === 'user' ? (
          <span className="preparation-avatar preparation-avatar-user">你</span>
        ) : role === 'assistant' ? (
          <>
            <span className="preparation-avatar preparation-avatar-assistant" aria-hidden="true">
              <img src="/brand/assistant/avatar-ui.webp" alt="" />
            </span>
            <strong>罗网助手</strong>
          </>
        ) : (
          <>
            <span className="preparation-avatar preparation-avatar-system" aria-hidden="true">
              i
            </span>
            <strong>操作记录</strong>
          </>
        )}
      </span>
      <div className="preparation-message-body">
        {text &&
          (role === 'assistant' ? (
            <MarkdownView content={text} label="回复内容" userTerms />
          ) : (
            <p className="preparation-message-text">
              {role === 'user' ? text : displayUserTerms(text)}
            </p>
          ))}
        {attachments.length > 0 && (
          <ul className="preparation-attachments">
            {attachments.map((item) => {
              const url = global
                ? `/api/assistant/attachments/${item.id}`
                : `/api/projects/${projectId}/preparation-attachments/${item.id}`;
              return (
                <li key={item.id}>
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    {item.mimeType.startsWith('image/') && (
                      <img src={url} alt={item.name} loading="lazy" />
                    )}
                    <span>{item.name}</span>
                  </a>
                  <small>
                    {item.imageUnsupported
                      ? '当前助手不支持读图'
                      : item.providedAt
                        ? '已提供给 AI'
                        : '已上传 · 尚未读取'}
                  </small>
                </li>
              );
            })}
          </ul>
        )}
        {children}
      </div>
    </article>
  );
}
