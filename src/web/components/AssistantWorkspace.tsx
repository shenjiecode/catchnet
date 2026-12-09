import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AppRoute } from '../app/route';
import { AppLink, NavigationBlockerScope, useNavigation } from '../app/navigation';
import { requestJson, toUserMessage } from '../api';
import { useResource } from '../app/resource';
import type { ProjectReference } from '../project-types';
import type { AssistantAvailability } from '../../shared/assistant';
import { ProjectSettingsPage } from '../pages/project/ProjectSettingsPage';
import { GlobalAssistantChat } from './GlobalAssistantChat';
import { AssistantGate } from './AssistantGate';
import { Button } from './Button';
import { useAppDialog } from './AppDialogProvider';
import { useAppMessage } from './AppMessageProvider';

/** A single project workspace is portalled between page/panel: no duplicate editors or tasks. */
export function AssistantWorkspace({
  route,
  project,
  reloadProjects,
  mayLeave,
  children,
}: {
  route: AppRoute;
  project: ProjectReference | null;
  reloadProjects: () => Promise<void>;
  mayLeave: () => Promise<boolean>;
  children: ReactNode;
}) {
  const navigation = useNavigation(),
    dialog = useAppDialog(),
    notify = useAppMessage();
  const projectId = 'projectId' in route ? route.projectId : null;
  const fullPage = route.name === 'project-settings' || route.name === 'project-readiness';
  const [open, setOpen] = useState(false),
    [scope, setScope] = useState<string | null>(null),
    [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 1100px)').matches);
  const [container] = useState(() => document.createElement('div'));
  const layout = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const updateOffset = () => {
      const node = layout.current;
      if (node)
        node.style.setProperty(
          '--lw-assistant-offset',
          `${Math.max(0, node.getBoundingClientRect().top)}px`,
        );
    };
    updateOffset();
    window.addEventListener('scroll', updateOffset, { passive: true });
    window.addEventListener('resize', updateOffset);
    return () => {
      window.removeEventListener('scroll', updateOffset);
      window.removeEventListener('resize', updateOffset);
    };
  }, [open, route]);
  const pageSlot = useRef<HTMLDivElement>(null),
    panelSlot = useRef<HTMLDivElement>(null),
    pane = useRef<HTMLElement>(null),
    launcher = useRef<HTMLButtonElement>(null),
    closeButton = useRef<HTMLButtonElement>(null);
  const projectPanel = open && scope !== null && scope === projectId;
  const projectVisible = Boolean(projectId && (fullPage || projectPanel));
  useLayoutEffect(() => {
    const target = projectPanel ? panelSlot.current : pageSlot.current;
    if (target && projectVisible) target.appendChild(container);
  }, [container, projectPanel, projectVisible, route.name]);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1100px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (wasOpen.current && !open) launcher.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const previousRoute = useRef(route);
  useEffect(() => {
    if (previousRoute.current !== route) {
      setOpen(false);
      previousRoute.current = route;
    }
  }, [route]);
  const availability = useResource(
    'assistant-onboarding',
    useCallback(
      (signal: AbortSignal) =>
        requestJson<AssistantAvailability>('/api/assistant/status', { signal }),
      [],
    ),
    (c) => toUserMessage(c, '助手状态读取失败'),
  );
  const reloadStatus = availability.reload;
  useEffect(() => {
    window.addEventListener('catchnet:configuration-changed', reloadStatus);
    return () => window.removeEventListener('catchnet:configuration-changed', reloadStatus);
  }, [reloadStatus]);
  async function close() {
    if (!(await mayLeave())) return;
    setOpen(false);
  }
  async function launch(nextScope: string | null = projectId) {
    if (document.querySelector('dialog[open]')) return;
    if (open && scope !== nextScope && !(await mayLeave())) return;
    reloadStatus();
    setScope(nextScope);
    setOpen(true);
    requestAnimationFrame(() => closeButton.current?.focus());
  }
  useEffect(() => {
    const handoff = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      void (async () => {
        if (detail?.kind === 'global') {
          if (
            !(await dialog.confirm({
              title: '转交全站助手？',
              message:
                '全站助手可帮助修改影响全部项目的设置。不会携带项目代码、附件或完整对话；切换后不会自动调用模型或保存配置。',
              confirmLabel: '切换到全站',
            }))
          )
            return;
          await launch(null);
        } else if (detail?.kind === 'test' && detail.projectId === projectId) {
          if (!(await mayLeave())) return;
          sessionStorage.setItem(
            'catchnet:assistant-test-handoff',
            JSON.stringify({ projectId, initialization: detail.initialization === true }),
          );
          setOpen(false);
          navigation.navigate({ name: 'project-test', projectId: detail.projectId });
          notify.info('已转交测试请求页；核对并明确提交后才执行');
        }
      })();
    };
    window.addEventListener('catchnet:assistant-handoff', handoff);
    return () => {
      window.removeEventListener('catchnet:assistant-handoff', handoff);
    };
  });
  return (
    <div ref={layout} className={`assistant-layout${open ? ' assistant-layout-open' : ''}`}>
      <div className="assistant-page">
        {route.name === 'workspace' && availability.value && !availability.value.configured && (
          <section className="assistant-onboarding" aria-label="首次 AI 配置引导">
            <div>
              <strong>{availability.value.title}</strong>
              <p>{availability.value.message}</p>
            </div>
            <Button type="button" variant="secondary" onClick={() => void launch(null)}>
              {availability.value.actionLabel}
            </Button>
          </section>
        )}
        {fullPage && projectPanel ? (
          <div className="assistant-workspace-placeholder">
            <h1>项目准备工作区</h1>
            <p>当前对话已在侧边展开，历史、输入和任务保持同一份。</p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOpen(false);
                requestAnimationFrame(() =>
                  container.querySelector<HTMLElement>('h1,h2,h3')?.focus(),
                );
              }}
            >
              展开为完整工作区
            </Button>
          </div>
        ) : (
          children
        )}
        <div ref={pageSlot} hidden={!fullPage || projectPanel} />
      </div>
      {open && (
        <aside
          ref={pane}
          className="assistant-side-panel"
          aria-label="罗网助手"
          role={narrow ? 'dialog' : 'complementary'}
          aria-modal={narrow || undefined}
          onKeyDown={(event) => {
            if (document.querySelector('dialog[open]')) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              void close();
            }
            if (narrow && event.key === 'Tab') {
              const nodes = [
                ...(pane.current?.querySelectorAll<HTMLElement>(
                  'button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
                ) ?? []),
              ].filter((n) => n.getClientRects().length);
              const first = nodes[0],
                last = nodes.at(-1);
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }
          }}
        >
          <header className="assistant-panel-heading">
            <div className="assistant-panel-toolbar">
              {projectPanel && <span>{project?.displayName ?? '当前项目'}</span>}
              {projectPanel && (
                <Button
                  type="button"
                  variant="link"
                  onClick={() => {
                    if (fullPage) setOpen(false);
                    else
                      navigation.navigate(
                        { name: 'project-settings', projectId: scope!, section: 'workspace' },
                        { preserveScope: scope! },
                      );
                  }}
                >
                  展开到项目工作区
                </Button>
              )}
              {projectId && (
                <Button
                  type="button"
                  variant="link"
                  onClick={() => void launch(scope === null ? projectId : null)}
                >
                  {scope === null ? '回到当前项目' : '配置罗网'}
                </Button>
              )}
              {scope === null && availability.value?.configured && (
                <AppLink
                  className="button button-link button-compact"
                  to={{ name: 'global-settings', section: 'models' }}
                >
                  手动设置 <span aria-hidden="true">↗</span>
                </AppLink>
              )}
            </div>
            <button
              ref={closeButton}
              type="button"
              className="button button-secondary"
              aria-label="关闭助手"
              onClick={() => void close()}
            >
              ×
            </button>
          </header>
          <div className="assistant-panel-content">
            {scope === null ? (
              <AssistantGate>
                <GlobalAssistantChat />
              </AssistantGate>
            ) : (
              <div ref={panelSlot} />
            )}
          </div>
        </aside>
      )}
      {!open && (
        <div className="assistant-launcher-dock">
          <button
            ref={launcher}
            type="button"
            className="assistant-launcher"
            aria-label="打开罗网助手"
            aria-expanded={false}
            onClick={() => void launch()}
          >
            <img
              className="assistant-launcher-character"
              src="/brand/assistant/welcome-ui.webp"
              alt=""
            />
            <img className="assistant-launcher-icon" src="/brand/assistant/avatar-ui.webp" alt="" />
          </button>
        </div>
      )}
      {projectVisible &&
        projectId &&
        createPortal(
          <NavigationBlockerScope scope={projectId}>
            <ProjectSettingsPage
              key={projectId}
              projectId={projectId}
              section={
                route.name === 'project-settings'
                  ? route.section
                  : route.name === 'project-readiness'
                    ? 'readiness'
                    : 'workspace'
              }
              onProjectChanged={reloadProjects}
            />
          </NavigationBlockerScope>,
          container,
          projectId,
        )}
    </div>
  );
}
