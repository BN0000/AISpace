/**
 * Built-in agentic AI design patterns, ready to drop onto a space in one click.
 *
 * Each pattern is a small space file (the same format as space export/import):
 * sessions with roles, plus a flow, group chat, team or queue that wires them,
 * and a playbook document linked to every session so each agent knows its job.
 */
import { BUILTIN_AGENTS, DEFAULT_AGENT_POOL_IDS } from '../agents/agent-presets';
import { startFlow } from './agent-flows';
import { postToHub } from '../teamwork/hubs';
import { sendMessage } from '../teamwork/messaging';
import { SPACE_FILE_FORMAT, SPACE_FILE_VERSION } from '../projects/space-transfer';

export type PatternGroup = 'simple' | 'workflow' | 'team';
type Level = 'Low' | 'Medium' | 'High';
type FlowRole = 'intake' | 'orchestrator' | 'worker' | 'reviewer' | 'qa' | 'custom';
type Trigger = 'success' | 'reject' | 'failure';
type BuiltinRole = 'agent-planner' | 'agent-researcher' | 'agent-coder' | 'agent-reviewer';

interface Source { title: string; url: string }

interface RoleSpec {
  key: string;
  name: string;
  agent: BuiltinRole;
  /** Map grid cell: column, row. */
  at: [number, number];
  job: string;
  /** Needs the internet (research). */
  network?: boolean;
}

interface HubSpec {
  key: string;
  name: string;
  at: [number, number];
  team: boolean;
  lead: string;
  members: { role: string; title: string; instructions: string }[];
  limits?: { rounds: number; messages: number; minutes: number };
}

interface PatternSpec {
  id: string;
  name: string;
  group: PatternGroup;
  /** Other names people use for it. */
  aka: string[];
  tagline: string;
  how: string;
  whenToUse: string[];
  avoidWhen: string[];
  cost: Level;
  speed: Level;
  /** How predictable the path is. */
  control: Level;
  sources: Source[];
  roles: RoleSpec[];
  flow?: {
    nodes: { role: string; name: string; type: FlowRole; instructions: string; approval?: boolean; retries?: number }[];
    edges: [string, string, Trigger][];
  };
  hubs?: HubSpec[];
  queue?: { key: string; name: string; at: [number, number]; description: string; producers: string[]; workers: string[] };
  injector?: { name: string; body: string; roles: string[] };
  start: { kind: 'flow' } | { kind: 'hub'; hub: string; to: 'lead' | 'all' } | { kind: 'session'; role: string };
}

export interface PatternPreview {
  nodes: { id: string; label: string; kind: 'session' | 'hub' | 'team' | 'queue'; x: number; y: number }[];
  edges: { source: string; target: string; kind: 'success' | 'reject' | 'member' | 'lead' | 'producer' | 'worker'; approval?: boolean }[];
}

export interface PatternSummary {
  id: string;
  name: string;
  group: PatternGroup;
  /** The pattern is built on an Agent Flow (its steps run in order from the flow panel). */
  usesAgentFlow: boolean;
  aka: string[];
  tagline: string;
  how: string;
  whenToUse: string[];
  avoidWhen: string[];
  cost: Level;
  speed: Level;
  control: Level;
  sources: Source[];
  roles: { name: string; role: string; job: string }[];
  /** What "Start now" does. */
  startsWith: string;
  preview: PatternPreview;
}

const GRID_X = 340;
const GRID_Y = 220;
const at = ([col, row]: [number, number]) => ({ x: Math.round(col * GRID_X), y: Math.round(row * GRID_Y) });

const SRC = {
  google: { title: 'Google Cloud: Choose a design pattern for your agentic AI system', url: 'https://docs.cloud.google.com/architecture/choose-design-pattern-agentic-ai-system' },
  anthropic: { title: 'Anthropic: Building effective agents', url: 'https://www.anthropic.com/engineering/building-effective-agents' },
  anthropicResearch: { title: 'Anthropic: How we built our multi-agent research system', url: 'https://www.anthropic.com/engineering/multi-agent-research-system' },
  microsoft: { title: 'Microsoft Azure: AI agent orchestration patterns', url: 'https://learn.microsoft.com/en-us/azure/architecture/ai-ml/guide/ai-agent-design-patterns' },
  openai: { title: 'OpenAI: A practical guide to building agents', url: 'https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf' },
  aws: { title: 'AWS Prescriptive Guidance: Agentic AI patterns', url: 'https://docs.aws.amazon.com/prescriptive-guidance/latest/agentic-ai-patterns/introduction.html' },
  react: { title: 'Yao et al.: ReAct, synergizing reasoning and acting (paper)', url: 'https://arxiv.org/abs/2210.03629' },
  selfRefine: { title: 'Madaan et al.: Self-Refine, iterative refinement with self-feedback (paper)', url: 'https://arxiv.org/abs/2303.17651' },
  debate: { title: 'Du et al.: Improving factuality and reasoning through multiagent debate (paper)', url: 'https://arxiv.org/abs/2305.14325' },
} satisfies Record<string, Source>;

const PASS = 'End with FLOW_RESULT: pass.';

const PATTERNS: PatternSpec[] = [
  {
    id: 'single-agent-react',
    name: 'Single agent (ReAct)',
    group: 'simple',
    aka: ['ReAct', 'Reason and act', 'Tool-using agent'],
    tagline: 'One agent thinks, acts with tools, looks at the result, and repeats until done.',
    how: 'A single session works in a loop: it writes a short thought, takes one action (a command, a file edit, a search), reads what happened, and decides the next step. An injector adds the loop rules to the session. Start here; add more agents only when one agent is not enough.',
    whenToUse: ['Most tasks: start simple', 'The steps are not known up front', 'One skill set is enough'],
    avoidWhen: ['The task needs very different skills or tools', 'You need a strict, repeatable order of steps'],
    cost: 'Low', speed: 'High', control: 'Medium',
    sources: [SRC.google, SRC.react, SRC.anthropic, SRC.openai],
    roles: [
      { key: 'agent', name: 'Agent', agent: 'agent-coder', at: [1, 0], job: 'Owns the whole goal. Works in a think → act → observe loop until the goal is met, then reports what it did and how it checked it.' },
    ],
    injector: {
      name: 'ReAct loop',
      body: [
        'Work in a Reason → Act → Observe loop:',
        '1. Thought: one or two lines on what you know and what you will do next.',
        '2. Action: do one concrete thing (run a command, read or edit a file, search).',
        '3. Observation: say what you learned from the result.',
        'Repeat until the goal is met or you are truly blocked. Keep a short running plan and update it when you learn something new.',
        'Finish with a final answer: what you did, how you checked it, and anything left open.',
      ].join('\n'),
      roles: ['agent'],
    },
    start: { kind: 'session', role: 'agent' },
  },
  {
    id: 'sequential-pipeline',
    name: 'Sequential pipeline',
    group: 'workflow',
    aka: ['Prompt chaining', 'Assembly line'],
    tagline: 'Fixed steps in order: gather → build → check. Each step hands its result to the next.',
    how: 'A flow runs three agents one after another. Gather collects facts and writes a brief, Build does the work from the brief, and Check tests the result against the goal. Check is a gate: if it rejects, the run stops so you can look before anything else happens.',
    whenToUse: ['The steps are known and always the same', 'Each step is easier when it gets clean input from the step before'],
    avoidWhen: ['Steps must react to surprises or loop back', 'Steps could run at the same time (use fan-out)'],
    cost: 'Low', speed: 'Medium', control: 'High',
    sources: [SRC.google, SRC.anthropic, SRC.microsoft],
    roles: [
      { key: 'gather', name: 'Gather', agent: 'agent-researcher', at: [1, 0], network: true, job: 'Collects the facts, files and limits the work needs and writes a short brief.' },
      { key: 'build', name: 'Build', agent: 'agent-coder', at: [2, 0], job: 'Does the work from the brief and says what changed and how it was checked.' },
      { key: 'check', name: 'Check', agent: 'agent-reviewer', at: [3, 0], job: 'Tests the result against the goal. Passes it or rejects it with a list of problems.' },
    ],
    flow: {
      nodes: [
        { role: 'gather', name: 'Gather', type: 'intake', instructions: `Collect only the facts, files and limits the next step needs. Write a short brief: context, requirements, open questions with your best assumption. Do not do the work itself. ${PASS}` },
        { role: 'build', name: 'Build', type: 'worker', instructions: `Do the work the goal asks for, using the brief from Gather. Say what you changed and how you checked it. ${PASS}` },
        { role: 'check', name: 'Check', type: 'qa', instructions: 'Check the result against the goal and the brief. Run tests or checks when you can. End with FLOW_RESULT: pass if it meets the goal, or FLOW_RESULT: reject with a clear list of problems.' },
      ],
      edges: [['gather', 'build', 'success'], ['build', 'check', 'success']],
    },
    start: { kind: 'flow' },
  },
  {
    id: 'parallel-fan-out',
    name: 'Parallel fan-out & gather',
    group: 'workflow',
    aka: ['Parallelization (sectioning)', 'Concurrent', 'Scatter-gather'],
    tagline: 'Split the goal into independent parts, work on them at the same time, then merge.',
    how: 'A flow starts with a Brief step that splits the goal into three independent questions. Three specialists answer their part at the same time. The Synthesizer waits for all three, then merges them into one answer and points out where they disagree.',
    whenToUse: ['The work splits into independent parts', 'You want several angles on one question', 'Speed matters more than cost'],
    avoidWhen: ['Parts depend on each other', 'Merging the parts is harder than doing the work once'],
    cost: 'Medium', speed: 'High', control: 'High',
    sources: [SRC.google, SRC.anthropic, SRC.microsoft, SRC.anthropicResearch],
    roles: [
      { key: 'brief', name: 'Brief', agent: 'agent-planner', at: [1, 1], job: 'Splits the goal into three independent questions, one per specialist.' },
      { key: 'facts', name: 'Facts & prior art', agent: 'agent-researcher', at: [2, 0], network: true, job: 'Answers: what is already known, what exists, what the sources say.' },
      { key: 'risks', name: 'Risks & edge cases', agent: 'agent-researcher', at: [2, 1], network: true, job: 'Answers: what can go wrong, limits, edge cases.' },
      { key: 'options', name: 'Options & trade-offs', agent: 'agent-researcher', at: [2, 2], network: true, job: 'Answers: the possible approaches and their trade-offs.' },
      { key: 'synth', name: 'Synthesizer', agent: 'agent-planner', at: [3, 1], job: 'Merges the three answers into one result with a recommendation.' },
    ],
    flow: {
      nodes: [
        { role: 'brief', name: 'Brief', type: 'intake', instructions: `Split the goal into three independent questions, one for each specialist: 1) Facts & prior art, 2) Risks & edge cases, 3) Options & trade-offs. For each, say what a good answer includes. ${PASS}` },
        { role: 'facts', name: 'Facts & prior art', type: 'worker', instructions: `Answer only the "Facts & prior art" question from the Brief. Be concrete and name your sources (links or files). ${PASS}` },
        { role: 'risks', name: 'Risks & edge cases', type: 'worker', instructions: `Answer only the "Risks & edge cases" question from the Brief. Be concrete and name your sources (links or files). ${PASS}` },
        { role: 'options', name: 'Options & trade-offs', type: 'worker', instructions: `Answer only the "Options & trade-offs" question from the Brief. Be concrete and name your sources (links or files). ${PASS}` },
        { role: 'synth', name: 'Synthesize', type: 'orchestrator', instructions: `Merge the three specialist answers into one result: where they agree, where they conflict and how you resolved it, a recommendation, and next steps. ${PASS}` },
      ],
      edges: [
        ['brief', 'facts', 'success'], ['brief', 'risks', 'success'], ['brief', 'options', 'success'],
        ['facts', 'synth', 'success'], ['risks', 'synth', 'success'], ['options', 'synth', 'success'],
      ],
    },
    start: { kind: 'flow' },
  },
  {
    id: 'review-panel',
    name: 'Review panel (voting)',
    group: 'workflow',
    aka: ['Parallelization (voting)', 'Multi-reviewer', 'Ensemble'],
    tagline: 'Several reviewers look at the same work from different angles; a judge gives the verdict.',
    how: 'A flow starts with Collect, which gathers the change or document to review. Three reviewers (correctness, security, performance & readability) review it at the same time. The Judge reads all three reviews and gives one verdict with the must-fix list.',
    whenToUse: ['Code or document review', 'High-stakes changes where one reviewer can miss things', 'You want independent opinions'],
    avoidWhen: ['Small, low-risk changes', 'There is only one thing to check'],
    cost: 'Medium', speed: 'High', control: 'High',
    sources: [SRC.anthropic, SRC.google, SRC.microsoft],
    roles: [
      { key: 'collect', name: 'Collect', agent: 'agent-coder', at: [1, 1], job: 'Finds the change or document to review and summarizes it for the reviewers.' },
      { key: 'correct', name: 'Correctness reviewer', agent: 'agent-reviewer', at: [2, 0], job: 'Looks for bugs, wrong logic and missing cases.' },
      { key: 'security', name: 'Security reviewer', agent: 'agent-reviewer', at: [2, 1], job: 'Looks for security and privacy problems.' },
      { key: 'perf', name: 'Performance & readability reviewer', agent: 'agent-reviewer', at: [2, 2], job: 'Looks for slow code and code that is hard to read or change.' },
      { key: 'judge', name: 'Judge', agent: 'agent-reviewer', at: [3, 1], job: 'Weighs the three reviews and gives one verdict with a must-fix list.' },
    ],
    flow: {
      nodes: [
        { role: 'collect', name: 'Collect', type: 'intake', instructions: `Find the change, branch, files or document the goal names. Write what it is, where it is (paths, commands to see the diff) and what it is meant to do. Do not review it. ${PASS}` },
        { role: 'correct', name: 'Correctness', type: 'worker', instructions: `Review only for correctness: bugs, wrong logic, missing cases, broken tests. Start with "Verdict: APPROVE" or "Verdict: CHANGES NEEDED", then list findings with file and line. ${PASS}` },
        { role: 'security', name: 'Security', type: 'worker', instructions: `Review only for security and privacy: injection, secrets, unsafe input, access checks. Start with "Verdict: APPROVE" or "Verdict: CHANGES NEEDED", then list findings with file and line. ${PASS}` },
        { role: 'perf', name: 'Performance & readability', type: 'worker', instructions: `Review only for performance and readability: slow paths, needless work, unclear code. Start with "Verdict: APPROVE" or "Verdict: CHANGES NEEDED", then list findings with file and line. ${PASS}` },
        { role: 'judge', name: 'Judge', type: 'orchestrator', instructions: `Read the three reviews. Drop duplicates and weak findings. Give one verdict (APPROVE or CHANGES NEEDED, majority rules, but any real security issue means CHANGES NEEDED) and a short must-fix list, then nice-to-haves. ${PASS}` },
      ],
      edges: [
        ['collect', 'correct', 'success'], ['collect', 'security', 'success'], ['collect', 'perf', 'success'],
        ['correct', 'judge', 'success'], ['security', 'judge', 'success'], ['perf', 'judge', 'success'],
      ],
    },
    start: { kind: 'flow' },
  },
  {
    id: 'writer-critic-loop',
    name: 'Writer & critic loop',
    group: 'workflow',
    aka: ['Evaluator-optimizer', 'Iterative refinement', 'Generator-critic', 'Maker-checker'],
    tagline: 'A writer makes it, a critic checks it, and they loop until it is good (up to 3 rounds).',
    how: 'A flow starts with a Brief that sets the goal and a checklist of what "good" means. The Writer makes the work. The Critic checks it against the checklist: if it rejects, the Writer gets the feedback and tries again (at most 3 more times). When the Critic passes it, Finalize delivers the result.',
    whenToUse: ['Quality matters and clear criteria exist', 'Writing, code, plans or prompts that improve with feedback'],
    avoidWhen: ['There is no clear way to judge "good"', 'The first try is usually good enough'],
    cost: 'Medium', speed: 'Low', control: 'High',
    sources: [SRC.anthropic, SRC.google, SRC.selfRefine, SRC.microsoft],
    roles: [
      { key: 'brief', name: 'Brief', agent: 'agent-planner', at: [1, 0], job: 'Turns the goal into a clear brief and a checklist of what "good" means.' },
      { key: 'writer', name: 'Writer', agent: 'agent-coder', at: [2, 0], job: 'Makes the work, and fixes it using the Critic\'s feedback on each new round.' },
      { key: 'critic', name: 'Critic', agent: 'agent-reviewer', at: [3, 0], job: 'Checks the work against the checklist. Passes it, or rejects it with specific fixes.' },
      { key: 'final', name: 'Finalize', agent: 'agent-planner', at: [4, 0], job: 'Delivers the final version with a short summary.' },
    ],
    flow: {
      nodes: [
        { role: 'brief', name: 'Brief', type: 'intake', instructions: `Turn the goal into a short brief and a checklist (3 to 7 items) of what "done well" means. The Critic will judge against this checklist. ${PASS}` },
        { role: 'writer', name: 'Writer', type: 'worker', retries: 3, instructions: `Make the work the brief asks for. If the Critic's feedback is in your upstream artifacts, this is a new round: fix every point it lists and say what you changed. ${PASS}` },
        { role: 'critic', name: 'Critic', type: 'reviewer', retries: 3, instructions: 'Judge the latest work against the Brief\'s checklist. Do not rewrite it yourself. If every item is met, end with FLOW_RESULT: pass. If not, list specific, fixable problems in priority order and end with FLOW_RESULT: reject.' },
        { role: 'final', name: 'Finalize', type: 'orchestrator', instructions: `Deliver the final version: the result, a short summary, and which checklist items the Critic confirmed. ${PASS}` },
      ],
      edges: [['brief', 'writer', 'success'], ['writer', 'critic', 'success'], ['critic', 'writer', 'reject'], ['critic', 'final', 'success']],
    },
    start: { kind: 'flow' },
  },
  {
    id: 'human-approval-gate',
    name: 'Human approval gate',
    group: 'workflow',
    aka: ['Human in the loop', 'Plan then act'],
    tagline: 'An agent plans, you approve, then another agent does it and checks it.',
    how: 'A flow starts with Plan, which writes the exact steps, risks and how to undo them. The Apply step waits for your approval in the flow panel before it runs. After you approve, Apply carries out the plan and Verify checks the result.',
    whenToUse: ['Risky or hard-to-undo actions (deploys, deletes, payments, data changes)', 'You must sign off before anything changes'],
    avoidWhen: ['Safe, small or easy-to-undo work', 'You will not be around to approve'],
    cost: 'Low', speed: 'Low', control: 'High',
    sources: [SRC.google, SRC.openai, SRC.microsoft],
    roles: [
      { key: 'plan', name: 'Plan', agent: 'agent-planner', at: [1, 0], job: 'Writes the exact steps, risks and how to undo them. Changes nothing.' },
      { key: 'apply', name: 'Apply', agent: 'agent-coder', at: [2, 0], job: 'Waits for your approval, then carries out the plan exactly.' },
      { key: 'verify', name: 'Verify', agent: 'agent-reviewer', at: [3, 0], job: 'Checks that the change worked and nothing else broke.' },
    ],
    flow: {
      nodes: [
        { role: 'plan', name: 'Plan', type: 'intake', instructions: `Write a step-by-step plan for the goal: the exact changes or commands, what could go wrong, and how to undo each step. Do not change anything yet. ${PASS}` },
        { role: 'apply', name: 'Apply (needs approval)', type: 'worker', approval: true, instructions: 'The user approved the plan. Carry it out exactly. If reality differs from the plan, stop and end with FLOW_RESULT: fail and explain. Otherwise say what you did and end with FLOW_RESULT: pass.' },
        { role: 'verify', name: 'Verify', type: 'qa', instructions: 'Check that the change did what the plan said and nothing else broke. End with FLOW_RESULT: pass, or FLOW_RESULT: reject with what is wrong and how to undo it.' },
      ],
      edges: [['plan', 'apply', 'success'], ['apply', 'verify', 'success']],
    },
    start: { kind: 'flow' },
  },
  {
    id: 'coordinator-specialists',
    name: 'Coordinator & specialists',
    group: 'team',
    aka: ['Orchestrator-workers', 'Routing', 'Handoff', 'Manager pattern'],
    tagline: 'A lead agent decides who does what, hands tasks to specialists, and puts the answer together.',
    how: 'An agent team with a Coordinator as lead and three specialists: Researcher, Builder and Reviewer. You give the goal to the Coordinator. It breaks the goal into tasks on the team board, hands each to the right specialist, and merges their results. Unlike a flow, the Coordinator decides the steps as it goes.',
    whenToUse: ['You cannot know the steps up front', 'Different parts need different skills', 'You want one agent to own the result'],
    avoidWhen: ['The steps are fixed (a flow is cheaper and more predictable)', 'Tight budgets: the lead uses extra turns'],
    cost: 'High', speed: 'Medium', control: 'Medium',
    sources: [SRC.google, SRC.anthropic, SRC.microsoft, SRC.openai, SRC.anthropicResearch],
    roles: [
      { key: 'coord', name: 'Coordinator', agent: 'agent-planner', at: [2, 0], job: 'Team lead. Breaks the goal into tasks, gives each to the best specialist, checks and merges their work.' },
      { key: 'research', name: 'Researcher', agent: 'agent-researcher', at: [1, 2], network: true, job: 'Finds facts, docs and examples for the tasks it gets.' },
      { key: 'builder', name: 'Builder', agent: 'agent-coder', at: [2, 2], job: 'Writes code and makes changes for the tasks it gets.' },
      { key: 'reviewer', name: 'Reviewer', agent: 'agent-reviewer', at: [3, 2], job: 'Reviews and tests what the Builder made.' },
    ],
    hubs: [{
      key: 'team', name: 'Coordinator team', at: [2, 1], team: true, lead: 'coord',
      members: [
        { role: 'coord', title: 'Coordinator (lead)', instructions: 'Break the goal into tasks on the board. Hand each to the best specialist. Check results, merge them and report to the user.' },
        { role: 'research', title: 'Researcher', instructions: 'Take research tasks. Report facts with sources.' },
        { role: 'builder', title: 'Builder', instructions: 'Take build tasks. Say what you changed and how you tested it.' },
        { role: 'reviewer', title: 'Reviewer', instructions: 'Take review tasks. Test the work and report problems clearly.' },
      ],
    }],
    start: { kind: 'hub', hub: 'team', to: 'lead' },
  },
  {
    id: 'hierarchical-teams',
    name: 'Hierarchical teams',
    group: 'team',
    aka: ['Hierarchical task decomposition', 'Teams of teams', 'Supervisor of supervisors'],
    tagline: 'A director leads team leads; each lead runs its own small team.',
    how: 'Three agent teams. The Director leads the Leadership team (the Research lead and the Delivery lead). Each lead also leads its own team: Research (two researchers) and Delivery (a builder and a tester). The Director splits the goal between the leads, and each lead splits its part again. Use this for big goals that would overload one coordinator.',
    whenToUse: ['Big, multi-part goals', 'Parts that need their own planning', 'One coordinator would have too many specialists'],
    avoidWhen: ['Small or medium goals (use Coordinator & specialists)', 'Cost or speed matters: more levels mean more turns'],
    cost: 'High', speed: 'Low', control: 'Medium',
    sources: [SRC.google, SRC.microsoft, SRC.aws],
    roles: [
      { key: 'director', name: 'Director', agent: 'agent-planner', at: [2.5, 0], job: 'Leads the leads. Splits the goal between Research and Delivery and owns the final result.' },
      { key: 'rlead', name: 'Research lead', agent: 'agent-researcher', at: [1.5, 2], network: true, job: 'Member of Leadership; leads the Research team. Splits research work and merges findings.' },
      { key: 'dlead', name: 'Delivery lead', agent: 'agent-planner', at: [3.5, 2], job: 'Member of Leadership; leads the Delivery team. Plans the build and gets it tested.' },
      { key: 'ra', name: 'Researcher A', agent: 'agent-researcher', at: [1, 4], network: true, job: 'Research team member.' },
      { key: 'rb', name: 'Researcher B', agent: 'agent-researcher', at: [2, 4], network: true, job: 'Research team member.' },
      { key: 'builder', name: 'Builder', agent: 'agent-coder', at: [3, 4], job: 'Delivery team member. Makes the changes.' },
      { key: 'tester', name: 'Tester', agent: 'agent-reviewer', at: [4, 4], job: 'Delivery team member. Tests the changes.' },
    ],
    hubs: [
      {
        key: 'lead', name: 'Leadership', at: [2.5, 1], team: true, lead: 'director',
        members: [
          { role: 'director', title: 'Director (lead)', instructions: 'Split the goal between the Research lead and the Delivery lead. Merge their results and report to the user.' },
          { role: 'rlead', title: 'Research lead', instructions: 'Take research tasks and run them in your Research team. Report back here.' },
          { role: 'dlead', title: 'Delivery lead', instructions: 'Take delivery tasks and run them in your Delivery team. Report back here.' },
        ],
      },
      {
        key: 'research', name: 'Research team', at: [1.5, 3], team: true, lead: 'rlead',
        members: [
          { role: 'rlead', title: 'Research lead', instructions: 'Split the research the Director gave you between your researchers and merge their findings.' },
          { role: 'ra', title: 'Researcher', instructions: 'Take research tasks. Report facts with sources.' },
          { role: 'rb', title: 'Researcher', instructions: 'Take research tasks. Report facts with sources.' },
        ],
      },
      {
        key: 'delivery', name: 'Delivery team', at: [3.5, 3], team: true, lead: 'dlead',
        members: [
          { role: 'dlead', title: 'Delivery lead', instructions: 'Plan the build the Director gave you, hand tasks to the Builder and Tester, and report when it is done and tested.' },
          { role: 'builder', title: 'Builder', instructions: 'Take build tasks. Say what you changed and how you tested it.' },
          { role: 'tester', title: 'Tester', instructions: 'Take test tasks. Report what passed and what failed.' },
        ],
      },
    ],
    start: { kind: 'hub', hub: 'lead', to: 'lead' },
  },
  {
    id: 'group-debate',
    name: 'Group debate',
    group: 'team',
    aka: ['Group chat', 'Multi-agent debate', 'Swarm', 'Round table'],
    tagline: 'Agents with different views argue it out in a group chat; a moderator sums up.',
    how: 'A group chat with four voices: a Proposer who argues for an idea, a Skeptic who looks for holes, a Pragmatist who asks what is cheapest and simplest, and a Moderator (lead) who keeps it on track and writes the conclusion. You post the question; the chat stops after a few rounds.',
    whenToUse: ['Decisions with real trade-offs', 'Brainstorming and stress-testing an idea', 'You want to see the arguments, not only an answer'],
    avoidWhen: ['Tasks that need building, not deciding', 'Clear-cut questions with one right answer'],
    cost: 'Medium', speed: 'Medium', control: 'Low',
    sources: [SRC.google, SRC.microsoft, SRC.debate],
    roles: [
      { key: 'proposer', name: 'Proposer', agent: 'agent-planner', at: [1, 0], job: 'Argues for the strongest solution and improves it when challenged.' },
      { key: 'skeptic', name: 'Skeptic', agent: 'agent-reviewer', at: [3, 0], job: 'Looks for holes, risks and wrong assumptions.' },
      { key: 'pragmatist', name: 'Pragmatist', agent: 'agent-coder', at: [1, 2], job: 'Asks what is simplest, cheapest and fastest to do.' },
      { key: 'moderator', name: 'Moderator', agent: 'agent-planner', at: [3, 2], job: 'Keeps the chat on topic, asks the hard question, and writes the conclusion.' },
    ],
    hubs: [{
      key: 'debate', name: 'Debate', at: [2, 1], team: false, lead: 'moderator', limits: { rounds: 6, messages: 40, minutes: 45 },
      members: [
        { role: 'proposer', title: 'Proposer', instructions: 'Argue for the strongest solution. Improve it when others find holes. Be short.' },
        { role: 'skeptic', title: 'Skeptic', instructions: 'Find holes, risks and wrong assumptions. Be specific and fair. Be short.' },
        { role: 'pragmatist', title: 'Pragmatist', instructions: 'Push for the simplest, cheapest option that works. Be short.' },
        { role: 'moderator', title: 'Moderator (lead)', instructions: 'Keep it on topic and avoid repeats. After a few rounds, post the conclusion: decision, main reasons, open risks. Then mark the chat done.' },
      ],
    }],
    start: { kind: 'hub', hub: 'debate', to: 'all' },
  },
  {
    id: 'work-queue',
    name: 'Work queue with workers',
    group: 'team',
    aka: ['Producer-consumer', 'Worker pool', 'Map'],
    tagline: 'A planner splits the goal into many small items; a pool of workers takes them one by one.',
    how: 'The Planner turns the goal into small, independent work items and adds them to a queue. Three workers are woken when items arrive; each takes one item, does it, marks it done and takes the next. Good for long lists of similar tasks.',
    whenToUse: ['Many similar, independent tasks (files, tickets, pages)', 'You want work to keep going as items arrive'],
    avoidWhen: ['Few tasks or tasks that depend on each other', 'Each task needs a different specialist'],
    cost: 'Medium', speed: 'High', control: 'Medium',
    sources: [SRC.aws, SRC.google, SRC.anthropic],
    roles: [
      { key: 'planner', name: 'Planner', agent: 'agent-planner', at: [1, 1], job: 'Splits the goal into small, independent items and adds them to the Work queue. Checks the results at the end.' },
      { key: 'w1', name: 'Worker 1', agent: 'agent-coder', at: [3, 0], job: 'Takes items from the Work queue one at a time, does them, and marks them done.' },
      { key: 'w2', name: 'Worker 2', agent: 'agent-coder', at: [3, 1], job: 'Takes items from the Work queue one at a time, does them, and marks them done.' },
      { key: 'w3', name: 'Worker 3', agent: 'agent-coder', at: [3, 2], job: 'Takes items from the Work queue one at a time, does them, and marks them done.' },
    ],
    queue: {
      key: 'queue', name: 'Work queue', at: [2, 1],
      description: 'Small, independent work items. Each item says what to do and how to check it.',
      producers: ['planner'], workers: ['w1', 'w2', 'w3'],
    },
    start: { kind: 'session', role: 'planner' },
  },
];

function requirePattern(id: string): PatternSpec | null {
  return PATTERNS.find((pattern) => pattern.id === id) ?? null;
}

function roleName(spec: PatternSpec, key: string): string {
  return spec.roles.find((role) => role.key === key)?.name ?? key;
}

function startsWith(spec: PatternSpec): string {
  const start = spec.start;
  if (start.kind === 'flow') return 'Starts the flow with your goal.';
  if (start.kind === 'session') return `Sends your goal to "${roleName(spec, start.role)}".`;
  const hub = spec.hubs!.find((h) => h.key === start.hub)!;
  return start.to === 'lead'
    ? `Posts your goal to "${roleName(spec, hub.lead)}" in "${hub.name}".`
    : `Posts your question to everyone in "${hub.name}".`;
}

function preview(spec: PatternSpec): PatternPreview {
  const nodes: PatternPreview['nodes'] = spec.roles.map((role) => ({ id: role.key, label: role.name, kind: 'session', ...at(role.at) }));
  const edges: PatternPreview['edges'] = [];
  for (const [source, target, trigger] of spec.flow?.edges ?? []) {
    const approval = spec.flow!.nodes.find((node) => node.role === target)?.approval === true;
    edges.push({ source, target, kind: trigger === 'reject' ? 'reject' : 'success', ...(approval ? { approval } : {}) });
  }
  for (const hub of spec.hubs ?? []) {
    nodes.push({ id: `hub:${hub.key}`, label: hub.name, kind: hub.team ? 'team' : 'hub', ...at(hub.at) });
    for (const member of hub.members) {
      edges.push({ source: `hub:${hub.key}`, target: member.role, kind: member.role === hub.lead ? 'lead' : 'member' });
    }
  }
  if (spec.queue) {
    const queue = spec.queue;
    nodes.push({ id: `queue:${queue.key}`, label: queue.name, kind: 'queue', ...at(queue.at) });
    for (const role of queue.producers) edges.push({ source: role, target: `queue:${queue.key}`, kind: 'producer' });
    for (const role of queue.workers) edges.push({ source: `queue:${queue.key}`, target: role, kind: 'worker' });
  }
  return { nodes, edges };
}

export function listPatterns(): PatternSummary[] {
  return PATTERNS.map((spec) => ({
    id: spec.id, name: spec.name, group: spec.group, usesAgentFlow: Boolean(spec.flow), aka: spec.aka, tagline: spec.tagline, how: spec.how,
    whenToUse: spec.whenToUse, avoidWhen: spec.avoidWhen, cost: spec.cost, speed: spec.speed, control: spec.control,
    sources: spec.sources,
    roles: spec.roles.map((role) => ({ name: role.name, role: BUILTIN_AGENTS.find((agent) => agent.id === role.agent)?.name ?? role.agent, job: role.job })),
    startsWith: startsWith(spec),
    preview: preview(spec),
  }));
}

export function getPatternName(id: string): string | null {
  return requirePattern(id)?.name ?? null;
}

export const MAX_PATTERN_GOAL = 4000;

function runHint(spec: PatternSpec, flowName: string): string {
  const start = spec.start;
  if (start.kind === 'flow') {
    return `Open the flow **${flowName}** and press **Start**. Each step's result goes to the steps after it.` +
      (spec.flow!.nodes.some((node) => node.approval) ? ' The flow pauses before the approval step until you approve it in the flow panel.' : '');
  }
  if (start.kind === 'session') {
    return `Send the goal to **${roleName(spec, start.role)}** (open the session and type it, or send it a message).` +
      (spec.queue ? ` It adds work items to **${spec.queue.name}**, and the workers wake up and take them.` : '');
  }
  const hub = spec.hubs!.find((h) => h.key === start.hub)!;
  return start.to === 'lead'
    ? `Post the goal in **${hub.name}** to **${roleName(spec, hub.lead)}**.`
    : `Post the question in **${hub.name}**. Everyone answers; **${roleName(spec, hub.lead)}** sums up.`;
}

function playbook(spec: PatternSpec, goal: string, flowName: string): string {
  const lines = [
    `# ${spec.name}: playbook`,
    '',
    `> ${spec.tagline}`,
    '',
    'Every agent in this pattern reads this document. Find your name under **Who does what** and do that job.',
    '',
    '## Goal',
    '',
    goal || '_Not set yet. Write the goal here, or give it when you start._',
    '',
    '## How it works',
    '',
    spec.how,
    '',
    '## Who does what',
    '',
    ...spec.roles.map((role) => `- **${role.name}**: ${role.job}`),
    '',
    '## How to run it',
    '',
    runHint(spec, flowName),
    '',
    '## Use it when',
    '',
    ...spec.whenToUse.map((item) => `- ${item}`),
    '',
    '## Avoid it when',
    '',
    ...spec.avoidWhen.map((item) => `- ${item}`),
    '',
    `Also known as: ${spec.aka.join(', ')}.`,
    '',
    '## Sources',
    '',
    ...spec.sources.map((source) => `- [${source.title}](${source.url})`),
    '',
  ];
  return lines.join('\n');
}

/** The pattern as a space file, ready for importSpace. */
export function buildPatternFile(id: string, options: { name?: string; goal?: string } = {}): Record<string, unknown> | null {
  const spec = requirePattern(id);
  if (!spec) return null;
  const goal = (options.goal ?? '').trim().slice(0, MAX_PATTERN_GOAL);
  const spaceName = (options.name ?? '').trim() || spec.name;
  const flowName = `${spec.name} flow`;
  const sessionKey = (role: string) => `s-${role}`;
  const usedAgents = [...new Set(spec.roles.map((role) => role.agent))];
  const injectorId = 'pattern-injector';

  const sessions: Record<string, unknown>[] = [
    {
      key: 'playbook', name: `${spec.name}: playbook`, kind: 'document', container: null, ...at([0, 0]),
      card_size: null, card_color: null, permission_mode: 'ask', no_ask_user: false, model: null, reasoning_effort: null,
      notifications_muted: false, agents: [], allowed_subagents: [], plugins: [],
      document: playbook(spec, goal, flowName),
    },
    ...spec.roles.map((role) => ({
      key: sessionKey(role.key), name: role.name, kind: 'session', container: null, ...at(role.at),
      card_size: null, card_color: null,
      // Flows, teams and queues run agents unattended, which "ask" cannot do.
      permission_mode: role.network ? 'workspace_tools_network' : 'workspace_tools',
      no_ask_user: false, model: null, reasoning_effort: null, notifications_muted: false,
      agents: [{ id: role.agent, role: 'primary' }], allowed_subagents: [], plugins: [],
      injectors: spec.injector?.roles.includes(role.key) ? [{ id: injectorId, enabled: true }] : [],
    })),
  ];

  return {
    format: SPACE_FILE_FORMAT,
    version: SPACE_FILE_VERSION,
    exported_at: new Date().toISOString(),
    space: {
      name: spaceName,
      brief: null,
      agent_pool_mode: 'selected',
      agents: [...new Set([...DEFAULT_AGENT_POOL_IDS, ...usedAgents])],
      skills: [],
      injectors: [],
    },
    agents: BUILTIN_AGENTS.filter((agent) => usedAgents.includes(agent.id as BuiltinRole)).map((agent) => ({
      id: agent.id, name: agent.name, description: agent.description, color: agent.color,
      persona: agent.persona, focus: agent.focus, style: agent.style,
    })),
    skills: [],
    injectors: spec.injector ? [{ id: injectorId, name: spec.injector.name, body: spec.injector.body }] : [],
    containers: [],
    sessions,
    // The playbook's full text reaches every agent (a History link from a document shares all of it).
    links: spec.roles.map((role) => ({ source: 'playbook', target: sessionKey(role.key), type: 'full_history', custom_name: '', custom_definition: '' })),
    flows: spec.flow ? [{
      name: flowName,
      goal: goal || `${spec.name}: set the goal before you start.`,
      nodes: spec.flow.nodes.map((node) => ({
        key: node.role, session: sessionKey(node.role), name: node.name, role: node.type,
        instructions: node.instructions, approval_required: node.approval === true, max_retries: node.retries ?? 0,
      })),
      edges: spec.flow.edges.map(([source, target, trigger]) => ({ source, target, trigger })),
    }] : [],
    hubs: (spec.hubs ?? []).map((hub) => {
      const limits = hub.limits ?? (hub.team ? { rounds: 30, messages: 200, minutes: 240 } : { rounds: 8, messages: 50, minutes: 60 });
      return {
        key: `h-${hub.key}`, name: hub.name, goal: goal || spec.tagline, ...at(hub.at),
        card_size: null, card_color: null, is_team: hub.team, require_plan: false,
        max_rounds: limits.rounds, max_messages: limits.messages, max_minutes: limits.minutes, color: null,
        lead: sessionKey(hub.lead),
        members: hub.members.map((member) => ({ session: sessionKey(member.role), role: member.title, instructions: member.instructions })),
      };
    }),
    queues: spec.queue ? [{
      key: `q-${spec.queue.key}`, name: spec.queue.name, description: spec.queue.description, ...at(spec.queue.at),
      card_size: null, card_color: null, paused: false, auto_wake: true, lease_minutes: 60, max_attempts: 3,
      links: [
        ...spec.queue.producers.map((role) => ({ session: sessionKey(role), role: 'producer' })),
        ...spec.queue.workers.map((role) => ({ session: sessionKey(role), role: 'worker' })),
      ],
    }] : [],
    triggers: [],
    databases: [],
    functions: [],
    doc_folders: [],
    scheduled_agents: [],
  };
}

/**
 * "Start now": give the goal to whoever the pattern starts with. The ids are
 * those importSpace returned for the file buildPatternFile made.
 */
export function startPattern(id: string, created: { sessionIds: string[]; flowIds: string[]; hubIds: string[] }, goal: string): string {
  const spec = requirePattern(id);
  if (!spec) throw new Error('Pattern not found.');
  const start = spec.start;
  if (start.kind === 'flow') {
    startFlow(created.flowIds[0], goal);
    return 'Started the flow with your goal.';
  }
  if (start.kind === 'hub') {
    const hub = spec.hubs!.find((h) => h.key === start.hub)!;
    const hubId = created.hubIds[spec.hubs!.indexOf(hub)];
    const body = start.to === 'lead'
      ? `${goal}\n\nYou lead this ${hub.team ? 'team' : 'chat'}. The linked playbook "${spec.name}: playbook" explains the pattern and everyone's job.`
      : `${goal}\n\nThe linked playbook "${spec.name}: playbook" explains the pattern and everyone's job.`;
    postToHub(hubId, null, { body, to: start.to === 'lead' ? ['lead'] : undefined });
    return start.to === 'lead' ? `Posted your goal to ${roleName(spec, hub.lead)} in "${hub.name}".` : `Posted your question in "${hub.name}".`;
  }
  // Sessions come after the playbook document, in role order.
  const sessionId = created.sessionIds[1 + spec.roles.findIndex((role) => role.key === start.role)];
  sendMessage({
    fromSessionId: null,
    to: sessionId,
    body: `Goal: ${goal}\n\nYou are "${roleName(spec, start.role)}" in the "${spec.name}" pattern. Read the linked playbook "${spec.name}: playbook" (your AI Space context) for how it works and your job, then begin.`,
  });
  return `Sent your goal to ${roleName(spec, start.role)}.`;
}
