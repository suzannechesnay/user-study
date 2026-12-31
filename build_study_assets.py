#!/usr/bin/env python3
"""Builds the runtime assets for the reVISit study.

Usage: python build_study_assets.py [--dry-run]
"""

import json
import os
import sys
from collections import defaultdict, Counter

#from export_parameters import count_connected_clusters

STUDY_ASSETS = 'public/user-study/assets/graphs'  

# Study id -> file stem of the source drawing output, without the
# '_condition-<c>.json' suffix. Fill to match your actual filenames.
GRAPH_SOURCES = {
    # small graphs
    'g01': "n30_l2_p4",
    'g02': "n30_l2_p5",
    'g03': "n30_l2_p6",
    'g04': "n30_l2_p7",
    'g05': "n30_l2_p8",
    'g06': "n30_l3_p6_1",
    'g07': "n30_l3_p6_2",
    'g08': "n30_l3_p6_3",
    'g09': "n30_l3_p6_4",
    'g10': "n30_l3_p8",
    #'g01': 'n41_l4_p9',
    #'g02': 'n42_l3_p10',
    #'g03': 'n49_l4_p10',
    #'g04': 'n52_l3_p7',
    #'g05': 'n60_l3_p9',
    
    # large graphs
    'l01': "n60_l3_p9", 
    'l02': "n60_l4_p8", 
    'l03': "n60_l4_p9", 
    'l04': "n60_l4_p10_1",
    'l05': "n60_l4_p10_2",
    'l06': "n60_l4_p12",
    'l07': "n60_l5_p9_1",
    'l08': "n60_l5_p9_2",
    'l09': "n60_l5_p10",
    'l10': "n60_l5_p11"
    
    #'l01': 'n65_l3_p9',
    #'l02': 'n65_l5_p8',
    #'l03': 'n66_l4_p8',
    #'l04': 'n67_l5_p10',
    #'l05': 'n69_l4_p7'
}

# Where the drawing scripts write, per condition.
SOURCE_DIRS = {
    1: 'drawings/condition-1',
    2: 'drawings/condition-2',
    3: 'drawings/condition-3',
}

# Where the tutorial drawings land (one tiny graph rendered per condition).
TUTORIAL_STEM = 'tutorial' # files: tutorial_condition-<c>.json
TUTORIAL_DIRS = SOURCE_DIRS  

# Highlight node per study id (string node id). For any id missing here the script picks, deterministically, the node with the most distinct foreign clusters and prints a warning, so the choice can be reviewed and pinned.
HIGHLIGHT_NODES = {
    # 'g01': '17',
    # 'G03': '5',
    'g01': '16',
    'g02': '1',
    'g03': '1',
    'g04': '6',
    'g05': '22',
    'g06': '24',
    'g07': '4',
    'g08': '22',
    'g09': '28',
    'g10': '3',
    # large graphs
    'l01': '8',
    'l02': '7',
    'l03': '26',
    'l04': '19',
    'l05': '28',
    'l06': '10',
    'l07': '52',
    'l08': '29',
    'l09': '6',
    'l10': '31',
    'tutorial': 6
}

CONDITIONS = (1, 2, 3)


def node_key(nid):
    try:
        return (0, int(nid))
    except ValueError:
        return (1, nid)


def count_connected_clusters(node, edges, cluster_nodes):
    """Returns how many clusters other than the node's own cluster contain
    at least one neighbor of the node (Q_b)."""
    cluster_of = {n: c for c, ns in cluster_nodes.items() for n in ns}
    own = cluster_of.get(node)
    neighbors = defaultdict(list)
    for u, v in edges:
        neighbors[u].append(v)
        neighbors[v].append(u)
    seen = {cluster_of[m] for m in neighbors[node]
            if cluster_of.get(m) is not None and cluster_of[m] != own}
    return len(seen)

def complete_meta(graph_id, data, warn):
    """Adds meta['highlightNode'] and meta['answers']['Qb'] in place."""
    edges = [(e['source'], e['target']) for e in data.get('edges', [])]
    cluster_nodes = {c['id']: list(c['members']) for c in data.get('clusters', [])}

    node = HIGHLIGHT_NODES.get(graph_id)
    if node is None:
        degrees = {n['id']: count_connected_clusters(n['id'], edges, cluster_nodes)
                   for n in data.get('nodes', [])}
        node = max(sorted(degrees, key=node_key), key=degrees.get)
        warn(f"{graph_id}: no HIGHLIGHT_NODES entry, chose '{node}' "
             f"({degrees[node]} foreign clusters) automatically.")

    meta = data.setdefault('meta', {})
    meta['highlightNode'] = str(node)
    meta.setdefault('answers', {})['Qb'] = count_connected_clusters(
        str(node), edges, cluster_nodes)


def build_feedback(graph_id, data, warn):
    """Adds meta['feedback'] in place: per question, the list of highlight
    specs the component reveals after a wrong practice answer.

    Qa: the tied winning cluster(s) plus every intra-cluster edge of those
        clusters (the edges answer WHY the cluster wins).
    Qb: every foreign cluster the highlight node connects to (cluster marks
        in their own color) plus each connecting edge in the color of the
        cluster it leads to.
    Qc: the tied winning layer(s) plus every intra-layer cross-cluster edge
        of those layers.

    Also warns when a question has several tied correct answers, so the
    graph can be reviewed instead of silently shipping an ambiguous trial.
    Needs meta['nodeLayers'] (written by meta_for since the tie-aware
    update); without it the Qc edge list stays empty and a warning is
    printed."""
    meta = data.get('meta', {})
    answers = meta.get('answers', {})
    answers_all = meta.get('answersAll') or {k: [v] for k, v in answers.items()
                                             if v is not None}
    node_layers = {str(k): v for k, v in meta.get('nodeLayers', {}).items()}
    if not node_layers:
        warn(f"{graph_id}: meta.nodeLayers missing; regenerate the JSON with "
             f"the updated exporters, or the Qc feedback cannot list edges.")
    edges = [e for e in data.get('edges', []) if not e.get('junction')]

    cluster_of, cluster_color = {}, {}
    for c in data.get('clusters', []):
        cluster_color[c['id']] = c.get('color')
        for n in c['members']:
            cluster_of[str(n)] = c['id']

    def eid(e):
        return e.get('id') or f"{e['source']}->{e['target']}"

    def tied_ids(q):
        ids = answers_all.get(q)
        if ids:
            return list(ids)
        single = answers.get(q)
        return [single] if single is not None else []

    fb = {}

    # Qa: winning cluster(s) + all their intra-cluster edges. Each edge spec
    # carries the cluster color as 'halo': the component draws a wide
    # low-opacity underlay in that color under the thickened bar, matching
    # the help example figures.
    qa_ids = tied_ids('Qa')
    specs = [{'type': 'cluster', 'id': cid} for cid in qa_ids]
    for e in edges:
        cu = cluster_of.get(str(e['source']))
        cv = cluster_of.get(str(e['target']))
        if cu is not None and cu == cv and cu in qa_ids:
            specs.append({'type': 'edge', 'id': eid(e),
                          'halo': cluster_color.get(cu)})
    fb['Qa'] = specs

    # Qb: foreign clusters of the highlight node + their connecting edges,
    # each edge in the color of the cluster it leads to.
    p = str(meta.get('highlightNode'))
    own = cluster_of.get(p)
    specs, seen_clusters = [], []
    for e in edges:
        u, v = str(e['source']), str(e['target'])
        if u != p and v != p:
            continue
        other = v if u == p else u
        c = cluster_of.get(other)
        if c is None or c == own:
            continue
        specs.append({'type': 'edge', 'id': eid(e), 'color': cluster_color.get(c)})
        if c not in seen_clusters:
            seen_clusters.append(c)
            specs.append({'type': 'cluster', 'id': c})
    fb['Qb'] = specs

    # Qc: winning layer(s) + all their intra-layer cross-cluster edges.
    qc_ids = tied_ids('Qc')
    specs = [{'type': 'layer', 'id': lid} for lid in qc_ids]
    for e in edges:
        lu = node_layers.get(str(e['source']))
        lv = node_layers.get(str(e['target']))
        if lu is None or lu != lv:
            continue
        cu = cluster_of.get(str(e['source']))
        cv = cluster_of.get(str(e['target']))
        if cu != cv and f'layer-{lu}' in qc_ids:
            specs.append({'type': 'edge', 'id': eid(e)})
    fb['Qc'] = specs

    meta['feedback'] = fb

    for q in ('Qa', 'Qc'):
        if len(answers_all.get(q, [])) > 1:
            warn(f"{graph_id}: {q} has {len(answers_all[q])} tied correct "
                 f"answers ({', '.join(map(str, answers_all[q]))}); review "
                 f"whether this trial should be ambiguous.")


def install(src_path, graph_id, condition, dry):
    with open(src_path) as f:
        data = json.load(f)
    if data is None:
        sys.exit(f'ERROR: {src_path} contains "null"; the drawing script '
                 f'dumped the value None instead of the graph. Re-run the '
                 f'drawing for this graph and check the block that writes '
                 f'the JSON.')
    complete_meta(graph_id, data, warnings.append)
    build_feedback(graph_id, data, warnings.append)
    out = os.path.join(STUDY_ASSETS, f'{graph_id}_condition-{condition}.json')
    if dry:
        print(f'would write {out}')
    else:
        os.makedirs(STUDY_ASSETS, exist_ok=True)
        with open(out, 'w') as f:
            json.dump(data, f, indent=2)
        print(f'wrote {out}')


warnings = []
dry = '--dry-run' in sys.argv

for graph_id, stem in sorted(GRAPH_SOURCES.items(), key=lambda kv: node_key(kv[0])):
    for c in CONDITIONS:
        src = os.path.join(SOURCE_DIRS[c], f'{stem}_condition-{c}.json')
        if not os.path.isfile(src):
            sys.exit(f'ERROR: missing {src}')
        install(src, graph_id, c, dry)

for c in CONDITIONS:
    src = os.path.join(TUTORIAL_DIRS[c], f'{TUTORIAL_STEM}_condition-{c}.json')
    if not os.path.isfile(src):
        sys.exit(f'ERROR: missing {src} (render the tutorial graph in condition {c} first)')
    install(src, 'tutorial', c, dry)

for w in warnings:
    print('WARNING:', w)