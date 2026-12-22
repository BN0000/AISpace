import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ProjectInstructionSources, panelViewFor, shownPanelView, visiblePanelViews,
} from '../src/components/panels/SessionContextPanel';
import type { InstructionSource, Repo } from '../src/types';

const source = (
  id: string,
  label: string,
  repositoryId: string | null,
  kind: InstructionSource['kind'] = 'repository-instructions'
): InstructionSource => ({
  id,
  kind,
  label,
  origin: repositoryId ?? 'Generated session workspace',
  repository_id: repositoryId,
  exists: true,
  can_open: true,
  displayed_characters: 12,
  total_characters: 12,
  truncated: false,
  truncation_reason: null,
});

const repo = (id: string, name: string): Repo => ({
  id,
  name,
  repo_path: `/workspace/${id}`,
  source: 'local',
  remote_url: null,
  base_context: null,
  created_at: '2026-09-13T09:00:00.000Z',
  last_used_at: '2026-09-13T09:00:00.000Z',
});

const renderSources = (
  repositories: Repo[],
  sources: InstructionSource[]
) => renderToStaticMarkup(
  <ProjectInstructionSources
    repositories={repositories}
    sources={sources}
    loading={false}
    openingSource={null}
    onOpen={() => {}}
  />
);

const workspace = source(
  'workspace:copilot',
  'Generated Copilot instructions',
  null,
  'generated-copilot'
);
const repoLessMarkup = renderSources([], [workspace]);
assert.match(repoLessMarkup, /data-instruction-owner="workspace"/);
assert.match(repoLessMarkup, /Generated Copilot instructions/);
assert.match(repoLessMarkup, /No repositories are attached to this project/);

const repoA = repo('repo-a', 'Repository A');
const repoB = repo('repo-b', 'Repository B');
const sourceA = source('repo:repo-a:instructions', 'Repo A instructions', repoA.id);
const sourceB = source('repo:repo-b:readme', 'Repo B README', repoB.id, 'repository-readme');
const multiRepoMarkup = renderSources(
  [repoA, repoB],
  [workspace, sourceA, sourceB]
);

const workspaceStart = multiRepoMarkup.indexOf('data-instruction-owner="workspace"');
const repoAStart = multiRepoMarkup.indexOf('data-instruction-owner="repository:repo-a"');
const repoBStart = multiRepoMarkup.indexOf('data-instruction-owner="repository:repo-b"');
assert.ok(workspaceStart >= 0 && repoAStart > workspaceStart && repoBStart > repoAStart);

const workspaceMarkup = multiRepoMarkup.slice(workspaceStart, repoAStart);
const repoAMarkup = multiRepoMarkup.slice(repoAStart, repoBStart);
const repoBMarkup = multiRepoMarkup.slice(repoBStart);
assert.match(workspaceMarkup, /Generated Copilot instructions/);
assert.doesNotMatch(workspaceMarkup, /Repo A instructions|Repo B README/);
assert.match(repoAMarkup, /Repo A instructions/);
assert.doesNotMatch(repoAMarkup, /Generated Copilot instructions|Repo B README/);
assert.match(repoBMarkup, /Repo B README/);
assert.doesNotMatch(repoBMarkup, /Generated Copilot instructions|Repo A instructions/);

for (const label of [
  'Generated Copilot instructions',
  'Repo A instructions',
  'Repo B README',
]) {
  assert.equal(multiRepoMarkup.split(label).length - 1, 1);
}

console.log('\nPASS  instruction sources render once under their owning workspace or repository');

assert.equal(panelViewFor({ sessionId: null, view: 'chat' }, 's1'), 'chat', 'a session opens on Chat');
assert.equal(panelViewFor({ sessionId: 's1', view: 'setup' }, 's1'), 'setup', 'the picked tab stays while the session is open');
assert.equal(panelViewFor({ sessionId: 's1', view: 'setup' }, 's2'), 'chat', 'another session opens on Chat again');
assert.deepEqual(visiblePanelViews(true), ['chat', 'overview', 'context', 'setup']);
assert.deepEqual(visiblePanelViews(false), ['overview', 'context', 'setup']);
assert.equal(shownPanelView('chat', false), 'overview', 'document nodes have no Chat tab');
assert.equal(shownPanelView('context', false), 'context');

console.log('PASS  session panel tabs: each session opens on Chat; documents skip Chat');
