import { Children, isValidElement, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { userTermAliases } from '../../shared/assistant-presentation';
import { VisualExplanation } from './VisualExplanation';

const components: Components = {
  table({ children }) {
    return (
      <div
        className="communication-table"
        role="region"
        aria-label="数据表格，可横向滚动"
        tabIndex={0}
      >
        <table>{children}</table>
      </div>
    );
  },
  pre({ children }) {
    const parts = Children.toArray(children);
    const child = parts[0];
    if (
      parts.length === 1 &&
      isValidElement<{ className?: string; children?: ReactNode }>(child) &&
      child.props.className?.split(/\s+/).includes('language-mermaid') &&
      typeof child.props.children === 'string'
    )
      return <VisualExplanation source={child.props.children} />;
    return <pre>{children}</pre>;
  },
  h1({ children }) {
    return <h2 className="markdown-title">{children}</h2>;
  },
  a({ href = '', children }) {
    const external = /^https?:\/\//i.test(href);
    return (
      <a href={href} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
        {children}
      </a>
    );
  },
  img({ alt = '' }) {
    return <span className="markdown-image-placeholder">[图片：{alt || '无替代文本'}]</span>;
  },
};

export function MarkdownView({
  content,
  label,
  userTerms = false,
}: {
  content: string;
  label: string;
  userTerms?: boolean;
}) {
  return (
    <article className="markdown-view" aria-label={label}>
      <Markdown
        remarkPlugins={userTerms ? [remarkGfm, userTermAliases] : [remarkGfm]}
        components={components}
      >
        {content}
      </Markdown>
    </article>
  );
}
