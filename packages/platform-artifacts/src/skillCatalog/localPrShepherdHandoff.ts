import {
  SHEPHERD_HANDOFF_CLOSE,
  SHEPHERD_HANDOFF_OPEN,
  SHEPHERD_HANDOFF_PINS,
  SHEPHERD_HANDS_OFF_LABEL,
  SHEPHERD_LEASE_ROOT,
  SHEPHERD_MERGE_OUTCOME_FIELDS,
  SHEPHERD_MERGE_OUTCOME_LINE,
} from '@aflow/schemas';
import { fromCommission, REMEDY, REMEDY_CHANGE_TASK } from './localPrShepherdRemedies.js';
import {
  recordBindings,
  recordText,
  RERUN_JUDGE_TASK,
  RERUN_READ_TASK,
  RERUN_TASK,
} from './localPrShepherdRerun.js';
import {
  bind,
  ctx,
  FORGE,
  FORGE_READ_PROJECTION,
  HANDOFF_READS,
  HEAD_CI_TASK,
  handoffBindings,
  handoffText,
  handoffValue,
  leaseBindings,
  leaseText,
  NUMBER,
  OURS,
  optionalPart,
  out,
  REPOSITORY,
  SKIP,
  text,
} from './localPrShepherdWiring.js';

/**
 * `shepherd/<owner>/<repo>/pulls/<number>.json`: a pull request's pinned
 * handoff, never a branch's, bound from `owner`, `repo` and `number`. Its one
 * spelling: Local Publish verifies a shepherd-rule override by reading the pin
 * here, and a read spelled apart from this write would refuse every one.
 */
export const HANDOFF_PIN_PATH = {
  $concat: [
    `${SHEPHERD_LEASE_ROOT}/`,
    bind('owner'),
    '/',
    bind('repo'),
    `/${SHEPHERD_HANDOFF_PINS}/`,
    { $text: [bind('number')] },
    '.json',
  ],
};

/** The login the pinned handoff was posted as: the one author whose record is trusted. */
const PINNED_AUTHOR = { author: out('read-handoff-pin', 'dataJson.author') };

/**
 * The handoff is trusted only from the pinned author, and only on this pull
 * request; with no pin, no author, and nothing trusted.
 */
const HANDOFF_TRUST = {
  owner: bind('owner'),
  repo: bind('repo'),
  author: bind('author'),
  number: bind('number'),
};

/** The handoff this pass wrote, from whichever write it was: posted, or rewritten. */
const HANDOFF_WRITES = ['handoff', 'handoff-edit'] as const;

function writtenBindings(name: string, path: string) {
  return Object.fromEntries(
    HANDOFF_WRITES.map((taskId) => [`${name}_${taskId.replace(/-/g, '_')}`, out(taskId, path)]),
  );
}

function writtenValue(name: string) {
  return { $firstOf: HANDOFF_WRITES.map((taskId) => bind(`${name}_${taskId.replace(/-/g, '_')}`)) };
}

// --- The handoff -------------------------------------------------------------

/**
 * The record a pass leaves: the last action and this pass's decision, as
 * `key: value` lines the next pass reads back (`parseShepherdHandoff`), then
 * the same in words. What was acted on comes from the record of the remedy
 * taken, and otherwise stands as the earlier record had it.
 */
/** The first of the alternatives each node offers, then `fallback`. */
function firstText(nodes: Array<{ $firstOf: unknown[] }>, fallback: string) {
  return { $firstOf: [...nodes.flatMap((node) => node.$firstOf), fallback] };
}

// The count and the check run a remedy acts on ride on its record, which only
// a remedy taken makes: a merge takes the lease too, and is no failure acted
// on. A re-run is recorded whatever GitHub answered, so it is never sent twice.
const ATTEMPTS = firstText([recordText('fixAttempt'), handoffText('priorAttempt')], '0');
const CHECK_RUN = firstText([recordText('actedCheckRun'), handoffText('priorCheckRun')], '');
const HEAD_SHA = firstText([leaseText('leaseHeadSha'), handoffText('priorHeadSha')], '');
const CLASSIFICATION = firstText(
  [{ $firstOf: [text('classification')] }, handoffText('priorClassification')],
  '',
);
const PUBLICATION = firstText(
  [{ $firstOf: [text('publicationRunId')] }, handoffText('priorPublication')],
  '',
);
const REMEDY_TAKEN = firstText([recordText('remedy'), handoffText('priorRemedy')], '');

/**
 * Each merge outcome an earlier pass recorded, carried forward: the rules
 * compare it to the head, so one recorded for a head a push has since moved
 * holds nothing back.
 */
const PRIOR_MERGE_OUTCOMES = SHEPHERD_MERGE_OUTCOME_FIELDS.flatMap((field) => [
  `\n${field}: `,
  firstText([handoffText(`prior_${field}`)], ''),
]);

/**
 * This pass's merge outcome, as the rule step that read it named it, with the
 * merge commit GitHub answered with, or else the head the request was pinned
 * to. The reader files it under the outcome's field, over one carried forward.
 */
const MERGE_OUTCOME = optionalPart(
  `\n${SHEPHERD_MERGE_OUTCOME_LINE}: `,
  bind('mergeOutcome'),
  ' ',
  { $firstOf: [text('mergeCommit'), text('mergeAgainCommit'), leaseText('leaseHeadSha')] },
);

/**
 * This pass's decision: the rule step's, unless the remedy it took ran and
 * published nothing, or re-ran the failed jobs and started no new attempt,
 * which makes the pass a wait. The reason keeps the rule step's words and adds
 * what came of the remedy. At most one remedy is judged in a pass.
 */
const REMEDY_DECISION = { $firstOf: [bind('remedyDecision'), bind('rerunDecision')] };
const DECISION = { $firstOf: [REMEDY_DECISION, bind('decision')] };
const REASON = {
  $firstOf: [
    { $concat: [bind('reason'), ' ', bind('remedyReason')] },
    { $concat: [bind('reason'), ' ', bind('rerunReason')] },
    bind('reason'),
  ],
};

/**
 * The re-run as recorded, what GitHub answered it, and the run as the one read
 * after it found it. A call that timed out or lost its answer has no status.
 */
const RERUN_ANSWER = optionalPart(
  '\n\nThe re-run of the failed jobs, recorded as `',
  bind('rerunRecorded'),
  '`: GitHub ',
  {
    $firstOf: [
      { $concat: ['answered ', text('rerunStatus'), optionalPart(': ', text('rerunMessage'))] },
      'gave no answer',
    ],
  },
  '.',
  optionalPart(
    ' Read once after it, the run stands at attempt ',
    text('rerunAttempt'),
    ', ',
    text('rerunState'),
    '.',
  ),
);

const HANDOFF_BODY = {
  $concat: [
    `${SHEPHERD_HANDOFF_OPEN}\n`,
    'attemptCount: ',
    ATTEMPTS,
    '\ncheckRunId: ',
    CHECK_RUN,
    '\nheadSha: ',
    HEAD_SHA,
    '\ndecision: ',
    DECISION,
    '\nclassification: ',
    CLASSIFICATION,
    '\nremedy: ',
    REMEDY_TAKEN,
    '\npublicationRunId: ',
    PUBLICATION,
    ...PRIOR_MERGE_OUTCOMES,
    MERGE_OUTCOME,
    `\n${SHEPHERD_HANDOFF_CLOSE}\n`,
    '**Local PR Shepherd** — this pass: `',
    DECISION,
    '`. ',
    REASON,
    optionalPart(
      '\n\nCI on the head, read where its check runs could not tell it: ',
      text('ciReads'),
      '.',
    ),
    optionalPart(
      '\n\nRequired checks not passed on the head: ',
      { $firstOf: [text('ciRequiredUnmet'), text('requiredUnmet')] },
      '.',
    ),
    RERUN_ANSWER,
    optionalPart('\n\nThe merge: ', bind('mergeReason')),
    optionalPart(' GitHub answered ', text('mergeStatus'), ': ', text('mergeMessage')),
    optionalPart(
      ' Attempted again, GitHub answered ',
      text('mergeAgainStatus'),
      ': ',
      text('mergeAgainMessage'),
    ),
    optionalPart(
      '\n\nThis pass handed the case to the Helmsman: a conversation of its own starts on it (schedule `',
      text('handOverSchedule'),
      '`), with what the pass read and decided.',
    ),
    '\n\nFailures acted on: ',
    ATTEMPTS,
    '. Last acted on check run `',
    firstText([recordText('actedCheckRun'), handoffText('priorCheckRun')], 'none'),
    '`; the remedy question answered `',
    firstText(
      [{ $firstOf: [text('classification')] }, handoffText('priorClassification')],
      'nothing',
    ),
    '`; publication run `',
    firstText([{ $firstOf: [text('publicationRunId')] }, handoffText('priorPublication')], 'none'),
    `\`.\n\n_The shepherd never approves or closes a pull request, and merges one only where its folder's merge posture is \`when-green\`. Label it \`${SHEPHERD_HANDS_OFF_LABEL}\` to have it left alone._`,
  ],
};

const HANDOFF_BINDINGS = {
  ...REPOSITORY,
  decision: out('decide', 'decision'),
  reason: out('decide', 'reason'),
  remedyDecision: out(REMEDY_CHANGE_TASK, 'decision'),
  remedyReason: out(REMEDY_CHANGE_TASK, 'reason'),
  rerunDecision: out(RERUN_JUDGE_TASK, 'decision'),
  rerunReason: out(RERUN_JUDGE_TASK, 'reason'),
  rerunRecorded: out('record-rerun', 'decision'),
  rerunStatus: out(RERUN_TASK, 'statusCode'),
  rerunMessage: out(RERUN_TASK, FORGE.refusalMessagePath),
  rerunAttempt: out(RERUN_READ_TASK, 'attempt'),
  rerunState: out(RERUN_READ_TASK, 'state'),
  ...recordBindings('fixAttempt', 'round.attempt'),
  ...recordBindings('actedCheckRun', 'round.checkRunId'),
  ...Object.fromEntries(
    SHEPHERD_MERGE_OUTCOME_FIELDS.flatMap((field) =>
      Object.entries(handoffBindings(`prior_${field}`, `data.${field}`)),
    ),
  ),
  requiredUnmet: out('read-pr-checks', 'data.required.summary'),
  ciRequiredUnmet: out(HEAD_CI_TASK, 'data.required.summary'),
  ciReads: out(HEAD_CI_TASK, 'data.reads'),
  mergeOutcome: out('record-merge', 'decision'),
  mergeReason: out('record-merge', 'reason'),
  mergeCommit: out('merge', FORGE.merge.commitPath),
  mergeStatus: out('merge', 'statusCode'),
  mergeMessage: out('merge', FORGE.refusalMessagePath),
  mergeAgainCommit: out('merge-again', FORGE.merge.commitPath),
  mergeAgainStatus: out('merge-again', 'statusCode'),
  mergeAgainMessage: out('merge-again', FORGE.refusalMessagePath),
  handOverSchedule: out('hand-over-to-agent', 'scheduleId'),
  ...leaseBindings('leaseHeadSha', 'lease.inlineJson.headSha'),
  ...handoffBindings('priorAttempt', 'data.attemptCount'),
  ...handoffBindings('priorCheckRun', 'data.checkRunId'),
  ...handoffBindings('priorHeadSha', 'data.headSha'),
  ...handoffBindings('priorClassification', 'data.classification'),
  ...handoffBindings('priorPublication', 'data.publicationRunId'),
  classification: out('classify-failure', `${REMEDY}.value`),
  ...recordBindings('remedy', 'decision'),
  ...handoffBindings('priorRemedy', 'data.remedy'),
  publicationRunId: out('publish', 'runId'),
};

const REMEDY_MERGED_FROM = fromCommission('merge.from');

/**
 * The base the remedy for {@link CHECK_RUN} was taken against: the base a
 * commission merged in, else where the base stood when this pass took its
 * remedy, else the one the pin kept. A remedy's record is made only on a remedy taken,
 * so a pass that waits carries the earlier base rather than recording its own.
 */
const REMEDY_BASE = firstText(
  [
    { $firstOf: Object.keys(REMEDY_MERGED_FROM).map((name) => text(name)) },
    recordText('remedyBase'),
    { $firstOf: [text('priorRemedyBase')] },
  ],
  '',
);

/** What {@link ATTEMPTS}, {@link CHECK_RUN} and {@link REMEDY_BASE} read, for the pin that keeps them. */
const ATTEMPT_STATE_BINDINGS = {
  ...REPOSITORY,
  ...recordBindings('fixAttempt', 'round.attempt'),
  ...recordBindings('actedCheckRun', 'round.checkRunId'),
  ...handoffBindings('priorAttempt', 'data.attemptCount'),
  ...handoffBindings('priorCheckRun', 'data.checkRunId'),
  ...REMEDY_MERGED_FROM,
  ...recordBindings('remedyBase', 'round.baseSha'),
  priorRemedyBase: out('read-handoff-pin', 'dataJson.remedyBaseSha'),
};

/**
 * Written where a handoff read answered: only on the loop's own pull request,
 * not labelled hands-off, since the reads run only there. A handoff found is
 * rewritten; none found, one is posted.
 */
function handoffWhen(found: boolean) {
  return {
    anyOf: HANDOFF_READS.map((taskId) => `tasks.${taskId}.output.data.found == ${String(found)}`),
    onMissingRef: SKIP,
  };
}

/** Which comment is the handoff, then the handoff itself: by the pinned id, or from the newest page. */
export const HANDOFF_READ_TASKS = [
  {
    taskId: 'read-handoff-pin',
    name: 'Read which comment is the handoff',
    goal: 'Read the handoff pinned for this pull request — the comment’s id and the login it was posted as — so the handoff is read by its id wherever it sits in a long conversation, and trusted only from that author. A read that finds no pin is the first pass’s; a read that fails is not, since the pin may be there.',
    type: 'operation' as const,
    operation: 'memory.store.get',
    when: {
      allOf: [...OURS.allOf, 'tasks.read-pr.output.data.handsOff == false'],
      onMissingRef: SKIP,
    },
    // No pin succeeds as `found: false`, so a failure here is a pin that
    // could not be read, never its absence. It stays optional so the
    // rules decide it — as wait — rather than the run failing.
    optional: true,
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings: { ...REPOSITORY, ...NUMBER },
    context: ctx('memory.store.get'),
    inputTemplate: {
      target: { path: HANDOFF_PIN_PATH },
      view: 'content',
      ifMissing: 'absent',
    },
  },

  {
    taskId: 'read-pr-handoff-pinned',
    name: 'Read the pinned handoff',
    goal: 'Read the pinned handoff comment by its id, and take its record only where the pinned author wrote it, on this pull request.',
    type: 'operation' as const,
    operation: 'api.http.call',
    when: {
      expression: 'tasks.read-handoff-pin.output.dataJson.commentId != null',
      onMissingRef: SKIP,
    },
    // GitHub's answer stands with its status: a 404 — the comment deleted,
    // the pin stale — is the one answer the newest page is read after. Any
    // other, or a call that fails outright, leaves the record unread, and
    // the rules wait on it.
    optional: true,
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings: {
      ...REPOSITORY,
      ...NUMBER,
      ...PINNED_AUTHOR,
      commentId: out('read-handoff-pin', 'dataJson.commentId'),
    },
    context: ctx('api.http.call'),
    inputTemplate: FORGE.readHandoff({ ...HANDOFF_TRUST, comment: bind('commentId') }),
    outputProjection: {
      statusCode: { path: 'statusCode', onMissing: 'error' as const },
      data: { path: 'data', onMissing: 'error' as const },
    },
  },

  {
    taskId: 'read-pr-handoff',
    name: 'Read the handoff',
    goal: 'Where no handoff is pinned, or the pinned comment is gone (404), read the newest page of the pull request’s conversation for the handoff the pinned author left on it. With no pin there is no author to trust, and no record is taken: the pass decides as on a pull request with none. A pinned comment that is gone is no first pass: the pin kept the failures acted on and the check run last acted on, and with no handoff on the page the read answers those, so deleting the comment restarts neither the budget nor the guard. Where the pin, or the pinned comment, could not be read it is not read either: past one page of conversation the newest holds no handoff rewritten in place, so no handoff is written over a record that may exist.',
    type: 'operation' as const,
    operation: 'api.http.call',
    // Either clause implies the loop's own pull request, not labelled
    // hands-off: the pin is read only there, and the pinned comment only
    // after it. An unread pin or pinned comment matches neither, leaving
    // both handoff reads empty — which keeps the handoff writes, and the
    // pin's rewrite, from running.
    when: {
      anyOf: [
        'tasks.read-handoff-pin.output.found == false',
        'tasks.read-pr-handoff-pinned.output.statusCode == 404',
      ],
      onMissingRef: SKIP,
    },
    retryability: 'safe' as const,
    inputBindings: {
      ...REPOSITORY,
      ...NUMBER,
      ...PINNED_AUTHOR,
      carriedAttempts: out('read-handoff-pin', 'dataJson.attemptCount'),
      carriedCheckRun: out('read-handoff-pin', 'dataJson.checkRunId'),
      page: out('read-pr', 'data.commentPages'),
    },
    context: ctx('api.http.call'),
    // With the attempt state the pin kept, wherever a pin holds one: the
    // newest page is read with a pin only after its comment answered 404, and
    // a deleted record is not a first pass.
    inputTemplate: FORGE.findHandoff({
      ...HANDOFF_TRUST,
      page: bind('page'),
      carried: { attempts: bind('carriedAttempts'), checkRun: bind('carriedCheckRun') },
    }),
    outputProjection: FORGE_READ_PROJECTION,
  },
];

/** The handoff this pass leaves — posted, or rewritten — and the pin naming it for the next pass. */
export const HANDOFF_WRITE_TASKS = [
  {
    taskId: 'handoff',
    name: 'Write the handoff',
    goal: 'Post the handoff comment on the pull request — the record the next pass reads — where none is there yet.',
    type: 'operation' as const,
    operation: 'api.http.call',
    dependsOn: ['release'],
    when: handoffWhen(false),
    // A second attempt would post a second handoff.
    retryability: 'unsafe' as const,
    maxAttempts: 1,
    inputBindings: { ...HANDOFF_BINDINGS, ...NUMBER },
    context: ctx('api.http.call'),
    inputTemplate: FORGE.postHandoff({
      owner: bind('owner'),
      repo: bind('repo'),
      number: bind('number'),
      body: HANDOFF_BODY,
    }),
  },

  {
    taskId: 'handoff-edit',
    name: 'Rewrite the handoff',
    goal: 'Rewrite the handoff comment on the pull request with this pass’s record, where the last pass left one.',
    type: 'operation' as const,
    operation: 'api.http.call',
    dependsOn: ['release'],
    when: handoffWhen(true),
    retryability: 'safe' as const,
    inputBindings: {
      ...HANDOFF_BINDINGS,
      ...handoffBindings('commentId', 'data.commentId'),
    },
    context: ctx('api.http.call'),
    inputTemplate: FORGE.updateHandoff({
      owner: bind('owner'),
      repo: bind('repo'),
      comment: handoffValue('commentId'),
      body: HANDOFF_BODY,
    }),
  },

  {
    taskId: 'remember-handoff',
    name: 'Pin the handoff',
    goal: 'Pin the handoff comment this pass wrote — posted, or found on the newest page and rewritten — for this pull request: its id, the login GitHub says it was written as, and the failures acted on and check run last acted on that it records. The next pass reads it by its id however long the conversation grows, and trusts its record from that author only; where the comment has been deleted, that attempt state still stands.',
    type: 'operation' as const,
    operation: 'memory.store.put',
    when: {
      anyOf: [
        'tasks.handoff.output.statusCode == 201',
        'tasks.handoff-edit.output.statusCode == 200',
      ],
      onMissingRef: SKIP,
    },
    retryability: 'safe' as const,
    inputBindings: {
      ...ATTEMPT_STATE_BINDINGS,
      ...NUMBER,
      ...writtenBindings('commentId', FORGE.handoffWritten.idPath),
      ...writtenBindings('author', FORGE.handoffWritten.authorPath),
    },
    context: ctx('memory.store.put'),
    inputTemplate: {
      path: HANDOFF_PIN_PATH,
      writeMode: 'upsert',
      docType: 'json',
      mimeType: 'application/json',
      indexing: 'disabled',
      summary: 'The Local PR Shepherd’s handoff comment on this pull request.',
      content: {
        inlineJson: {
          commentId: writtenValue('commentId'),
          author: writtenValue('author'),
          // As the comment records them, as text: read back into the handoff preset.
          attemptCount: ATTEMPTS,
          checkRunId: CHECK_RUN,
          remedyBaseSha: REMEDY_BASE,
        },
      },
    },
  },
];
