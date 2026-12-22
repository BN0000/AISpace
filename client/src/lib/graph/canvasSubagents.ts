import { buildSubagentGraph, type SubagentGraphLayout, type SubagentGraphNode } from './subagentGraph';
import type { Session, SubagentSummary } from '../../types';

export const CANVAS_SUBAGENT_LAYOUT: SubagentGraphLayout = {
  nodeWidth: 120, nodeHeight: 28, siblingGap: 12, levelGap: 24,
};

export interface CanvasSubagentActivity {
  id: string;
  sessionId: string;
  sessionName: string;
  item: SubagentGraphNode;
  layout: 'tree' | 'outline';
  position: { x: number; y: number };
}

export interface CanvasSubagentEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  kind: 'spawn' | 'reported' | 'unresolved';
  description: string;
  running: boolean;
  layout: 'tree' | 'outline';
}

export function traceCanvasSubagentPath(edges: readonly CanvasSubagentEdge[], nodeId: string | null) {
  const path = { nodes: new Set<string>(), edges: new Set<string>() };
  if (!nodeId) return path;
  const incoming = new Map(edges.map((edge) => [edge.target, edge]));
  let current = nodeId;
  while (!path.nodes.has(current)) {
    path.nodes.add(current);
    const edge = incoming.get(current);
    if (!edge) break;
    path.edges.add(edge.id);
    current = edge.source;
  }
  return path;
}

interface Size {
  width: number;
  height: number;
}

interface Rect extends Size {
  x: number;
  y: number;
}

type CanvasSession = Pick<Session, 'id' | 'name' | 'kind' | 'position_x' | 'position_y'>;

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width + 24 && b.x < a.x + a.width + 24 &&
    a.y < b.y + b.height + 24 && b.y < a.y + a.height + 24;
}

export function buildCanvasSubagents(
  sessions: readonly CanvasSession[],
  summaries: Record<string, SubagentSummary>,
  sizes: ReadonlyMap<string, Size> = new Map()
): { nodes: CanvasSubagentActivity[]; edges: CanvasSubagentEdge[] } {
  const nodes: CanvasSubagentActivity[] = [];
  const edges: CanvasSubagentEdge[] = [];
  const sizeOf = (session: CanvasSession) => sizes.get(session.id) ?? { width: 220, height: 320 };
  const obstacles: Rect[] = sessions.map((session) => ({
    x: session.position_x, y: session.position_y, ...sizeOf(session),
  }));
  for (const session of [...sessions].sort((a, b) => a.id.localeCompare(b.id))) {
    const summary = summaries[session.id];
    if (session.kind === 'document' || !summary?.subagents.length) continue;
    const graph = buildSubagentGraph(summary.rootSessionId ?? session.id, session.name, summary.subagents, CANVAS_SUBAGENT_LAYOUT);
    const { nodeWidth, nodeHeight } = CANVAS_SUBAGENT_LAYOUT;
    const root = graph.nodes[0];
    const byId = new Map(graph.nodes.map((item) => [item.id, item]));
    const treeWidth = Math.max(...graph.nodes.map((item) => item.position.x)) -
      Math.min(...graph.nodes.map((item) => item.position.x)) + nodeWidth;
    const layout: CanvasSubagentActivity['layout'] = treeWidth > 720 ? 'outline' : 'tree';
    if (layout === 'outline') {
      const children = new Map<string, string[]>(graph.nodes.map((item) => [item.id, []]));
      for (const edge of graph.edges) children.get(edge.source)!.push(edge.target);
      for (const list of children.values()) list.sort().reverse();
      const pending = [root.id];
      let row = 0;
      while (pending.length) {
        const item = byId.get(pending.pop()!)!;
        item.position = item === root ? { x: 0, y: 0 } : {
          x: item.depth * 16,
          y: nodeHeight + CANVAS_SUBAGENT_LAYOUT.levelGap + row++ * (nodeHeight + 8),
        };
        pending.push(...children.get(item.id)!);
      }
    }
    const size = sizeOf(session);
    const nodeId = (id: string) => id === graph.rootId
      ? session.id : `subagent:${encodeURIComponent(session.id)}:${id}`;
    const activities = graph.nodes.filter((item) => item.id !== graph.rootId);
    if (layout === 'outline') activities.sort((a, b) => a.position.y - b.position.y);
    const branch = activities.map((item) => ({
      id: nodeId(item.id), sessionId: session.id, sessionName: session.name, item, layout,
      position: {
        x: size.width / 2 - nodeWidth / 2 + item.position.x - root.position.x,
        y: size.height - nodeHeight + item.position.y,
      },
    }));
    const left = Math.min(...branch.map((node) => node.position.x));
    const top = Math.min(...branch.map((node) => node.position.y));
    const box: Rect = {
      x: session.position_x + left, y: session.position_y + top,
      width: Math.max(...branch.map((node) => node.position.x + nodeWidth)) - left,
      height: Math.max(...branch.map((node) => node.position.y + nodeHeight)) - top,
    };
    let shift = 0;
    // Keep an entire branch together, clear of saved nodes and other branches.
    for (;;) {
      const collisions = obstacles.filter((obstacle) => overlaps(box, obstacle));
      if (!collisions.length) break;
      const distance = Math.max(...collisions.map((obstacle) => obstacle.y + obstacle.height)) + 32 - box.y;
      box.y += distance;
      shift += distance;
    }
    for (const node of branch) node.position.y += shift;
    obstacles.push(box);
    nodes.push(...branch);
    edges.push(...graph.edges.map((edge) => ({
      ...edge,
      id: `subagent-edge:${encodeURIComponent(session.id)}:${edge.id}`,
      source: nodeId(edge.source), target: nodeId(edge.target),
      sourceHandle: edge.source === graph.rootId ? 'subagents' : undefined,
      running: edge.kind === 'spawn' && byId.get(edge.target)?.agent?.status === 'running',
      layout,
    })));
  }
  return { nodes, edges };
}
