import { useCallback, useMemo, useState } from 'react';
import { StimulusParams } from '../../../store/types';

interface LayerRect {
  id: string;
  label?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Cluster {
  id: string;
  label?: string;
  color?: string;
  members: string[];
  hull?: [number, number][];
  showLabel?: boolean;
}

interface NodeDatum {
  id: string;
  x: number;
  y: number;
  color: string;
  r?: number;
  shape?: 'circle' | 'line';
  half?: number;
  label?: string;
}

interface EdgeDatum {
  id?: string;
  source: string;
  target: string;
  path?: string;
  stroke?: string;
  strokeWidth?: number;
}

/** Visual style knobs; the exporters emit these so the rendering matches the SVG. */
interface GraphStyle {
  fontFamily?: string;
  nodeStrokeWidth?: number;      // thickness of line-shaped nodes
  edgeColor?: string;
  edgeOpacity?: number;
  edgeStrokeWidth?: number;
  layerFill?: string;
  layerFillOpacity?: number;
  layerStroke?: string;
  layerStrokeWidth?: number;
  layerRx?: number;
  layerFontSize?: number;
  layerLabelOffset?: number;
  clusterFillOpacity?: number;
  clusterStroke?: string;
  clusterStrokeWidth?: number;
  clusterStrokeDash?: string;
  clusterFontSize?: number;
  clusterLabelOffset?: number;
  nodeFontSize?: number;
  nodeLabelPad?: number;
}

const DEFAULT_STYLE: Required<GraphStyle> = {
  fontFamily: 'DejaVu Sans, Arial, sans-serif',
  nodeStrokeWidth: 3.5,
  edgeColor: '#666',
  edgeOpacity: 0.5,
  edgeStrokeWidth: 1,
  layerFill: '#f5f5f5',
  layerFillOpacity: 1,
  layerStroke: '#ddd',
  layerStrokeWidth: 1.5,
  layerRx: 14,
  layerFontSize: 14,
  layerLabelOffset: 8,
  clusterFillOpacity: 0.12,
  clusterStroke: '#888',
  clusterStrokeWidth: 1,
  clusterStrokeDash: '4 3',
  clusterFontSize: 14,
  clusterLabelOffset: 6,
  nodeFontSize: 14,
  nodeLabelPad: 6,
};

interface GraphParams {
  taskid: string;
  clickTarget?: 'node' | 'cluster' | 'layer' | 'edge';
  showLegend?: boolean;
  graph: {
    width?: number;
    height?: number;
    style?: GraphStyle;
    layers?: LayerRect[];
    clusters?: Cluster[];
    nodes: NodeDatum[];
    edges: EdgeDatum[];
  };
}

type ClickTarget = NonNullable<GraphParams['clickTarget']>;
type Selection = { type: ClickTarget; id: string } | null;

function convexHull(points: [number, number][]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: number[], a: number[], b: number[]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function expandHull(hull: [number, number][], factor = 1.25): [number, number][] {
  const cx = hull.reduce((s, p) => s + p[0], 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p[1], 0) / hull.length;
  return hull.map(([x, y]) => [cx + (x - cx) * factor, cy + (y - cy) * factor]);
}

const pointer = { cursor: 'pointer' } as const;

function GraphTask({ parameters, setAnswer }: StimulusParams<any>) {
  const { taskid, graph, clickTarget = 'node', showLegend = true } = parameters as GraphParams;
  const S = { ...DEFAULT_STYLE, ...graph.style };
  const [selected, setSelected] = useState<Selection>(null);

  const posById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);

  const clusterShapes = useMemo(() => {
    return (graph.clusters ?? []).map((c) => {
      const raw = c.hull ?? convexHull(c.members.map((id) => {
        const n = posById.get(id);
        if (!n) throw new Error(`Cluster ${c.id} references unknown node ${id}`);
        return [n.x, n.y] as [number, number];
      }));
      const pts = c.hull ?? expandHull(raw);
      return { ...c, pts, points: pts.map((p) => p.join(',')).join(' ') };
    });
  }, [graph.clusters, posById]);

  const select = useCallback((type: ClickTarget, id: string) => {
    setSelected({ type, id });
    setAnswer({ status: true, answers: { [taskid]: id } });
  }, [setAnswer, taskid]);

  const xs = graph.nodes.map((n) => n.x);
  const ys = graph.nodes.map((n) => n.y);
  const width = graph.width ?? Math.ceil(Math.max(...xs) + 30);
  const height = graph.height ?? Math.ceil(Math.max(...ys) + 30);

  return (
    <div style={{ width: '100%' }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', maxWidth: width, display: 'block', margin: '0 auto', fontFamily: S.fontFamily }}
      >
        {/* Layers (clickable) */}
        {(graph.layers ?? []).map((l) => (
          <g key={l.id} onClick={clickTarget === 'layer' ? () => select('layer', l.id) : undefined}
             style={clickTarget === 'layer' ? pointer : undefined}>
            <rect x={l.x} y={l.y} width={l.width} height={l.height} rx={S.layerRx}
                  fill={S.layerFill} fillOpacity={S.layerFillOpacity}
                  stroke={selected?.type === 'layer' && selected.id === l.id ? '#000' : S.layerStroke}
                  strokeWidth={selected?.type === 'layer' && selected.id === l.id ? S.layerStrokeWidth * 2 : S.layerStrokeWidth} />
            {l.label && (
              <text x={l.x + l.width / 2} y={l.y - S.layerLabelOffset} textAnchor="middle"
                    fontSize={S.layerFontSize} fill="#888" fontStyle="italic">
                {l.label}
              </text>
            )}
          </g>
        ))}

        {/* Clusters (clickable hulls) */}
        {clusterShapes.map((c) => (
          <g key={c.id}>
            <polygon points={c.points}
                     fill={c.color ?? '#888'}
                     fillOpacity={selected?.type === 'cluster' && selected.id === c.id ? Math.max(S.clusterFillOpacity, 0.3) : S.clusterFillOpacity}
                     stroke={selected?.type === 'cluster' && selected.id === c.id ? '#000' : S.clusterStroke}
                     strokeWidth={selected?.type === 'cluster' && selected.id === c.id ? Math.max(S.clusterStrokeWidth, 2) : S.clusterStrokeWidth}
                     strokeDasharray={selected?.type === 'cluster' && selected.id === c.id ? undefined : (S.clusterStrokeDash || undefined)}
                     onClick={clickTarget === 'cluster' ? () => select('cluster', c.id) : undefined}
                     style={clickTarget === 'cluster' ? pointer : undefined} />
            {c.showLabel && c.label && (
              <text x={c.pts.reduce((s, p) => s + p[0], 0) / c.pts.length}
                    y={Math.min(...c.pts.map((p) => p[1])) - S.clusterLabelOffset}
                    textAnchor="middle" fontSize={S.clusterFontSize}
                    fill="#666" fontStyle="italic">
                {c.label}
              </text>
            )}
          </g>
        ))}

        {/* Edges */}
        {graph.edges.map((e) => {
          const a = posById.get(e.source);
          const b = posById.get(e.target);
          const id = e.id ?? `${e.source}->${e.target}`;
          if (e.path) {
            return (
              <g key={id}
                 onClick={clickTarget === 'edge' ? () => select('edge', id) : undefined}
                 style={clickTarget === 'edge' ? pointer : undefined}>
                <path d={e.path} fill="none" stroke={e.stroke ?? S.edgeColor}
                      strokeOpacity={S.edgeOpacity} strokeWidth={e.strokeWidth ?? S.edgeStrokeWidth} />
                {clickTarget === 'edge' && (
                  <path d={e.path} fill="none" stroke="transparent" strokeWidth={Math.max(e.strokeWidth ?? S.edgeStrokeWidth, 10)} />
                )}
              </g>
            );
          }
          if (!a || !b) return null;
          return (
            <g key={id}
               onClick={clickTarget === 'edge' ? () => select('edge', id) : undefined}
               style={clickTarget === 'edge' ? pointer : undefined}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={e.stroke ?? S.edgeColor}
                    strokeOpacity={S.edgeOpacity} strokeWidth={e.strokeWidth ?? S.edgeStrokeWidth} />
              {clickTarget === 'edge' && (
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={10} />
              )}
            </g>
          );
        })}

        {/* Nodes (clickable) */}
        {graph.nodes.map((n) => {
          const isSelected = selected?.type === 'node' && selected.id === n.id;
          const clickable = clickTarget === 'node';
          if (n.shape === 'line') {
            const half = n.half ?? 10;
            return (
              <g key={n.id}
                 onClick={clickable ? () => select('node', n.id) : undefined}
                 style={clickable ? pointer : undefined}>
                {clickable && (
                  <rect x={n.x - half - 3} y={n.y - 5} width={2 * half + 6} height={10} fill="transparent" />
                )}
                {isSelected && (
                  <line x1={n.x - half - S.nodeStrokeWidth * 0.8} y1={n.y}
                        x2={n.x + half + S.nodeStrokeWidth * 0.8} y2={n.y}
                        stroke="#000" strokeWidth={S.nodeStrokeWidth * 1.6} strokeLinecap="butt" />
                )}
                <line x1={n.x - half} y1={n.y} x2={n.x + half} y2={n.y}
                      stroke={n.color} strokeWidth={S.nodeStrokeWidth} strokeLinecap="butt" />
                {n.label && (
                  <text x={n.x + half + S.nodeLabelPad} y={n.y} fontSize={S.nodeFontSize}
                        fill="#222" dominantBaseline="middle"
                        paintOrder="stroke" stroke="#fff"
                        strokeWidth={S.nodeFontSize * 0.5} strokeLinejoin="round">
                    {n.label}
                  </text>
                )}
              </g>
            );
          }
          return (
            <g key={n.id}
               onClick={clickable ? () => select('node', n.id) : undefined}
               style={clickable ? pointer : undefined}>
              {clickable && (
                <circle cx={n.x} cy={n.y} r={(n.r ?? 7) + 6} fill="transparent" />
              )}
              <circle cx={n.x} cy={n.y} r={n.r ?? 7}
                      fill={n.color}
                      stroke={isSelected ? '#000' : '#333'}
                      strokeWidth={isSelected ? 3 : 1} />
            </g>
          );
        })}
      </svg>

      {/* Legend of cluster colors */}
      {showLegend && (graph.clusters ?? []).length > 0 && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', justifyContent: 'center', marginTop: 8 }}>
          {graph.clusters!.map((c) => (
            <span key={c.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
              <span style={{ width: 12, height: 12, borderRadius: 2, background: c.color ?? '#888', display: 'inline-block' }} />
              {c.label ?? c.id}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default GraphTask;