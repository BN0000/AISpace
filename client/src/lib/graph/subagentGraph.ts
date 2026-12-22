import type { Subagent, SubagentLineage } from '../../types';

export const SUBAGENT_NODE_WIDTH = 184;
export const SUBAGENT_NODE_HEIGHT = 88;
const SIBLING_GAP = 28;
const LEVEL_GAP = 56;

export interface SubagentGraphLayout {
  nodeWidth: number;
  nodeHeight: number;
  siblingGap: number;
  levelGap: number;
}

export interface SubagentGraphNode {
  id: string;
  kind: 'session' | 'agent' | 'unresolved';
  name: string;
  agent?: Subagent;
  lineageStatus?: SubagentLineage['status'];
  parentLabel: string;
  detail: string;
  position: { x: number; y: number };
  depth: number;
}

export interface SubagentGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: 'spawn' | 'reported' | 'unresolved';
  description: string;
}

export interface SubagentGraph {
  rootId: string;
  nodes: SubagentGraphNode[];
  edges: SubagentGraphEdge[];
  unresolvedCount: number;
}

export const ancestryLabels: Record<SubagentLineage['status'], string> = {
  root: 'Session child',
  linked: 'Recorded parent',
  unknown: 'Parent unrecorded',
  orphan: 'Parent missing',
  ambiguous: 'Parent ambiguous',
  cycle: 'Ancestry cycle',
};

function rawIdentity(agent: Subagent, sessionId: string): string {
  return agent.id ?? `task:${encodeURIComponent(agent.sourceSessionId ?? sessionId)}:${encodeURIComponent(agent.toolCallId)}`;
}

/** A tree layout with no depth cutoff; unresolved connectors are never spawning claims. */
export function buildSubagentGraph(
  sessionId: string, sessionName: string, subagents: Subagent[], layout: Partial<SubagentGraphLayout> = {}
): SubagentGraph {
  const { nodeWidth = SUBAGENT_NODE_WIDTH, nodeHeight = SUBAGENT_NODE_HEIGHT,
    siblingGap = SIBLING_GAP, levelGap = LEVEL_GAP } = layout;
  const rootId = `session:${encodeURIComponent(sessionId)}`;
  const root: SubagentGraphNode = {
    id: rootId, kind: 'session', name: sessionName, parentLabel: 'Selected session',
    detail: 'Only recorded parent relationships are shown as solid spawning arrows.',
    position: { x: 0, y: 0 }, depth: 0,
  };
  const sorted = [...subagents].sort((a, b) =>
    (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
    rawIdentity(a, sessionId).localeCompare(rawIdentity(b, sessionId)) ||
    a.name.localeCompare(b.name)
  );
  const occurrences = new Map<string, number>();
  const candidates = new Map<string, SubagentGraphNode[]>();
  const agentNodes = sorted.map((agent) => {
    const rawId = rawIdentity(agent, sessionId);
    const occurrence = occurrences.get(rawId) ?? 0;
    occurrences.set(rawId, occurrence + 1);
    const node: SubagentGraphNode = {
      id: `agent:${encodeURIComponent(rawId)}:${occurrence}`,
      kind: 'agent', name: agent.name, agent, lineageStatus: agent.lineage?.status ?? 'unknown',
      parentLabel: 'Parent unrecorded', detail: agent.lineage?.detail ?? '',
      position: { x: 0, y: 0 }, depth: 0,
    };
    const matches = candidates.get(rawId) ?? [];
    matches.push(node);
    candidates.set(rawId, matches);
    return node;
  });
  const byId = new Map([root, ...agentNodes].map((node) => [node.id, node]));
  const parents = new Map<string, string>();
  for (const node of agentNodes) {
    const agent = node.agent!;
    const lineage = agent.lineage;
    if (candidates.get(rawIdentity(agent, sessionId))!.length > 1) {
      node.lineageStatus = 'ambiguous';
      node.detail = 'Duplicate graph identity was reported; these records are kept separate.';
    } else if (lineage?.status === 'root' && lineage.parentId === null) {
      parents.set(node.id, rootId);
    } else if (lineage?.status === 'linked' && lineage.parentId) {
      const matches = candidates.get(lineage.parentId);
      if (matches?.length === 1) {
        parents.set(node.id, matches[0].id);
      } else {
        node.lineageStatus = matches?.length ? 'ambiguous' : 'orphan';
        node.detail = matches?.length ? 'The recorded parent identity is duplicated.' : 'The recorded parent is not available.';
      }
    } else if (lineage?.status === 'root' || lineage?.status === 'linked') {
      node.lineageStatus = 'unknown';
      node.detail = 'The parent reference is incomplete.';
    }
  }

  const done = new Set<string>();
  for (const node of agentNodes) {
    const chain: string[] = [];
    const positions = new Map<string, number>();
    let id: string | undefined = node.id;
    while (id && id !== rootId && !done.has(id)) {
      const cycleAt = positions.get(id);
      if (cycleAt !== undefined) {
        for (const cyclic of chain.slice(cycleAt)) {
          parents.delete(cyclic);
          byId.get(cyclic)!.lineageStatus = 'cycle';
          byId.get(cyclic)!.detail = 'Recorded ancestry is cyclic; no spawning edge is asserted.';
        }
        break;
      }
      positions.set(id, chain.length);
      chain.push(id);
      id = parents.get(id);
    }
    for (const visited of chain) done.add(visited);
  }

  const edges: SubagentGraphEdge[] = [];
  const placeholders = new Map<string, SubagentGraphNode>();
  const addEdge = (source: string, target: string, kind: SubagentGraphEdge['kind'], description: string) => {
    edges.push({ id: `${source}->${target}`, source, target, kind, description });
  };
  let unresolvedCount = 0;
  for (const node of agentNodes) {
    const parent = parents.get(node.id);
    if (parent) {
      node.parentLabel = byId.get(parent)!.name;
      addEdge(parent, node.id, 'spawn', `${node.parentLabel} spawned ${node.name}`);
      continue;
    }
    unresolvedCount++;
    const lineage = node.agent!.lineage;
    const status = node.lineageStatus!;
    const ref = lineage?.parentToolCallId
      ? `tool ${lineage.parentToolCallId}`
      : lineage?.parentAgentId ? `agent ${lineage.parentAgentId}`
        : lineage?.parentSessionId ? `session ${lineage.parentSessionId}`
          : lineage?.parentId;
    const hasMissingRef = status === 'orphan' && !!ref;
    const key = hasMissingRef
      ? JSON.stringify([lineage?.parentSessionId ?? node.agent!.sourceSessionId ?? sessionId, ref])
      : status;
    const placeholderId = `unresolved:${encodeURIComponent(key)}`;
    let placeholder = placeholders.get(placeholderId);
    if (!placeholder) {
      placeholder = {
        id: placeholderId, kind: 'unresolved',
        name: hasMissingRef ? `Missing ${ref}` : ancestryLabels[status],
        lineageStatus: status, parentLabel: 'Ancestry unavailable',
        detail: 'This is an unresolved-ancestry group, not a known agent or a proven child of the selected session.',
        position: { x: 0, y: 0 }, depth: 0,
      };
      placeholders.set(placeholderId, placeholder);
      addEdge(rootId, placeholderId, 'unresolved', 'Ancestry unavailable; not a spawning relationship');
    }
    node.parentLabel = hasMissingRef ? `Missing ${ref}` : ancestryLabels[status];
    if (!node.detail) node.detail = 'The immediate spawning agent was not recorded.';
    const context = lineage?.contextId && candidates.get(lineage.contextId);
    if (context && context.length === 1) {
      node.detail += ` Observed in ${context[0].name}'s session; its immediate parent is not proven.`;
    }
    addEdge(placeholderId, node.id, hasMissingRef ? 'reported' : 'unresolved',
      `${node.name}: ${node.parentLabel}. ${node.detail}`);
  }

  const nodes = [root, ...placeholders.values(), ...agentNodes];
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    children.set(node.id, []);
    byId.set(node.id, node);
  }
  for (const edge of edges) children.get(edge.source)!.push(edge.target);
  for (const list of children.values()) list.sort();
  const order = [rootId];
  for (let index = 0; index < order.length; index++) {
    for (const child of children.get(order[index])!) order.push(child);
  }
  const widths = new Map<string, number>();
  for (let index = order.length - 1; index >= 0; index--) {
    const list = children.get(order[index])!;
    widths.set(order[index], Math.max(nodeWidth,
      list.reduce((sum, id) => sum + widths.get(id)!, 0) + Math.max(0, list.length - 1) * siblingGap));
  }
  const offsets = new Map<string, number>([[rootId, 0]]);
  for (const id of order) {
    const node = byId.get(id)!;
    const width = widths.get(id)!;
    const left = offsets.get(id)!;
    node.position = { x: left + (width - nodeWidth) / 2, y: node.depth * (nodeHeight + levelGap) };
    let childLeft = left;
    for (const childId of children.get(id)!) {
      offsets.set(childId, childLeft);
      byId.get(childId)!.depth = node.depth + 1;
      childLeft += widths.get(childId)! + siblingGap;
    }
  }
  return { rootId, nodes, edges, unresolvedCount };
}
