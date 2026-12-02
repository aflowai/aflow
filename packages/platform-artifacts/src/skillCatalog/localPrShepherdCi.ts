/**
 * The head's CI where its check runs cannot tell it: GitHub grants a
 * fine-grained personal access token no Checks permission, so on a private
 * repository the check runs answer 403, and a repository with no CI holds
 * none. The pass then reads the commit statuses and the Actions runs of the
 * head — a token holds Commit statuses and Actions read where it holds no
 * Checks — and judges the head's CI with the workflows the repository
 * configures. A repository that configures none, under a base that requires
 * no check, has nothing to wait for.
 */
import { REQUIRED_CHECKS_TASK } from './localPrShepherdMerge.js';
import {
  bind,
  ctx,
  FORGE,
  FORGE_READ_PROJECTION,
  HEAD_CI_TASK,
  out,
  REPOSITORY,
  SKIP,
} from './localPrShepherdWiring.js';

/** The check runs were refused, or GitHub holds none on the head. */
const CHECKS_SILENT = {
  anyOf: [
    'tasks.read-pr-checks.output.statusCode != 200',
    "tasks.read-pr-checks.output.data.state == 'none'",
  ],
  onMissingRef: SKIP,
};

const HEAD = { sha: out('read-pr', 'data.headSha') };

export const HEAD_CI_TASKS = [
  {
    taskId: 'read-head-statuses',
    name: "Read the head's commit statuses",
    goal: "Where the head's check runs were refused or there are none, read the commit statuses reported on the head and the contexts that passed.",
    type: 'operation' as const,
    operation: 'api.http.call',
    when: CHECKS_SILENT,
    // A read that failed is named `unread` in the verdict, which waits on it.
    optional: true,
    retryability: 'safe' as const,
    inputBindings: { ...REPOSITORY, ...HEAD },
    context: ctx('api.http.call'),
    inputTemplate: FORGE.readCommitStatuses({
      owner: bind('owner'),
      repo: bind('repo'),
      head: bind('sha'),
    }),
    outputProjection: FORGE_READ_PROJECTION,
  },

  {
    taskId: 'read-head-runs',
    name: "Read the head's CI runs",
    goal: "Where the head's check runs were refused or there are none, read the Actions runs started for the head.",
    type: 'operation' as const,
    operation: 'api.http.call',
    when: CHECKS_SILENT,
    optional: true,
    retryability: 'safe' as const,
    inputBindings: { ...REPOSITORY, ...HEAD },
    context: ctx('api.http.call'),
    inputTemplate: FORGE.readCiRuns({
      owner: bind('owner'),
      repo: bind('repo'),
      head: bind('sha'),
    }),
    outputProjection: FORGE_READ_PROJECTION,
  },

  {
    taskId: HEAD_CI_TASK,
    name: "Judge the head's CI",
    goal: "Where the head's check runs were refused or there are none, read the workflows the repository configures and judge the head's CI from them, the commit statuses and the Actions runs: failed, pending, passing, configured and not yet reported, or unreadable — and passing where the repository configures no CI. Say what was read, and what was refused, in words.",
    type: 'operation' as const,
    operation: 'api.http.call',
    when: CHECKS_SILENT,
    // A verdict that could not be judged leaves the check runs' refusal
    // standing, and the rules wait on it, naming it.
    optional: true,
    retryability: 'safe' as const,
    inputBindings: {
      ...REPOSITORY,
      checksStatus: out('read-pr-checks', 'statusCode'),
      statuses: out('read-head-statuses', 'data.state'),
      passed: out('read-head-statuses', 'data.passed'),
      runs: out('read-head-runs', 'data.state'),
      required: out(REQUIRED_CHECKS_TASK, 'data.encoded'),
    },
    context: ctx('api.http.call'),
    inputTemplate: FORGE.readCiVerdict({
      owner: bind('owner'),
      repo: bind('repo'),
      checksStatus: bind('checksStatus'),
      statuses: bind('statuses'),
      passed: bind('passed'),
      runs: bind('runs'),
      required: bind('required'),
    }),
    outputProjection: FORGE_READ_PROJECTION,
  },
];
