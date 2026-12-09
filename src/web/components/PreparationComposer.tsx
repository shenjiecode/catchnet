import { useRef, useState, type ReactNode } from 'react';
import {
  PREPARATION_ATTACHMENT_ACCEPT,
  PREPARATION_ATTACHMENT_LIMIT,
  PREPARATION_ATTACHMENT_BYTES,
  PREPARATION_ATTACHMENT_TOTAL_BYTES,
  type PreparationAttachmentInput,
} from '../../shared/preparation-attachments';
import { Button } from './Button';
import { useAppMessage } from './AppMessageProvider';

export function PreparationComposer({
  value,
  onChange,
  attachments,
  onAttachments,
  disabled,
  working,
  stopping,
  onStop,
  onSubmit,
  children,
  answerStatus,
  compact = true,
  formId = 'preparation-feedback',
}: {
  formId?: string;
  compact?: boolean;
  value: string;
  onChange: (value: string) => void;
  attachments: PreparationAttachmentInput[];
  onAttachments: (value: PreparationAttachmentInput[]) => void;
  disabled: boolean;
  working: boolean;
  stopping: boolean;
  onStop: () => void;
  onSubmit: () => void;
  children?: ReactNode;
  answerStatus?: ReactNode;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const notify = useAppMessage();
  const locked = disabled || reading || working;
  async function addFiles(files: File[]) {
    if (locked || !files.length) return;
    if (files.length + attachments.length > PREPARATION_ATTACHMENT_LIMIT) {
      notify.error('每条消息最多添加 4 个附件');
      return;
    }
    const total = files.reduce(
      (sum, file) => sum + file.size,
      attachments.reduce((sum, file) => sum + (file.data.length * 3) / 4, 0),
    );
    if (
      files.some((file) => file.size > PREPARATION_ATTACHMENT_BYTES) ||
      total > PREPARATION_ATTACHMENT_TOTAL_BYTES
    ) {
      notify.error('单个附件最多 2 MiB，每条消息合计最多 4 MiB');
      return;
    }
    setReading(true);
    try {
      const pending = await Promise.all(
        files.map(async (file) => {
          if (!/\.(png|jpe?g|webp|txt|md|log|json|ya?ml|csv)$/i.test(file.name))
            throw new Error(
              '支持 PNG/JPEG/WebP 图片及 TXT/Markdown/日志/JSON/YAML/CSV；请勿上传秘密',
            );
          const data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('读取附件失败'));
            reader.readAsDataURL(file);
          });
          return { name: file.name, data };
        }),
      );
      onAttachments([...attachments, ...pending]);
      notify.success('附件已添加，发送后交给 AI');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : '读取附件失败');
    } finally {
      setReading(false);
    }
  }
  return (
    <div
      className={`preparation-compose-dock${compact ? ' preparation-compose-dock-compact' : ''}`}
    >
      <form
        id={formId}
        className="preparation-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked) onSubmit();
        }}
      >
        {attachments.length > 0 && (
          <ul className="preparation-pending-attachments">
            {attachments.map((file, index) => (
              <li key={index}>
                {/\.(png|jpe?g|webp)$/i.test(file.name) && (
                  <img
                    src={`data:image/${/\.png$/i.test(file.name) ? 'png' : /\.webp$/i.test(file.name) ? 'webp' : 'jpeg'};base64,${file.data}`}
                    alt={file.name}
                  />
                )}
                <span>{file.name}</span>
                <small>待发送</small>
                <Button
                  type="button"
                  variant="link"
                  disabled={locked}
                  aria-label={`移除附件 ${file.name}`}
                  onClick={() => {
                    onAttachments(attachments.filter((_, i) => i !== index));
                    notify.info('已移除待发送附件');
                  }}
                >
                  ×
                </Button>
              </li>
            ))}
          </ul>
        )}
        <label className="visually-hidden" htmlFor={`${formId}-message`}>
          给罗网发送消息
        </label>
        <textarea
          id={`${formId}-message`}
          rows={compact ? 1 : 2}
          aria-description={
            compact ? '请勿在对话或附件中发送密码、密钥；请使用配置入口。' : undefined
          }
          value={value}
          maxLength={4096}
          disabled={locked}
          onChange={(event) => onChange(event.target.value)}
          placeholder={compact ? '输入消息…' : '描述测试目标，或继续补充…'}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!locked) onSubmit();
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length) {
              event.preventDefault();
              void addFiles(files);
            }
          }}
        />
        {children}
        <div className="preparation-composer-toolbar">
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={PREPARATION_ATTACHMENT_ACCEPT}
            className="visually-hidden"
            tabIndex={-1}
            aria-label="选择图片或附件"
            disabled={locked}
            onChange={(event) => {
              void addFiles(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
          <Button
            type="button"
            variant="secondary"
            className="preparation-attachment-button"
            disabled={locked}
            onClick={() => fileInput.current?.click()}
            aria-label="添加图片或附件"
            title="附加参考材料，请勿包含密码或密钥"
          >
            ＋ 附件
          </Button>
          {(!compact || reading) && (
            <small>{reading ? '读取附件…' : 'Enter 发送 · Shift+Enter 换行'}</small>
          )}
          <div className="preparation-send-group">
            {answerStatus}
            {working ? (
              <Button type="button" variant="secondary" disabled={stopping} onClick={onStop}>
                {stopping ? '正在停止…' : '停止'}
              </Button>
            ) : (
              <Button type="submit" disabled={locked}>
                发送
              </Button>
            )}
          </div>
        </div>
      </form>
      {!compact && (
        <p className="preparation-composer-hint">
          附件仅供分析；密码与配置文件请使用配置入口。发送不会自动保存或运行测试。
        </p>
      )}
    </div>
  );
}
