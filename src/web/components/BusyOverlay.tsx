import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';

/** Blocking task feedback. Only explicit cancellation can stop the background task. */
export function BusyOverlay({
  title,
  children,
  startedAt,
  stopping = false,
  stopDisabled = false,
  onStop,
  stopLabel = '停止任务',
  assistant = false,
  activity,
  detail,
}: {
  title: string;
  children?: ReactNode;
  assistant?: boolean;
  activity?: ReactNode;
  detail?: string;
  startedAt?: string;
  stopping?: boolean;
  stopDisabled?: boolean;
  onStop: () => void;
  stopLabel?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    const timer = assistant ? undefined : setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      element.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [assistant]);
  const elapsed = startedAt ? Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000)) : null;
  return (
    <dialog
      ref={dialog}
      className={`confirm-dialog busy-overlay${assistant ? ' busy-overlay-assistant' : ''}`}
      aria-labelledby={titleId}
      aria-modal="true"
      onCancel={(event) => event.preventDefault()}
    >
      {assistant ? (
        <>
          <h2 id={titleId} className="visually-hidden">
            {title}
          </h2>
          <div className="busy-assistant-stage">
            <img
              className="busy-assistant-character"
              src="/brand/assistant/thinking-ui.webp"
              alt=""
            />
            <div className="busy-assistant-thought">
              <svg viewBox="-20 0 380 220" aria-hidden="true" focusable="false">
                <path d="M54 160C22 158 11 135 28 115C6 86 27 54 60 56C68 24 111 14 137 39C164 12 203 21 217 43C252 19 290 34 293 64C330 54 352 79 339 108C359 130 344 161 313 161C285 184 242 177 226 165C195 187 152 184 132 166C105 184 71 178 54 160Z" />
                <circle cx="12" cy="160" r="10" />
                <circle cx="-8" cy="183" r="5" />
              </svg>
              <div className="busy-assistant-thought-copy" role="status" aria-live="polite">
                <span>{activity || '正在分析…'}</span>
                {detail && detail !== activity && (
                  <small className="busy-assistant-detail" title={detail}>
                    {detail}
                  </small>
                )}
                <span className="busy-assistant-loading" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="busy-overlay-signal" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <h2 id={titleId}>{title}</h2>
        </>
      )}
      <div role="status" aria-live="polite">
        {children}
      </div>
      <div className="busy-overlay-footer">
        {!assistant && (
          <span>
            {elapsed !== null && Number.isFinite(elapsed)
              ? `已用时 ${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒`
              : '正在处理'}
          </span>
        )}
        <Button
          type="button"
          variant="secondary"
          disabled={stopping || stopDisabled}
          onClick={onStop}
        >
          {stopping ? '正在停止…' : stopLabel}
        </Button>
      </div>
      {!assistant && (
        <p className="busy-overlay-hint">
          处理中暂时锁定页面，避免误操作。关闭或刷新页面不会取消任务。
        </p>
      )}
    </dialog>
  );
}
