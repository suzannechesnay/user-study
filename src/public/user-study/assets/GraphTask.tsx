import { useCallback, useEffect, useMemo, useState } from 'react';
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
  junction?: boolean;
}

/** Visual style knobs; the exporters emit these so the rendering matches the SVG. */
interface GraphStyle {
  fontFamily?: string;
  nodeStrokeWidth?: number;      // thickness of line-shaped nodes
  nodeHitHeight?: number;        // height of the invisible click band around line nodes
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
  nodeHitHeight: 0,
  edgeColor: '#666',
  edgeOpacity: 0.5,
  edgeStrokeWidth: 1,
  layerFill: '#f5f5f5',
  layerFillOpacity: 1,
  layerStroke: '#ddd',
  layerStrokeWidth: 1.2,
  layerRx: 14,
  layerFontSize: 20,
  layerLabelOffset: 4,
  clusterFillOpacity: 0.12,
  clusterStroke: '#888',
  clusterStrokeWidth: 1,
  clusterStrokeDash: '4 3',
  clusterFontSize: 14,
  clusterLabelOffset: 6,
  nodeFontSize: 14,
  nodeLabelPad: 6,
};

/** One exported graph file: geometry, style, and per-graph meta (answers). */
interface GraphData {
  width?: number;
  height?: number;
  minX?: number;
  minY?: number;
  style?: GraphStyle;
  layers?: LayerRect[];
  clusters?: Cluster[];
  nodes: NodeDatum[];
  edges: EdgeDatum[];
  meta?: {
    highlightNode?: string | number;      // Q_b: the node highlighted in advance
    answers?: Record<string, string | number>;  // per question type (first tied id)
    answersAll?: Record<string, (string | number)[]>;  // every id tied for the max
    feedback?: Record<string, HighlightSpec[]>;  // rich reveal specs per question
    nodeLayers?: Record<string, string | number>;  // node id -> layer id (Qc edge counts)
  };
}

interface HighlightSpec {
  type: 'node' | 'cluster' | 'layer' | 'edge';
  id: string;
  color?: string;               // edge highlight stroke; default black
  halo?: string;                // wide low-opacity underlay in the cluster color
}

const QUESTIONS: Record<string, {
  instruction: string;
  clickTarget: 'node' | 'cluster' | 'layer' | 'edge' | null;
  mode: 'click' | 'number';
}> = {
  Qa: {
    instruction: 'Which cluster contains the most edges? Select that cluster by clicking on any of its nodes.',
    clickTarget: 'cluster',
    mode: 'click',
  },
  Qb: {
    instruction: 'To how many other clusters is the highlighted node connected? Type the number below the graph.',
    clickTarget: null,
    mode: 'number',
  },
  Qc: {
    instruction: 'Which layer contains the most edges between clusters? Click on that layer.',
    clickTarget: 'layer',
    mode: 'click',
  },
};

/** Caption below each help example figure, per question type. Edit these
    strings freely; the figure itself varies per condition, the text does not. */
const HELP_TEXTS: Record<string, string> = {
  Qa: 'The green cluster contains five edges which are highlighted here. All the other edges are not contained in the cluster.', 
  Qb: 'The highlighted node in the green cluster is connected to 2 other clusters: to the orange cluster on the left via one edge and to the red cluster in the same layer via two edges. Those edges are highlighted as well.',
  Qc: 'The first layer contains 2 edges between clusters, highlighted here, both between the blue and the orange cluster. Other edges in this graph are either not contained in the first layer (they do not have both endpoints in the layer) or they are not between clusters (they have both endpoints in the same cluster).',
};

interface GraphParams {
  taskid: string;
  clickTarget?: 'node' | 'cluster' | 'layer' | 'edge' | null;
  showLegend?: boolean;
  question?: string;             // 'Qa' | 'Qb' | 'Qc'; drives QUESTIONS
  graphId?: string;              // fetch {studyName}/assets/graphs/{graphId}_condition-{condition}.json
  studyName?: string;            // study folder name, e.g. 'user-study'; set it in the base component
  condition?: string;            // injected by the between-subjects factor
  graphUrl?: string;             // full URL override
  graph?: GraphData;            // inline data (testing); fetched file has the same shape
  highlight?: HighlightSpec;     // persistent outline (tutorial pages, Q_b node)
  feedback?: boolean;           // practice mode: show correct/incorrect
  instruction?: string;         // custom instruction text (tutorial pages)
}

type ClickTarget = NonNullable<Exclude<GraphParams['clickTarget'], null>>;
type Selection = { type: ClickTarget; id: string } | null;

const pointer = { cursor: 'pointer' } as const;
const noPointer = { pointerEvents: 'none' } as const;

/** Parse an answer id like 'cluster-8' or a bare node id like '17' into a
    HighlightSpec. The id is kept VERBATIM (prefix included): every lookup in
    the component keys clusters as 'cluster-N' and layers as 'layer-N', so
    stripping the prefix here would make the fallback reveal (older JSONs
    without meta.feedback) invisible. */
function answerToHighlight(answer: string): HighlightSpec {
  const m = /^(cluster|layer|node|edge)-(.+)$/.exec(answer);
  if (m) return { type: m[1] as HighlightSpec['type'], id: answer };
  return { type: 'node', id: answer };
}

/** Older JSONs (and older build-script output) may carry cluster/layer ids
    without their prefix ('2' instead of 'cluster-2'); every lookup in the
    component uses the full id, so specs are normalized once, centrally. */
function normalizeSpec(h: HighlightSpec): HighlightSpec {
  const pre = h.type === 'cluster' || h.type === 'layer' ? `${h.type}-` : null;
  return pre && !h.id.startsWith(pre) ? { ...h, id: `${pre}${h.id}` } : h;
}

/** Compose the rich correct-answer sentence for the practice feedback, with
    the edge counts computed straight from the graph data (junction dots
    excluded, so bars are counted once). Returns null when the data the
    question needs is missing (older JSONs); the caller then falls back to
    the plain id list. */
function richCorrectText(
  question: string,
  graph: GraphData | null,
  meta: NonNullable<GraphData['meta']>,
): string | null {
  if (!graph) return null;
  const edges = (graph.edges ?? []).filter((e) => !e.junction);
  const nEdges = (n: number) => `${n} ${n === 1 ? 'edge' : 'edges'}`;
  const clusterNum = (id: string) => id.replace(/^cluster-/, '');
  const clusterOf = new Map<string, string>();
  for (const c of graph.clusters ?? []) {
    for (const id of c.members) clusterOf.set(id, c.id);
  }

  if (question === 'Qa') {
    const winners = meta.answersAll?.Qa
      ?? (meta.answers?.Qa !== undefined ? [meta.answers.Qa] : []);
    const parts = winners.map((w) => {
      const members = new Set(
        (graph.clusters ?? []).find((c) => c.id === String(w))?.members ?? []);
      const n = edges.filter((e) => members.has(e.source) && members.has(e.target)).length;
      return `${String(w)} with ${nEdges(n)}`;
    });
    return parts.length > 0 ? parts.join(' or ') : null;
  }

  if (question === 'Qb') {
    const total = meta.answers?.Qb;
    const node = meta.highlightNode !== undefined ? String(meta.highlightNode) : null;
    if (total === undefined || !node) return null;
    const own = clusterOf.get(node);
    const perCluster = new Map<string, number>();
    for (const e of edges) {
      const other = e.source === node ? e.target : (e.target === node ? e.source : null);
      if (other === null) continue;
      const c = clusterOf.get(other);
      if (!c || c === own) continue;
      perCluster.set(c, (perCluster.get(c) ?? 0) + 1);
    }
    const items = [...perCluster.entries()]
      .sort(([a], [b]) => {
        const na = parseInt(clusterNum(a), 10);
        const nb = parseInt(clusterNum(b), 10);
        return (Number.isNaN(na) || Number.isNaN(nb)) ? a.localeCompare(b) : na - nb;
      });
    if (items.length === 0) return `${total}: the node is not connected to any other cluster`;
    const segs = items.map(([c, n]) => `to cluster ${clusterNum(c)} with ${nEdges(n)}`);
    const list = segs.length === 1
      ? segs[0]
      : `${segs.slice(0, -1).join(', ')} and ${segs[segs.length - 1]}`;
    return `${total}: the node is connected ${list}`;
  }

  if (question === 'Qc') {
    const winners = meta.answersAll?.Qc
      ?? (meta.answers?.Qc !== undefined ? [meta.answers.Qc] : []);
    const nodeLayers = meta.nodeLayers;
    if (!nodeLayers || winners.length === 0) return null;
    const parts = winners.map((w) => {
      const lid = String(w).replace(/^layer-/, '');
      const inLayer = new Set(
        Object.entries(nodeLayers)
          .filter(([, l]) => String(l) === lid)
          .map(([id]) => id));
      const n = edges.filter((e) => {
        if (!(inLayer.has(e.source) && inLayer.has(e.target))) return false;
        const ca = clusterOf.get(e.source);
        const cb = clusterOf.get(e.target);
        return ca !== undefined && cb !== undefined && ca !== cb;
      }).length;
      const label = (graph.layers ?? []).find((l) => l.id === String(w))?.label ?? `Layer ${lid}`;
      return `${label} which contains ${nEdges(n)} between clusters`;
    });
    return parts.length > 0 ? parts.join(' or ') : null;
  }

  return null;
}

function GraphTask({ parameters, setAnswer }: StimulusParams<any>) {
  const {
    taskid, question, graphId, studyName, condition, graphUrl, graph: inlineGraph,
    highlight: highlightParam, feedback = false, instruction, showLegend = true,
    clickTarget: clickTargetParam,
  } = parameters as GraphParams;

  const q = question ? QUESTIONS[question] : undefined;
  const mode = q?.mode ?? 'click';
  const clickTarget = clickTargetParam !== undefined ? clickTargetParam : (q?.clickTarget ?? 'node');
  const clickable = mode === 'click' && clickTarget !== null;
  const instructionText = instruction ?? q?.instruction ?? '';

  const [fetched, setFetched] = useState<GraphData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Assets live in the study folder, which the dev server serves from its
  // base path. The page URL contains a participant session segment and
  // cannot be used as a base, so we use Vite's BASE_URL plus the study
  // folder name passed explicitly as a parameter.
  const base = import.meta.env.BASE_URL ?? '/';
  const url = graphUrl
    ?? (graphId && condition
      ? `${base}${studyName ?? 'user-study'}/assets/graphs/${graphId}_condition-${condition}.json`
      : undefined);

  // Context-sensitive example figure: one SVG per condition and question type,
  // e.g. assets/help/help_Qa_condition-1.svg. Only defined when both the
  // between-subjects condition and a question are set (practice + main trials).
  const helpUrl = question && condition
    ? `${base}${studyName ?? 'user-study'}/assets/help/help_${question}_condition-${condition}.svg`
    : undefined;

  useEffect(() => {
    if (!url) return undefined;
    let alive = true;
    setLoadError(null);
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} ${r.statusText}`);
        return r.text();
      })
      .then((text) => {
        // If the file is missing, dev servers answer with the HTML fallback
        // page and HTTP 200; detect that instead of a cryptic JSON.parse error.
        const trimmed = text.slice(0, 200).trim();
        if (trimmed.startsWith('<')) {
          throw new Error('the server returned an HTML page, not JSON. The file is not served at this URL.');
        }
        try {
          return JSON.parse(text) as GraphData;
        } catch (e) {
          throw new Error(`invalid JSON (${(e as Error).message}); the response starts with: ${JSON.stringify(trimmed.slice(0, 60))}`);
        }
      })
      .then((d: GraphData) => { if (alive) setFetched(d); })
      .catch((e) => { if (alive) setLoadError(String(e)); });
    return () => { alive = false; };
  }, [url]);

  const graph = inlineGraph ?? fetched;
  const meta = graph?.meta;

  const S = useMemo(
    () => ({ ...DEFAULT_STYLE, ...graph?.style }),
    [graph?.style],
  );

  const [selected, setSelected] = useState<Selection>(null);
  const [numberValue, setNumberValue] = useState('');
  // Practice reveal: a LIST of specs, because the rich feedback marks
  // several elements at once (clusters plus their edges, or several
  // clusters each with its colored edges).
  const [reveal, setReveal] = useState<HighlightSpec[] | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  // Collapsible example-help panel; the participant opens it only when wanted.
  const [helpOpen, setHelpOpen] = useState(false);

  // Persistent highlight: the explicit parameter, or the Q_b node from meta.
  const highlightSpec = highlightParam
    ?? (question === 'Qb' && meta?.highlightNode !== undefined
      ? { type: 'node' as const, id: String(meta.highlightNode) }
      : undefined);

  const checkAnswer = useCallback((value: string | number) => {
    setAnswer({ status: true, answers: { [taskid]: value } });
    if (feedback && meta?.answers && question) {
      const correct = meta.answers[question];
      const all = meta.answersAll?.[question];
      // Tie-aware: any id tied for the maximum is correct. Qb is a number
      // and has no answersAll entry, so it falls back to the single value.
      const ok = all
        ? all.some((a) => String(a) === String(value))
        : String(value) === String(correct);
      if (ok) {
        setFeedbackMsg('Correct!');
        setReveal(null);
      } else {
        // Rich sentence with edge counts (Qa/Qb/Qc) when the data allows;
        // otherwise the plain id list as before.
        const rich = richCorrectText(question, graph, meta);
        const correctText = rich
          ?? (all && all.length > 0 ? all.join(' or ') : String(correct));
        setFeedbackMsg(rich
          ? `Not correct. The correct answer is ${rich}.`
          : `Not correct. The correct answer is: ${correctText}.`);
        // Rich reveal from meta.feedback (several clusters/layers plus their
        // edges, edges colored per cluster); fall back to marking the single
        // correct element when the JSON predates the feedback extension.
        const fb = meta.feedback?.[question];
        setReveal(fb && fb.length > 0
          ? fb
          : (typeof correct === 'string' ? [answerToHighlight(correct)] : null));
      }
    }
  }, [feedback, meta, question, setAnswer, taskid]);

  const select = useCallback((type: ClickTarget, id: string) => {
    setSelected({ type, id });
    checkAnswer(id);
  }, [checkAnswer]);

  const posById = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph?.nodes]);

  // Node -> cluster id, cluster id -> member node objects, and each node's
  // distance to its nearest neighbor (drives the size of the cluster marks).
  const clusterOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of graph?.clusters ?? []) {
      for (const id of c.members) m.set(id, c.id);
    }
    return m;
  }, [graph?.clusters]);

  const membersOf = useMemo(() => {
    const m = new Map<string, NodeDatum[]>();
    for (const c of graph?.clusters ?? []) {
      m.set(c.id, c.members
        .map((id) => posById.get(id))
        .filter((n): n is NonNullable<typeof n> => Boolean(n)));
    }
    return m;
  }, [graph?.clusters, posById]);

  const nearestDist = useMemo(() => {
    const nodes = graph?.nodes ?? [];
    const m = new Map<string, number>();
    for (const a of nodes) {
      let best = Infinity;
      for (const b of nodes) {
        if (b.id === a.id) continue;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < best) best = d;
      }
      m.set(a.id, Number.isFinite(best) ? best : 1);
    }
    return m;
  }, [graph?.nodes]);

  if (!graph) {
    return (
      <div style={{ width: '100%', textAlign: 'center', padding: 24, color: '#888' }}>
        {url ? (loadError ? `Could not load graph from ${url} (${loadError}).` : 'Loading graph…') : 'No graph data provided.'}
      </div>
    );
  }

  const xs = graph.nodes.map((n) => n.x);
  const ys = graph.nodes.map((n) => n.y);
  const width = graph.width ?? Math.ceil(Math.max(...xs) + 30);
  const height = graph.height ?? Math.ceil(Math.max(...ys) + 30);

  const outlineW = Math.max(S.nodeStrokeWidth, S.layerStrokeWidth);

  // Rendered between edges and nodes, so drawn elements cover the middle of
  // the outline and only a black rim stays visible. The reveal contributes
  // several specs at once (practice feedback); all are flattened here.
  const highlightElements = [
    ...(highlightSpec ? [highlightSpec] : []),
    ...(reveal ?? []),
  ].map(normalizeSpec);

  // Qc correction only: while the wrong-answer reveal for the layer question
  // is showing, the revealed layer's intra-layer edges keep full opacity and
  // gain a green halo (matching the green layer outline), while every other
  // edge fades to 40% opacity, including intra-cluster edges and their
  // junction dots, so the correct layer's edges stand out at a glance.
  const qcReveal = feedback && reveal !== null && question === 'Qc';
  const revealedEdgeIds = new Set(
    (reveal ?? []).filter((h) => h.type === 'edge').map((h) => h.id),
  );

  return (
    <div style={{ width: '100%' }}>
      {instructionText && (
        <p style={{ textAlign: 'center', fontSize: 18, margin: '0 0 12px 0' }}>
          {instructionText}
        </p>
      )}
      <svg
        viewBox={`${graph.minX ?? 0} ${graph.minY ?? 0} ${width} ${height}`}
        style={{ width: '100%', maxWidth: 900, display: 'block', margin: '0 auto', fontFamily: S.fontFamily }}
      >
        {/* Layers (clickable) */}
        {(graph.layers ?? []).map((l) => (
          <g key={l.id} onClick={clickable && clickTarget === 'layer' ? () => select('layer', l.id) : undefined}
             style={clickable && clickTarget === 'layer' ? pointer : noPointer}>
            {/* A selected layer gets a 3x black outline; while a wrong-answer
                reveal is active (practice feedback), the participant's own
                wrong selection turns red at 50% opacity so it reads as the
                incorrect pick next to the green correct layer. */}
            <rect x={l.x} y={l.y} width={l.width} height={l.height} rx={S.layerRx}
                  fill={S.layerFill} fillOpacity={S.layerFillOpacity}
                  stroke={selected?.type === 'layer' && selected.id === l.id
                    ? (feedback && reveal ? '#d32f2f' : '#000')
                    : S.layerStroke}
                  strokeOpacity={selected?.type === 'layer' && selected.id === l.id
                    && feedback && reveal ? 0.5 : 1}
                  strokeWidth={selected?.type === 'layer' && selected.id === l.id ? S.layerStrokeWidth * 3 : S.layerStrokeWidth} />
            {l.label && (
              <text x={l.x + l.width / 2} y={l.y - S.layerLabelOffset} textAnchor="middle"
                    fontSize={S.layerFontSize} fill="#888" fontStyle="italic">
                {l.label}
              </text>
            )}
          </g>
        ))}

        {/* Cluster marks: small per-node discs or boxes in the cluster color
            at 20% opacity, drawn only for the selected cluster and for
            tutorial/practice-highlighted clusters. A cluster is chosen by
            clicking any of its nodes (see the node rendering below), so
            overlapping cluster regions can never swallow each other's clicks
            and foreign nodes in between are never marked. */}
        {(() => {
          const marked = new Set<string>([
            ...(selected?.type === 'cluster' ? [selected.id] : []),
            ...highlightElements.filter((h) => h.type === 'cluster').map((h) => h.id),
          ]);
          if (marked.size === 0) return null;
          // Vertical node spacing (node_vsep): both layered exporters emit
          // the click-band height as 0.9 * node_vsep, so the true spacing is
          // recoverable from the style. A mark exactly one spacing thick
          // tiles the cluster: adjacent nodes' marks touch edge to edge
          // instead of overlapping in dense graphs or leaving gaps in sparse
          // ones. JSONs without the value fall back to the fixed sizes.
          const vsep = S.nodeHitHeight > 0 ? S.nodeHitHeight / 0.9 : 0;
          return [...marked].map((cid) => {
            const color = (graph.clusters ?? []).find((c) => c.id === cid)?.color ?? '#888';
            return (membersOf.get(cid) ?? []).map((n) => {
              const d = nearestDist.get(n.id) ?? 1;
              const longLine = n.shape === 'line' && (n.half ?? 10) > 0.25 * d;
              if (longLine) {
                // Condition 3: thick round-capped line along the node, as
                // thick as the node spacing, so the mark's ends are rounded
                // exactly like the node highlight (a rectangle would show
                // hard, cut-off vertical edges).
                const half = n.half ?? 10;
                return (
                  <line key={`mk-${cid}-${n.id}`} x1={n.x - half} y1={n.y}
                        x2={n.x + half} y2={n.y}
                        stroke={color} strokeWidth={vsep || S.nodeStrokeWidth * 5}
                        strokeLinecap="round" strokeOpacity={0.4}
                        style={noPointer} />
                );
              }
              if (n.shape === 'line') {
                // Condition 2: filled square, side as tall as the node
                // spacing, so vertically adjacent marks touch.
                const side = vsep || S.nodeStrokeWidth * 2.5;
                return (
                  <rect key={`mk-${cid}-${n.id}`} x={n.x - side / 2} y={n.y - side / 2}
                        width={side} height={side} fill={color} fillOpacity={0.2}
                        style={noPointer} />
                );
              }
              // Condition 1: disc of the same size for every node,
              // diameter 3x the node diameter.
              const r = (n.r ?? 7) * 3;
              return (
                <circle key={`mk-${cid}-${n.id}`} cx={n.x} cy={n.y} r={r}
                        fill={color} fillOpacity={0.4} style={noPointer} />
              );
            });
          });
        })()}

        {/* Edges */}
        {graph.edges.map((e) => {
          if (e.junction) return null; // junction dots: drawn after the nodes, above them
          const a = posById.get(e.source);
          const b = posById.get(e.target);
          const id = e.id ?? `${e.source}->${e.target}`;
          if (e.path) {
            return (
              <g key={id}
                 onClick={clickable && clickTarget === 'edge' ? () => select('edge', id) : undefined}
                 style={clickable && clickTarget === 'edge' ? pointer : noPointer}>
                <path d={e.path} fill="none" stroke={e.stroke ?? S.edgeColor}
                      strokeOpacity={qcReveal && !revealedEdgeIds.has(id) ? 0.4 : S.edgeOpacity} strokeWidth={e.strokeWidth ?? S.edgeStrokeWidth} />
                {clickable && clickTarget === 'edge' && (
                  <path d={e.path} fill="none" stroke="transparent" strokeWidth={Math.max(e.strokeWidth ?? S.edgeStrokeWidth, 10)} />
                )}
              </g>
            );
          }
          if (!a || !b) return null;
          return (
            <g key={id}
               onClick={clickable && clickTarget === 'edge' ? () => select('edge', id) : undefined}
               style={clickable && clickTarget === 'edge' ? pointer : noPointer}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={e.stroke ?? S.edgeColor}
                    strokeOpacity={qcReveal && !revealedEdgeIds.has(id) ? 0.4 : S.edgeOpacity} strokeWidth={e.strokeWidth ?? S.edgeStrokeWidth} />
              {clickable && clickTarget === 'edge' && (
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={10} />
              )}
            </g>
          );
        })}

        {/* Persistent highlights (tutorial and practice feedback) */}
        {highlightElements.map((h) => {
          if (h.type === 'node') {
            const n = posById.get(h.id);
            if (!n) return null;
            // Same mark technique as the cluster marks (disc / square / box in
            // the node color at 20%), plus a black outline. The node itself
            // is drawn afterwards on top, so only the rim stays visible.
            const d = nearestDist.get(n.id) ?? 1;
            const longLine = n.shape === 'line' && (n.half ?? 10) > 0.25 * d;
            if (longLine) {
              const half = n.half ?? 10;
              // Highlight as a thick round-capped line along the node: the
              // round caps extend softly beyond both ends (a rectangle would
              // show hard, cut-off vertical edges). The node itself is drawn
              // afterwards on top with butt caps and stays unchanged.
              return (
                <line key={`hl-${h.type}-${h.id}`} x1={n.x - half} y1={n.y}
                      x2={n.x + half} y2={n.y}
                      stroke={n.color} strokeWidth={S.nodeStrokeWidth * 5}
                      strokeLinecap="round" strokeOpacity={0.5} style={noPointer} />
              );
            }
            if (n.shape === 'line') {
              const side = S.nodeStrokeWidth * 2;
              return (
                <rect key={`hl-${h.type}-${h.id}`} x={n.x - side / 2} y={n.y - side / 2}
                      width={side} height={side} fill={n.color} fillOpacity={0.4}
                      stroke="#000" strokeWidth={S.nodeStrokeWidth * 0.1}
                      style={noPointer} />
              );
            }
            return (
              <circle key={`hl-${h.type}-${h.id}`} cx={n.x} cy={n.y} r={(n.r ?? 7) * 3}
                      fill={n.color} fillOpacity={0.2}
                      stroke="#000" strokeWidth={Math.max(S.nodeStrokeWidth * 1.5, (n.r ?? 7) * 0.15)}
                      style={noPointer} />
            );
          }
          if (h.type === 'cluster') {
            // Cluster highlights are drawn as per-node marks in the cluster
            // marks block above; nothing to outline here.
            return null;
          }
          if (h.type === 'layer') {
            const l = (graph.layers ?? []).find((lr) => lr.id === h.id);
            if (!l) return null;
            // The correct answer gets a thicker outline than the selected
            // answer (3x, drawn in the layers block below the edges) plus a
            // wide low-opacity halo behind it, so it stands out from the
            // edges and from the participant's own selection. When the spec
            // comes from a wrong-answer reveal (practice feedback), outline
            // and halo are green; the persistent tutorial highlight stays
            // black, like every other tutorial highlight.
            const green = (reveal ?? []).some((r) => r === h);
            const col = green ? '#1a7f37' : '#000';
            return (
              <g key={`hl-${h.type}-${h.id}`}>
                <rect x={l.x} y={l.y} width={l.width} height={l.height} rx={S.layerRx}
                      fill="none" stroke={col} strokeWidth={S.layerStrokeWidth * 12}
                      strokeOpacity={0.15} style={noPointer} />
                <rect x={l.x} y={l.y} width={l.width} height={l.height} rx={S.layerRx}
                      fill="none" stroke={col} strokeWidth={S.layerStrokeWidth * 5}
                      style={noPointer} />
              </g>
            );
          }
          const e = graph.edges.find((ed) => (ed.id ?? `${ed.source}->${ed.target}`) === h.id);
          if (!e) return null;
          // A bit thicker than the edge itself (like the help example
          // figures), plus an optional wide low-opacity halo underneath in
          // the cluster color (4x the width, 20% opacity) when the spec
          // carries one (Qa feedback). h.color overrides the stroke for
          // Qb feedback edges; the default is black. During a Qc correction
          // the revealed intra-layer edges get a green halo even though the
          // build script puts none in the spec.
          const baseW = e.strokeWidth ?? S.edgeStrokeWidth;
          const sw = baseW * 2.5;
          const haloCol = h.halo ?? (qcReveal ? '#1a7f37' : undefined);
          if (e.path) {
            return (
              <g key={`hl-${h.id}`}>
                {haloCol && (
                  <path d={e.path} fill="none" stroke={haloCol} strokeWidth={baseW * 4}
                        strokeLinecap="round" strokeOpacity={0.2} style={noPointer} />
                )}
                <path d={e.path} fill="none" stroke={h.color ?? '#000'}
                      strokeWidth={sw} strokeLinecap="round" style={noPointer} />
              </g>
            );
          }
          const a = posById.get(e.source);
          const b = posById.get(e.target);
          if (!a || !b) return null;
          return (
            <g key={`hl-${h.id}`}>
              {haloCol && (
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={haloCol}
                      strokeWidth={baseW * 4} strokeLinecap="round"
                      strokeOpacity={0.2} style={noPointer} />
              )}
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    stroke={h.color ?? '#000'} strokeWidth={sw}
                    strokeLinecap="round" style={noPointer} />
            </g>
          );
        })}

        {/* Nodes (clickable; in cluster questions, clicking a node selects
            the cluster it belongs to) */}
        {graph.nodes.map((n) => {
          const isSelected = selected?.type === 'node' && selected.id === n.id;
          const nodeClickable = clickable && clickTarget === 'node';
          const clusterClickable = clickable && clickTarget === 'cluster' && clusterOf.has(n.id);
          const nodeClick = nodeClickable
            ? () => select('node', n.id)
            : clusterClickable
              ? () => select('cluster', clusterOf.get(n.id)!)
              : undefined;
          const nodeActive = nodeClickable || clusterClickable;
          if (n.shape === 'line') {
            const half = n.half ?? 10;
            const hitPad = S.nodeStrokeWidth * 2;
            const hitH = S.nodeHitHeight || S.nodeStrokeWidth * 8;
            return (
              <g key={n.id}
                 onClick={nodeClick}
                 style={nodeActive ? pointer : noPointer}>
                {nodeActive && (
                  <rect x={n.x - half - hitPad} y={n.y - hitH / 2}
                        width={2 * half + 2 * hitPad} height={hitH} fill="transparent" />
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
                        fill="#222" dominantBaseline="middle" pointerEvents="none"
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
               onClick={nodeClick}
               style={nodeActive ? pointer : noPointer}>
              {nodeActive && (
                <circle cx={n.x} cy={n.y} r={(n.r ?? 7) * 2.4} fill="transparent" />
              )}
              <circle cx={n.x} cy={n.y} r={n.r ?? 7}
                      fill={n.color}
                      stroke={isSelected ? '#000' : n.color}
                      strokeWidth={isSelected ? S.nodeStrokeWidth * 1.8 : S.nodeStrokeWidth} />
            </g>
          );
        })}

        {/* Intra-cluster junction dots: black, above the node lines,
            rendered as dots via round linecap, never clickable. When the
            parent bar is highlighted, the dots scale with it so the
            attachment points stay proportional to the thicker bar. */}
        {(() => {
          const hlPairs = new Set(highlightElements
            .filter((h) => h.type === 'edge')
            .map((h) => h.id));
          return graph.edges.filter((e) => e.junction).map((e) => {
            const scaled = hlPairs.has(`${e.source}->${e.target}`);
            const w = (e.strokeWidth ?? S.edgeStrokeWidth) * (scaled ? 2.5 : 1);
            return (
              <path key={`j-${e.id}`} d={e.path} fill="none" stroke={e.stroke ?? '#000'}
                    strokeWidth={w} strokeLinecap="round"
                    strokeOpacity={qcReveal ? 0.4 : 1} style={noPointer} />
            );
          });
        })()}
      </svg>

      {/* Number input for count questions (Q_b) */}
      {mode === 'number' && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginTop: 12 }}>
          <label htmlFor={`${taskid}-number`} style={{ fontSize: 16 }}>
            Number of connected clusters:
          </label>
          <input
            id={`${taskid}-number`}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={numberValue}
            onChange={(ev) => {
              // Plain text with a digit filter: no spinner arrows, so the
              // answer must be typed. Arrow keys move the caret instead of
              // stepping through values that would trigger wrong-answer
              // feedback on the way to the intended number.
              const digits = ev.target.value.replace(/[^0-9]/g, '');
              setNumberValue(digits);
              if (digits !== '') checkAnswer(digits);
            }}
            style={{ fontSize: 16, width: 72, padding: '2px 6px' }}
          />
        </div>
      )}

      {/* Practice feedback */}
      {feedbackMsg && (
        <p style={{ textAlign: 'center', fontSize: 16, margin: '12px 0 0 0' }}>
          {feedbackMsg}
        </p>
      )}

      {/* Legend of cluster colors */}
      {showLegend && (graph.clusters ?? []).length > 0 && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', justifyContent: 'center', marginTop: 30 }}>
          {graph.clusters!.map((c) => (
            <span key={c.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
              <span style={{ width: 12, height: 12, borderRadius: 2, background: c.color ?? '#888', display: 'inline-block' }} />
              {c.label ?? c.id}
            </span>
          ))}
        </div>
      )}

      {/* Context-sensitive example figure. The button sits BELOW the graph
          and legend, deliberately small and muted, so participants read the
          question first and open the example only when they feel they need
          it. One SVG per condition and question type. */}
      {helpUrl && (
        <div style={{ textAlign: 'center', marginTop: 20 }}>
          <button type="button" onClick={() => setHelpOpen((v) => !v)}
                  style={{ fontSize: 13, color: '#666', background: 'transparent',
                           border: '1px solid #ccc', borderRadius: 4,
                           padding: '2px 10px', cursor: 'pointer' }}>
            {helpOpen ? 'Hide example' : 'Show an example'}
          </button>
        </div>
      )}
      {helpUrl && helpOpen && (
        <div>
          <img src={helpUrl} alt="Example figure for this question type"
               style={{ display: 'block', maxWidth: 720, width: '100%',
                        margin: '12px auto 4px auto' }} />
          {HELP_TEXTS[question!] && (
            <p style={{ textAlign: 'center', fontSize: 16, margin: '0 0 12px 0' }}>
              {HELP_TEXTS[question!]}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default GraphTask;