import { useId, useMemo } from 'react';
import { Graph, layout, type GraphLabel, type NodeLabel, type EdgeLabel } from '@dagrejs/dagre';
import {
  parseVisualDiagram,
  resultDistribution,
  type VisualDiagram,
  type VisualEdge,
} from '../../shared/visual-explanation';

function wrap(text: string, size = 14): string[] {
  const chars = Array.from(text);
  return Array.from({ length: Math.max(1, Math.ceil(chars.length / size)) }, (_, i) =>
    chars.slice(i * size, (i + 1) * size).join(''),
  );
}
function SvgText({ text, x, y }: { text: string; x: number; y: number }) {
  const lines = wrap(text);
  return (
    <text x={x} y={y} textAnchor="middle">
      {lines.map((line, i) => (
        <tspan key={i} x={x} dy={i ? 19 : -(lines.length - 1) * 9.5}>
          {line}
        </tspan>
      ))}
    </text>
  );
}
function flowLayout(diagram: Extract<VisualDiagram, { kind: 'flow' }>) {
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true });
  graph.setGraph({
    rankdir: diagram.direction === 'TD' ? 'TB' : 'LR',
    nodesep: 28,
    ranksep: 62,
    marginx: 28,
    marginy: 28,
  });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of diagram.nodes) {
    const lines = wrap(node.label).length;
    graph.setNode(node.id, {
      width: node.decision ? 280 : 220,
      height: node.decision ? Math.max(120, lines * 36 + 80) : Math.max(58, lines * 19 + 30),
    });
  }
  diagram.edges.forEach((edge, i) =>
    graph.setEdge(
      edge.from,
      edge.to,
      {
        width: edge.label ? 190 : 0,
        height: edge.label ? wrap(edge.label).length * 19 + 8 : 0,
        labelpos: 'c',
      },
      String(i),
    ),
  );
  layout(graph);
  const bounds = graph.graph();
  if (!Number.isFinite(bounds.width) || !Number.isFinite(bounds.height))
    throw new Error('图表布局失败');
  return { graph, width: bounds.width!, height: bounds.height! };
}

/** All SVG elements/attributes are owned by React; input is never inserted as markup. */
export function VisualExplanation({ source }: { source: string }) {
  const id = `visual-${useId().replace(/:/g, '')}`;
  const model = useMemo(() => {
    try {
      const diagram = parseVisualDiagram(source);
      return { diagram, flow: diagram.kind === 'flow' ? flowLayout(diagram) : null, error: '' };
    } catch (error) {
      return {
        diagram: null,
        flow: null,
        error: error instanceof Error ? error.message : '图表暂时无法显示。',
      };
    }
  }, [source]);
  const diagram = model.diagram;
  const title = diagram?.kind === 'sequence' ? '交互顺序' : '流程示意';
  const edges: VisualEdge[] = diagram
    ? diagram.kind === 'flow'
      ? diagram.edges
      : diagram.messages
    : [];
  const actorHeight =
    diagram?.kind === 'sequence'
      ? Math.max(52, ...diagram.actors.map((actor) => wrap(actor.label).length * 19 + 24))
      : 52;
  let sequenceY = actorHeight + 50;
  const sequence =
    diagram?.kind === 'sequence'
      ? diagram.messages.map((edge) => {
          const lines = wrap(edge.label).length;
          const row = {
            edge,
            y: sequenceY + lines * 19,
            labelY: sequenceY + (lines - 1) * 9.5 - 8,
          };
          sequenceY += lines * 19 + (edge.from === edge.to ? 65 : 40);
          return row;
        })
      : [];
  return (
    <figure className="communication-figure">
      <figcaption>{diagram ? title : '图表暂时无法显示'}</figcaption>
      {diagram ? (
        <>
          <div
            className="communication-diagram-scroll"
            tabIndex={0}
            role="region"
            aria-label={`${title}，宽图可横向滚动`}
          >
            {diagram.kind === 'flow' && model.flow ? (
              <svg
                width={model.flow.width}
                height={model.flow.height}
                viewBox={`0 0 ${model.flow.width} ${model.flow.height}`}
                role="img"
                aria-labelledby={`${id}-title`}
              >
                <title id={`${id}-title`}>{title}</title>
                <defs>
                  <marker
                    id={id}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M0 0L10 5L0 10Z" />
                  </marker>
                </defs>
                {diagram.edges.map((edge, i) => {
                  const data = model.flow!.graph.edge({
                    v: edge.from,
                    w: edge.to,
                    name: String(i),
                  });
                  if (!data?.points?.length) return null;
                  return (
                    <g key={i} className="communication-edge">
                      <polyline
                        points={data.points.map((p) => `${p.x},${p.y}`).join(' ')}
                        markerEnd={`url(#${id})`}
                      />
                      {edge.label && <SvgText text={edge.label} x={data.x ?? 0} y={data.y ?? 0} />}
                    </g>
                  );
                })}
                {diagram.nodes.map((node) => {
                  const p = model.flow!.graph.node(node.id)!;
                  const x = p.x!,
                    y = p.y!;
                  return (
                    <g
                      key={node.id}
                      className={`communication-node${node.decision ? ' communication-node-decision' : ''}`}
                    >
                      {node.decision ? (
                        <polygon
                          points={`${x},${y - p.height / 2} ${x + p.width / 2},${y} ${x},${y + p.height / 2} ${x - p.width / 2},${y}`}
                        />
                      ) : (
                        <rect
                          x={x - p.width / 2}
                          y={y - p.height / 2}
                          width={p.width}
                          height={p.height}
                        />
                      )}
                      <SvgText text={node.label} x={x} y={y + 4} />
                    </g>
                  );
                })}
              </svg>
            ) : null}
            {diagram.kind === 'sequence' && (
              <svg
                width={240 + Math.max(0, diagram.actors.length - 1) * 240}
                height={sequenceY + 28}
                role="img"
                aria-labelledby={`${id}-title`}
              >
                <title id={`${id}-title`}>{title}</title>
                <defs>
                  <marker
                    id={id}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M0 0L10 5L0 10Z" />
                  </marker>
                </defs>
                {diagram.actors.map((actor, i) => (
                  <g key={actor.id} className="communication-node">
                    <rect x={i * 240 + 20} y="12" width="200" height={actorHeight} />
                    <SvgText text={actor.label} x={i * 240 + 120} y={12 + actorHeight / 2 + 4} />
                    <line
                      className="communication-lifeline"
                      x1={i * 240 + 120}
                      y1={12 + actorHeight}
                      x2={i * 240 + 120}
                      y2={sequenceY}
                    />
                  </g>
                ))}
                {sequence.map(({ edge, y, labelY }, i) => {
                  const x1 = diagram.actors.findIndex((a) => a.id === edge.from) * 240 + 120;
                  const x2 = diagram.actors.findIndex((a) => a.id === edge.to) * 240 + 120;
                  return (
                    <g key={i} className="communication-edge">
                      <path
                        d={x1 === x2 ? `M${x1} ${y}h52v24h-52` : `M${x1} ${y}H${x2}`}
                        strokeDasharray={edge.dashed ? '6 4' : undefined}
                        markerEnd={`url(#${id})`}
                      />
                      <SvgText
                        text={edge.label}
                        x={x1 === x2 ? x1 + 26 : (x1 + x2) / 2}
                        y={labelY}
                      />
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
          <details>
            <summary>文字说明</summary>
            <ol>
              {edges.map((edge, i) => {
                const nodes = diagram.kind === 'flow' ? diagram.nodes : diagram.actors;
                return (
                  <li key={i}>
                    {nodes.find((n) => n.id === edge.from)?.label} →{' '}
                    {nodes.find((n) => n.id === edge.to)?.label}
                    {edge.label ? `：${edge.label}` : ''}
                  </li>
                );
              })}
              {!edges.length &&
                diagram.kind === 'flow' &&
                diagram.nodes.map((n) => <li key={n.id}>{n.label}</li>)}
            </ol>
          </details>
        </>
      ) : (
        <p role="status">{model.error} 原有文字说明仍保留。</p>
      )}
      <details>
        <summary>图表原文</summary>
        <pre>{source}</pre>
      </details>
    </figure>
  );
}

const RESULT_LABELS = { passed: '通过', failed: '发现问题', blocked: '未完成' } as const;
export function ResultDistribution({
  rows,
  result,
}: {
  rows: readonly { result: string }[] | undefined;
  result: string | null | undefined;
}) {
  const counts = resultDistribution(rows);
  return (
    <figure className="communication-results">
      <figcaption>
        <strong>
          本轮结果：
          {result && Object.hasOwn(RESULT_LABELS, result)
            ? RESULT_LABELS[result as keyof typeof RESULT_LABELS]
            : '尚未提供'}
        </strong>
      </figcaption>
      {!counts ? (
        <p>未提供结构化场景结果。</p>
      ) : !counts.total ? (
        <p>本次没有执行场景。</p>
      ) : (
        <ul aria-label={`本轮共 ${counts.total} 个场景`}>
          {(Object.keys(RESULT_LABELS) as Array<keyof typeof RESULT_LABELS>).map((key) => (
            <li key={key}>
              <span>{RESULT_LABELS[key]}</span>
              <span className="communication-bar-track" aria-hidden="true">
                <span
                  className={`communication-bar communication-bar-${key}`}
                  style={{ width: `${(counts[key] / counts.total) * 100}%` }}
                />
              </span>
              <strong>{counts[key]}</strong>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}
