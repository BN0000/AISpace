import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import {
  buildSubagentGraph, SUBAGENT_NODE_WIDTH, SUBAGENT_NODE_HEIGHT, type SubagentGraph,
} from '../src/lib/graph/subagentGraph';
import SubagentGraphPanel, { SubagentGraphDetails } from '../src/components/graph/SubagentGraph';
import SubagentNode from '../src/components/nodes/SubagentNode';
import { buildCanvasSubagents, CANVAS_SUBAGENT_LAYOUT, traceCanvasSubagentPath } from '../src/lib/graph/canvasSubagents';
import type { Subagent, SubagentSummary } from '../src/types';

let passed = 0;
function check(name: string, test: () => void) {
  test();
  passed++;
  console.log(`  PASS  ${name}`);
}
function agent(id: string, parentId: string | null | undefined, status: Subagent['status'] = 'running'): Subagent {
  return {
    id, toolCallId: id, sourceSessionId: 'root', name: `Agent ${id}`, agentType: 'general-purpose',
    mode: 'background', status, startedAt: '2026-09-01T00:00:00Z',
    finishedAt: status === 'running' ? null : '2026-09-01T00:01:00Z',
    resultPreview: status === 'running' ? null : `Result of ${id}`,
    ...(parentId === undefined ? {} : { lineage: {
      parentId, status: parentId === null ? 'root' : 'linked', source: 'event',
    } }),
  };
}
const rootName = 'Selected session';
const fixture = [
  agent('a', null, 'completed'),
  agent('b', 'a', 'failed'),
  agent('c', 'b'),
  agent('d', 'c', 'completed'),
  agent('sibling', 'a'),
  agent('second-root', null),
];
const nodeFor = (graph: SubagentGraph, id: string) => graph.nodes.find((node) => node.agent?.id === id)!;
const spawnEdges = (graph: SubagentGraph) => graph.edges.filter((edge) => edge.kind === 'spawn');
const deep = buildSubagentGraph('root', rootName, fixture);

check('every recorded level and status appears, with one edge per spawning relationship', () => {
  assert.equal(deep.nodes.length, fixture.length + 1);
  assert.equal(deep.edges.length, fixture.length);
  assert.equal(spawnEdges(deep).length, fixture.length);
  assert.equal(nodeFor(deep, 'd').depth, 4);
  assert.deepEqual(new Set(deep.nodes.flatMap((node) => node.agent ? [node.agent.status] : [])),
    new Set(['running', 'completed', 'failed']));
});
check('grandchildren, deep descendants and siblings connect to the correct parents', () => {
  for (const [child, parent] of [['b', 'a'], ['c', 'b'], ['d', 'c'], ['sibling', 'a']]) {
    assert.ok(deep.edges.some((edge) => edge.source === nodeFor(deep, parent).id && edge.target === nodeFor(deep, child).id));
  }
  assert.ok(deep.edges.some((edge) => edge.source === deep.rootId && edge.target === nodeFor(deep, 'a').id));
});
check('edges all point downwards and nodes do not overlap', () => {
  const nodes = new Map(deep.nodes.map((node) => [node.id, node]));
  for (const edge of deep.edges) {
    assert.ok(nodes.get(edge.target)!.position.y >= nodes.get(edge.source)!.position.y + SUBAGENT_NODE_HEIGHT);
  }
  for (const a of deep.nodes) {
    for (const b of deep.nodes) {
      if (a.id === b.id) continue;
      assert.ok(a.position.x + SUBAGENT_NODE_WIDTH <= b.position.x ||
        b.position.x + SUBAGENT_NODE_WIDTH <= a.position.x ||
        a.position.y + SUBAGENT_NODE_HEIGHT <= b.position.y ||
        b.position.y + SUBAGENT_NODE_HEIGHT <= a.position.y);
    }
  }
});
check('layout is deterministic with out-of-order input', () => {
  const reversed = buildSubagentGraph('root', rootName, [...fixture].reverse());
  assert.deepEqual(deep, reversed);
});
check('status and result changes preserve positions', () => {
  const update = buildSubagentGraph('root', rootName,
    fixture.map((item) => ({ ...item, status: 'completed', resultPreview: 'New result' })));
  assert.deepEqual(deep.nodes.map(({ id, position }) => ({ id, position })),
    update.nodes.map(({ id, position }) => ({ id, position })));
});
check('legacy activity without ancestry is explicitly unknown, not silently rooted', () => {
  const graph = buildSubagentGraph('root', rootName, [agent('legacy', undefined)]);
  assert.equal(graph.unresolvedCount, 1);
  assert.equal(spawnEdges(graph).length, 0);
  assert.equal(nodeFor(graph, 'legacy').lineageStatus, 'unknown');
  assert.ok(graph.nodes.some((node) => node.kind === 'unresolved'));
  assert.ok(graph.edges.every((edge) => edge.kind === 'unresolved'));
});
check('missing parent references get a distinct placeholder and reported, not proven, edge', () => {
  const orphan = agent('orphan', 'missing');
  orphan.lineage = { status: 'orphan', parentId: null, source: 'event', parentToolCallId: 'missing' };
  const graph = buildSubagentGraph('root', rootName, [orphan, agent('known', null)]);
  const missing = graph.nodes.find((node) => node.kind === 'unresolved')!;
  assert.match(missing.name, /Missing tool missing/);
  assert.ok(graph.edges.some((edge) => edge.source === missing.id &&
    edge.target === nodeFor(graph, 'orphan').id && edge.kind === 'reported'));
  assert.equal(spawnEdges(graph).length, 1);
  assert.equal(graph.unresolvedCount, 1);
});
check('a linked parent disappearing during an update becomes an orphan', () => {
  const graph = buildSubagentGraph('root', rootName, [agent('child', 'disappeared')]);
  assert.equal(nodeFor(graph, 'child').lineageStatus, 'orphan');
  assert.equal(spawnEdges(graph).length, 0);
});
check('malformed root/linked fields do not fabricate relationships', () => {
  const malformed = agent('malformed', null);
  malformed.lineage!.status = 'linked';
  const graph = buildSubagentGraph('root', rootName, [malformed]);
  assert.equal(nodeFor(graph, 'malformed').lineageStatus, 'unknown');
  assert.equal(spawnEdges(graph).length, 0);
});
check('cycles and self loops are broken without hiding their valid descendants', () => {
  const graph = buildSubagentGraph('root', rootName, [
    agent('a', 'b'), agent('b', 'a'), agent('self', 'self'), agent('child', 'a'),
  ]);
  assert.equal(graph.nodes.filter((node) => node.kind === 'agent').length, 4);
  for (const id of ['a', 'b', 'self']) assert.equal(nodeFor(graph, id).lineageStatus, 'cycle');
  assert.equal(spawnEdges(graph).length, 1);
  assert.ok(graph.edges.some((edge) => edge.source === nodeFor(graph, 'a').id && edge.target === nodeFor(graph, 'child').id));
});
check('tool-call collisions across child sessions retain separate graph nodes', () => {
  const a = { ...agent('shared', null), id: undefined, sourceSessionId: 'child-a' };
  const b = { ...agent('shared', null), id: undefined, sourceSessionId: 'child-b' };
  const graph = buildSubagentGraph('root', rootName, [a, b]);
  assert.equal(new Set(graph.nodes.map((node) => node.id)).size, 3);
  assert.equal(spawnEdges(graph).length, 2);
});
check('duplicate graph identities are kept separate and ambiguous parent references are not guessed', () => {
  const graph = buildSubagentGraph('root', rootName, [
    agent('duplicate', null), { ...agent('duplicate', null), name: 'Second duplicate' }, agent('child', 'duplicate'),
  ]);
  assert.equal(graph.nodes.filter((node) => node.kind === 'agent').length, 3);
  assert.equal(new Set(graph.nodes.map((node) => node.id)).size, graph.nodes.length);
  assert.equal(spawnEdges(graph).length, 0);
  assert.equal(graph.unresolvedCount, 3);
});
check('a deeply nested chain has no display depth limit or recursive stack dependency', () => {
  const chain = Array.from({ length: 1500 }, (_, index) => agent(`n${index}`, index ? `n${index - 1}` : null));
  const graph = buildSubagentGraph('root', rootName, chain);
  assert.equal(graph.nodes.length, 1501);
  assert.equal(graph.edges.length, 1500);
  assert.equal(nodeFor(graph, 'n1499').depth, 1500);
  assert.ok(graph.nodes.every((node) => Number.isFinite(node.position.x) && Number.isFinite(node.position.y)));
});
check('wide sibling groups occupy separate lanes without dropping nodes', () => {
  const graph = buildSubagentGraph('root', rootName,
    Array.from({ length: 200 }, (_, index) => agent(`s${index}`, null)));
  const children = graph.nodes.filter((node) => node.agent).sort((a, b) => a.position.x - b.position.x);
  assert.equal(children.length, 200);
  for (let index = 1; index < children.length; index++) {
    assert.ok(children[index].position.x >= children[index - 1].position.x + SUBAGENT_NODE_WIDTH);
  }
});
check('building a graph never mutates the store snapshot', () => {
  const input = [agent('a', 'a')];
  const before = JSON.stringify(input);
  buildSubagentGraph('root', rootName, input);
  assert.equal(JSON.stringify(input), before);
});

const summary: SubagentSummary = {
  rootSessionId: 'root', live: true, running: 3, completed: 2, failed: 1, subagents: fixture,
  allowed: [], violations: [], lineageWarnings: ['A referenced child log is unavailable.'],
};
check('the panel works outside the main canvas provider and supplies accessible navigation', () => {
  const markup = renderToStaticMarkup(<SubagentGraphPanel sessionId="selected-canvas-session" sessionName={rootName} summary={summary} />);
  assert.match(markup, /Directed sub-agent activity graph/);
  assert.match(markup, /Zoom in sub-agent graph/);
  assert.match(markup, /Zoom out sub-agent graph/);
  assert.match(markup, /Fit all sub-agents in graph/);
  assert.match(markup, /Focus selected session in graph/);
  assert.match(markup, /Select and focus a node/);
  assert.match(markup, /not a proven root child/);
  assert.match(markup, /A referenced child log is unavailable/);
});
check('the textual equivalent includes all statuses and every spawning relationship', () => {
  const markup = renderToStaticMarkup(<SubagentGraphPanel sessionId="root" sessionName={rootName} summary={summary} />);
  assert.match(markup, /Text relationships \(6 agents\)/);
  for (const item of fixture) assert.ok(markup.includes(item.name));
  assert.ok(markup.includes('Selected session → Agent a'));
  assert.ok(markup.includes('Agent b → Agent c'));
  for (const status of ['running', 'completed', 'failed']) assert.ok(markup.includes(status));
});
check('selected-node details retain full names, result previews and recorded identifiers', () => {
  const long = { ...agent('long-id', null, 'failed'), name: 'A descriptive agent name '.repeat(10), resultPreview: '<script>not executable</script>' };
  const graph = buildSubagentGraph('root', rootName, [long]);
  const markup = renderToStaticMarkup(<SubagentGraphDetails node={nodeFor(graph, 'long-id')} />);
  assert.ok(markup.includes(long.name));
  assert.match(markup, /long-id/);
  assert.match(markup, /Result preview/);
  assert.match(markup, /&lt;script&gt;not executable&lt;\/script&gt;/);
  assert.ok(!markup.includes('<script>'));
  assert.match(markup, /Parent: /);
});
check('empty activity still produces a valid standalone root graph', () => {
  const graph = buildSubagentGraph('root', rootName, []);
  assert.equal(graph.nodes.length, 1);
  assert.equal(graph.edges.length, 0);
  assert.doesNotThrow(() => renderToStaticMarkup(
    <SubagentGraphPanel sessionId="root" sessionName={rootName} summary={{ ...summary, subagents: [] }} />
  ));
});

const owner = { id: 'canvas-owner', name: 'Coordinator', position_x: 100, position_y: 80 };
check('main-canvas activity connects to the actual session node and retains nested spawning', () => {
  const projected = buildCanvasSubagents([owner], { [owner.id]: summary });
  assert.equal(projected.nodes.length, fixture.length);
  const child = projected.nodes.find((node) => node.item.agent?.id === 'a')!;
  const grandchild = projected.nodes.find((node) => node.item.agent?.id === 'b')!;
  assert.ok(projected.edges.some((edge) => edge.source === owner.id &&
    edge.target === child.id && edge.sourceHandle === 'subagents'));
  assert.ok(projected.edges.some((edge) => edge.source === child.id && edge.target === grandchild.id));
  assert.ok(projected.nodes.every((node) => node.sessionId === owner.id));
  assert.ok(!projected.nodes.some((node) => node.item.kind === 'session'));
});
check('main-canvas projection is scoped to visible sessions and never creates document activity', () => {
  const document = { ...owner, id: 'document', kind: 'document' as const };
  const projected = buildCanvasSubagents([owner, document], {
    [owner.id]: summary, hiddenProjectSession: summary, document: summary,
  });
  check('selecting a worker traces only its ancestors back to the owning session', () => {
    const projected = buildCanvasSubagents([owner], { [owner.id]: summary });
    const parent = projected.nodes.find((node) => node.item.agent?.id === 'a')!;
    const child = projected.nodes.find((node) => node.item.agent?.id === 'b')!;
    const path = traceCanvasSubagentPath(projected.edges, child.id);
    assert.deepEqual([...path.nodes].sort(), [owner.id, parent.id, child.id].sort());
    assert.equal(path.edges.size, 2);
    assert.ok(projected.edges.filter((edge) => path.edges.has(edge.id))
      .every((edge) => path.nodes.has(edge.source) && path.nodes.has(edge.target)));
    assert.deepEqual(traceCanvasSubagentPath(projected.edges, null), { nodes: new Set(), edges: new Set() });
  });
  check('focused paths preserve unverified connectors instead of inventing confirmed ancestry', () => {
    const projected = buildCanvasSubagents([owner], {
      [owner.id]: { ...summary, subagents: [agent('unknown', undefined)] },
    });
    const child = projected.nodes.find((node) => node.item.agent)!;
    const path = traceCanvasSubagentPath(projected.edges, child.id);
    assert.ok(projected.nodes.some((node) => node.item.kind === 'unresolved' && path.nodes.has(node.id)));
    assert.ok(projected.edges.filter((edge) => path.edges.has(edge.id)).every((edge) => edge.kind !== 'spawn'));
  });
  assert.equal(projected.nodes.length, fixture.length);
  assert.ok(projected.nodes.every((node) => node.sessionId === owner.id));
});
check('copies of a Copilot session have separate canvas identities and never cross-wire', () => {
  const other = { ...owner, id: 'second-owner', position_x: 700 };
  const projected = buildCanvasSubagents([owner, other], { [owner.id]: summary, [other.id]: summary });
  assert.equal(new Set(projected.nodes.map((node) => node.id)).size, fixture.length * 2);
  assert.equal(new Set(projected.edges.map((edge) => edge.id)).size, fixture.length * 2);
  for (const edge of projected.edges) {
    const target = projected.nodes.find((node) => node.id === edge.target)!;
    const source = projected.nodes.find((node) => node.id === edge.source);
    assert.equal(source?.sessionId ?? edge.source, target.sessionId);
  }
});
check('main-canvas unknown ancestry stays dashed rather than becoming a claimed session child', () => {
  const projected = buildCanvasSubagents([owner], {
    [owner.id]: { ...summary, subagents: [agent('unknown', undefined)] },
  });
  assert.equal(projected.nodes.length, 2);
  assert.equal(projected.nodes.filter((node) => node.item.kind === 'unresolved').length, 1);
  assert.ok(projected.edges.every((edge) => edge.kind === 'unresolved' && !edge.running));
});
check('main-canvas branches clear measured session cards, documents, and other branches', () => {
  const neighbor = { ...owner, id: 'neighbor', position_y: 450, kind: 'document' as const };
  const other = { ...owner, id: 'second-owner', position_x: 400 };
  const sizes = new Map([
    [owner.id, { width: 300, height: 400 }],
    [neighbor.id, { width: 800, height: 300 }],
    [other.id, { width: 240, height: 300 }],
  ]);
  const projected = buildCanvasSubagents([owner, neighbor, other], { [owner.id]: summary, [other.id]: summary }, sizes);
  const sessions = new Map([owner, neighbor, other].map((session) => [session.id, session]));
  const rects = projected.nodes.map((node) => {
    const session = sessions.get(node.sessionId)!;
    return { x: session.position_x + node.position.x, y: session.position_y + node.position.y,
      width: CANVAS_SUBAGENT_LAYOUT.nodeWidth, height: CANVAS_SUBAGENT_LAYOUT.nodeHeight };
  });
  const saved = [...sessions.values()].map((session) => ({
    x: session.position_x, y: session.position_y, ...sizes.get(session.id)!,
  }));
  const overlaps = (a: typeof rects[number], b: typeof rects[number]) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  for (const node of rects) {
    assert.ok(saved.every((obstacle) => !overlaps(node, obstacle)));
    assert.ok(rects.every((other) => node === other || !overlaps(node, other)));
  }
});
check('live main-canvas updates preserve layout and expose completion results without saving graph nodes', () => {
  const before = JSON.stringify({ owner, summary });
  const initial = buildCanvasSubagents([owner], { [owner.id]: summary });
  const updated = buildCanvasSubagents([owner], { [owner.id]: {
    ...summary, subagents: fixture.map((item) => ({ ...item, status: 'completed', resultPreview: 'Verified result' })),
  } });
  assert.deepEqual(initial.nodes.map(({ id, position }) => ({ id, position })),
    updated.nodes.map(({ id, position }) => ({ id, position })));
  assert.ok(initial.edges.some((edge) => edge.running));
  assert.ok(updated.edges.every((edge) => !edge.running));
  assert.ok(updated.nodes.every((node) => node.item.agent?.resultPreview === 'Verified result'));
  assert.equal(JSON.stringify({ owner, summary }), before);
  assert.deepEqual(buildCanvasSubagents([owner], {}), { nodes: [], edges: [] });
  assert.deepEqual(buildCanvasSubagents([], { [owner.id]: summary }), { nodes: [], edges: [] });
});
check('main-canvas positions follow a moved parent and do not depend on session enumeration order', () => {
  const initial = buildCanvasSubagents([owner], { [owner.id]: summary });
  const moved = buildCanvasSubagents([{ ...owner, position_x: 900, position_y: 800 }], { [owner.id]: summary });
  assert.deepEqual(initial, moved);
  const other = { ...owner, id: 'second-owner' };
  const summaries = { [owner.id]: summary, [other.id]: summary };
  assert.deepEqual(buildCanvasSubagents([owner, other], summaries), buildCanvasSubagents([other, owner], summaries));
});
check('main-canvas cards expose progress and parent information with inspect-only controls', () => {
  const projected = buildCanvasSubagents([owner], { [owner.id]: summary });
  for (const activity of projected.nodes) {
    const markup = renderToStaticMarkup(<ReactFlowProvider><SubagentNode
      id={activity.id} type="subagent"
      data={{ activity, selected: false, onInspect: () => {} }}
      selected={false} dragging={false} zIndex={1} isConnectable={false}
      positionAbsoluteX={0} positionAbsoluteY={0}
      selectable={false} draggable={false} deletable={false}
    /></ReactFlowProvider>);
    assert.ok(markup.includes(`Inspect sub-agent ${activity.item.name}`));
    assert.ok(markup.includes(`From: ${activity.item.parentLabel}`));
    assert.ok(markup.includes(activity.item.agent!.status));
    assert.match(markup, /not an editable session/);
    assert.ok(!markup.includes('Delete session'));
  }
});
check('compact main-canvas branches use less space without changing the detailed graph or ancestry', () => {
  const projected = buildCanvasSubagents([owner], { [owner.id]: summary });
  const detailed = buildSubagentGraph('root', rootName, fixture);
  const extent = (positions: Array<{ x: number; y: number }>) => ({
    width: Math.max(...positions.map((point) => point.x)) - Math.min(...positions.map((point) => point.x)),
    height: Math.max(...positions.map((point) => point.y)) - Math.min(...positions.map((point) => point.y)),
  });
  check('wide worker groups become narrow outlines without hiding workers or changing parentage', () => {
    const many = Array.from({ length: 32 }, (_, index) => agent(`wide-${index}`, index ? 'wide-0' : null));
    const project = (subagents: Subagent[]) => buildCanvasSubagents([owner], { [owner.id]: { ...summary, subagents } });
    const projected = project(many);
    assert.equal(projected.nodes.length, many.length);
    assert.equal(projected.edges.length, many.length);
    assert.ok(projected.nodes.every((node) => node.layout === 'outline'));
    const ordered = [...projected.nodes].sort((a, b) => a.position.y - b.position.y);
    assert.ok(Math.max(...ordered.map((node) => node.position.x)) -
      Math.min(...ordered.map((node) => node.position.x)) < CANVAS_SUBAGENT_LAYOUT.nodeWidth);
    for (let index = 1; index < ordered.length; index++) {
      assert.ok(ordered[index].position.y >= ordered[index - 1].position.y + CANVAS_SUBAGENT_LAYOUT.nodeHeight);
    }
    const parent = projected.nodes.find((node) => node.item.agent?.id === 'wide-0')!;
    assert.ok(projected.edges.every((edge) => edge.source === owner.id || edge.source === parent.id));
    const positions = (result: typeof projected) => result.nodes.map((node) => [node.id, node.position]).sort();
    assert.deepEqual(positions(project([...many].reverse())), positions(projected));
    assert.deepEqual(positions(project(many.map((item) => ({ ...item, status: 'completed' })))), positions(projected));
  });
  const compactSize = extent(projected.nodes.map((node) => node.position));
  const detailedSize = extent(detailed.nodes.filter((node) => node.agent).map((node) => node.position));
  assert.ok(compactSize.width < detailedSize.width);
  assert.ok(compactSize.height < detailedSize.height / 2);
  assert.deepEqual(detailed, deep);
  assert.equal(projected.edges.filter((edge) => edge.kind === 'spawn').length, fixture.length);
});

console.log(`\n${passed}/${passed} sub-agent graph checks passed`);
