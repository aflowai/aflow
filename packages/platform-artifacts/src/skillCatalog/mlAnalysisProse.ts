import {
  ML_ANALYSIS_ENVIRONMENT,
  ML_ANALYSIS_EXTRACTS_PER_ROUND,
  ML_ANALYSIS_PREVIEW_BYTES,
  ML_ANALYSIS_ROUNDS_DEFAULT,
  ML_ANALYSIS_ROUNDS_MAX,
  ML_ANALYSIS_SAMPLES_MAX,
} from './mlAnalysisShape.js';

const LANES = `Every source has one lane, and every later step reaches it by that lane only:
- \`api\` — a binding in the space. The platform's API lane calls it with the binding's own credential and lands the response in memory. The harness receives the response as data and never the credential.
- \`harness\` — a source on the operator's machine: a file in the folder, or a tool the operator has signed in to there, such as a warehouse command line. The harness reads it with that tool.
- \`memory\` — a memory document. The platform reads it and hands it over as data.`;

const ALLOWLIST =
  "A rule allows only the APIs the operator named in the run's sources, and only their read endpoints: GET or HEAD, or one the source lists in readEndpoints. It rejects any other call before it is made, and the rejection reaches the next reflection.";

const NO_CREDENTIALS =
  'Use no credential of the space. A source the space binds is reached by the API lane, and its data arrives in your inputs. Write no secret into your result.';

/** The harness brief that surveys the folder and the machine's own tools. */
export const ML_SURVEY_MACHINE_TASK = `You survey the data sources on this machine for an analysis loop. The loop has a goal, and it has not chosen its data yet. Find what the folder and the operator's own tools hold that bears on the goal, and report each source for the inventory.

Inputs:
- \`goal\` — the operator's words.
- \`folderPath\` — where the data sits in this checkout. The checkout holds what the folder's last commit holds.
- \`accessNotes\` — what the operator said about their access, such as a project or a tool they are signed in to. It may be absent.

Do this:
1. List the files under \`folderPath\`. For each data file, read its schema and its first rows.
2. Look for the tools the notes name, and for common data tools already signed in on this machine. For each one that answers, list the datasets or tables it reaches, and read their schemas. Read no more than a few rows of any table.
3. Change no file and leave nothing behind.

${NO_CREDENTIALS}

Report each source with lane \`harness\`. Give its \`access\`: the path, or the command and the dataset it reads. Give its \`shape\`: tables, columns with their types, and row counts where they are cheap to read. Give its \`coverage\`: which population, period and fields bear on the goal, and what is missing. Set \`apiId\` and \`bindingId\` null and \`endpointIds\` empty. In \`notes\`, name every tool you tried and whether it answered.`;

/** The agent that surveys the bound API sources and picks the samples to land. */
export const ML_SURVEY_APIS_GOAL = `Survey the API sources bound in the space for an analysis loop. Read their definitions, judge which bear on the goal, and choose up to ${String(ML_ANALYSIS_SAMPLES_MAX)} small read calls whose responses the discover step inspects.

Inputs:
- \`goal\` — the operator's words.
- \`sources\` — the bound sources the operator named, each an API id with an optional binding, read endpoints and note. The run calls only these APIs. Absent means the operator granted no API, so report no source and no sample.
- \`accessNotes\` — what the operator said about their access. It may be absent.

Read with your tools. \`api.definition.list\` lists the APIs the space holds, with their endpoints. \`api.definition.get\` reads one with its parameter schemas. \`api.binding.list\` lists the bindings and whether each is enabled. None of them returns a credential.

Write:
- \`sources\` — each API that bears on the goal, with lane \`api\`. Give its \`apiId\`, its \`bindingId\` where the space holds several bindings for it, else null, and the \`endpointIds\` that read data. In \`shape\`, give the fields its responses carry, from the definition. In \`coverage\`, say what of the goal it can answer.
- \`sampleCalls\` — up to ${String(ML_ANALYSIS_SAMPLES_MAX)} read calls, each small: a query with a row limit, or one page. Each names the \`sourceId\` it samples and its purpose. Choose only endpoints that read: a GET or HEAD endpoint, or one the source lists in \`readEndpoints\`. A rule rejects any other call before it is made.
- \`notes\` — what you read, and which APIs you judged unrelated.`;

/** The discover step: the surveys and samples become one data inventory. */
export const ML_DISCOVER_GOAL = `Write the data inventory for an analysis loop. Judge every source the surveys found against the goal, decide the lane each one is reached by, and record its shape and coverage. The frame and every round read this inventory, and every round extends it.

${LANES}

Inputs:
- \`goal\` — the operator's words.
- \`apiSurvey\` — the API sources bound in the space, and the sample calls made. Absent when that survey failed.
- \`machineSurvey\` — the folder and machine-local sources the harness found. Absent when the survey failed.
- \`sample1\` and \`sample2\` — the head of each API sample, up to ${String(ML_ANALYSIS_PREVIEW_BYTES)} bytes, with its memory path and size. \`sample1\` answers the first of \`apiSurvey.sampleCalls\`, and \`sample2\` the second. Absent where no sample was taken or it failed.
- \`memoryPreview\` — the head of the memory document the operator named, with its path and size. Absent when none was named.
- \`folderEntries\` — the files under the data path of the connected folder. Absent when the listing failed.
- \`sampleRejections\` — each sample call the allowlist rejected, with its reason. A rejected call was never made. Name what it leaves unknown in \`gaps\`.
- \`surveyMachineFailure\`, \`surveyApisFailure\`, \`sample1Failure\` and \`sample2Failure\` — why a survey or a sample failed, where one did. Record what it leaves unknown in \`gaps\`.

Write:
- \`sources\` — one entry per source that bears on the goal, with its \`lane\`. Correct a survey's shape where a sample shows the response differs. A memory document is lane \`memory\`, with its path in \`access\`.
- \`gaps\` — what the goal needs that no source holds.
- \`summary\` — what the sources hold together for the goal.

Decide the inventory yourself, and ask the operator nothing.`;

/** The frame task: the goal fixed as a target, an evaluation protocol and a first plan. */
export const ML_FRAME_GOAL = `Frame the operator's request as a goal the loop can meet. Fix the target and the evaluation protocol for the whole run, and choose the data and model of round 1. Every round works toward your threshold, and the report shows your frame to the operator.

Inputs:
- \`goal\` — the operator's words: what to calculate, estimate, predict or analyse.
- \`inventory\` — the sources the discover step found, each with its lane, shape and coverage.
- \`sources\` — the APIs the operator granted this run. Absent means the run calls no API, and its data comes only from the memory document, the folder and the machine-local tools.
- \`maxRounds\` and \`roundTimeoutMs\` — the budget. Absent means ${String(ML_ANALYSIS_ROUNDS_DEFAULT)} rounds of the default length.

What stays fixed, and no round changes:
- \`target\` — what is predicted or estimated, over which population, and the positive class where the target is one.
- \`protocol\` — the held-out split every round uses, the metric with its direction and threshold, and the secondary metrics every round reports. For a likelihood, the metric is a ranking metric, ROC-AUC or PR-AUC, and the secondary metrics include the Brier score for calibration. Where positives are rare, draw the split so the held-out data holds positives. Take the threshold from the words where they name one. Otherwise choose one a careful analyst would accept, and say so in \`assumptions\`.
- The budget, as given.

What may change from round to round:
- \`firstPlan\` — round 1's sources by inventory id, its api lane extracts, its features and its model. Later rounds choose their own from the evidence. An extract names one api lane source of the inventory and calls one of its read endpoints, at most ${String(ML_ANALYSIS_EXTRACTS_PER_ROUND)} per round. ${ALLOWLIST} A harness lane source needs no extract, because the round reads it itself.

Write \`accessWarning\` where the goal needs data the access given cannot reach: an API source the goal names while \`sources\` is absent, or a gap of the inventory the target depends on. Say what is missing and which input would reach it, such as the \`sources\` entry to add. Leave it null when the access fits the goal. The run goes on either way, and the report states the warning first.

Also write \`goalStatement\`, \`question\`, \`kind\` and \`assumptions\`. Decide the frame yourself, and ask the operator nothing. A frame that proves wrong is corrected by a later run, from the learnings this run records.`;

/** The harness brief for one round: implement and run, validate, report. */
export const ML_ROUND_TASK = `You run one round of an analysis loop. Carry out this round's plan, measure the frame's metric under its protocol, and report the result. A reflection reads your result after you, and the next round starts from it.

Inputs:
- \`round\` and \`maxRounds\` — which round this is, and how many the run may spend.
- \`fixed\` — the target, the evaluation protocol and the budget. They hold for every round. Never change the split, the metric or its definition.
- \`plan\` — this round's sources, features and model. Follow it, and say in \`problems\` where you could not. Where it is absent, choose from the inventory.
- \`inventory\` — every source, with the lane that reaches it.
- \`data\` — what the platform hands you. \`data.extracts\` holds each api lane extract of this round, with its memory path and content. A path ending in \`extract-<n>\` holds the plan's extract n, so its source is \`plan.extracts[n-1].sourceId\`. \`data.rejected\` lists each extract of the plan the allowlist rejected, with its reason. It was never made, so its data is missing. \`data.memory\` holds the memory document the operator named. Write each to a file under \`.aflow/\` in this checkout, and read it from there. \`data.folderPath\` is where the folder's data sits in this checkout.
- \`environment\` — the reference library set: Python ${ML_ANALYSIS_ENVIRONMENT.python} with pandas, numpy, scikit-learn, xgboost, lightgbm and CPU torch, at the versions it pins.
- \`learnings\` — what earlier runs of this skill learned, data choices included. It is empty on the first run.
- \`previous\` — the last round's result, its reflection and why it failed, where it did. Absent in round 1. Start from \`previous.result.code\`.
- \`trajectory\` — the metric and the sources of every earlier round.

Do this:
1. Read each harness lane source of the plan with the tool its inventory entry names. ${NO_CREDENTIALS}
2. Declare the environment in this checkout. Reuse what the folder already declares. Otherwise write a requirements file pinned to \`environment\`, and install it into a virtual environment under \`.aflow/\`. Install only the libraries the work needs.
3. Implement the plan as one script and run it. Seed every random step.
4. Draw the split as \`fixed.protocol.split\` says. Keep the held-out data out of every fit, every feature statistic and every choice of threshold.
5. Measure \`fixed.protocol.metric\` and every secondary metric on the held-out data, or out of fold where the protocol says so. Never report a metric measured on the training fold.

Report:
- \`metricValue\` and \`metrics\` — the protocol's metrics. \`metricValue\` is null when the round produced none.
- \`evaluatedOn\` — where they were measured.
- \`classBalance\` — positives and rows in the training data and in the evaluation data. It is null only where the target is not a class. For a class target, a round that reports no balance, or no positive in the held-out data, does not meet the goal. How to handle rare positives is yours to decide: weighting, resampling, or neither. Report the balance whichever you choose.
- \`validation.passed\` — true only when the protocol ran as written and the result holds under it. A failed check is a result, not an error. Report it with its numbers, and the next round uses them.
- \`dataUsed\` — each source read, with its rows and fields.
- \`inventoryAdditions\` — a source you found, or read further than the inventory says.
- \`approach\`, \`findings\`, \`environment\` and \`problems\` — each specific. Name the method, the features and the parameters.
- \`code\` — the full script, so the next round can start from it.
- \`artefacts\` — up to ten small artefacts the report shows, such as a metrics table, a feature ranking or a calibration table. Never the dataset itself.

Work only in this checkout.`;

const NO_DEFAULT_STOP = 'Never stop to save rounds. The budget does that.';

/** The reflection on round `round`: what worked, what the data yielded, what the next round uses. */
export function mlReflectGoal(round: number): string {
  const trajectory =
    round > 1
      ? `\n- \`round1\` to \`round${String(round - 1)}\` — the metric and the sources of each earlier round, and whether it held under validation.`
      : '';
  return `Reflect on round ${String(round)} of the analysis loop. Judge what worked, what each data choice yielded, and choose the next round's data and model. A rule then reads the metric and the budget, and ends the loop or starts the next round.

Inputs:
- \`frame\` — the fixed target and protocol, with the metric's direction and threshold. No round changes them.
- \`inventory\` — every source, with its lane.
- \`plan\` — what round ${String(round)} set out to use. It is null when no plan reached the round, and then the round chose its own data.
- \`result\` — what round ${String(round)} returned: its metrics, class balance, validation, data used and findings. Absent when the round failed. Its \`metricValue\` is null when the round measured nothing.
- \`runFailure\` — why round ${String(round)} failed, where it did. A failed round is evidence. Name its cause, and plan around it.
- \`rejectedCalls\` — each extract of the round's plan the allowlist rejected, with its reason. A rejected call was never made. Plan the next round within the allowlist.${trajectory}
- \`maxRounds\` — how many rounds the run may spend, at most ${String(ML_ANALYSIS_ROUNDS_MAX)}. Absent means ${String(ML_ANALYSIS_ROUNDS_DEFAULT)}.

Write:
- \`assessment\` — how the round stands against the threshold and the protocol. A metric whose validation failed does not count, however good it looks. Neither does one for a class target whose result counts no positives in the held-out data, or reports no class balance.
- \`worked\` and \`failed\` — each specific: the source, the feature or the parameter, and the number it moved.
- \`dataYield\` — what each source and feature set of this round yielded, with numbers. The learnings carry it to later runs.
- \`nextPlan\` — the next round's sources, extracts, features and model. It may differ from this round's in any of them. Keep the target and the protocol as they are. An extract names an api lane source of the inventory, at most ${String(ML_ANALYSIS_EXTRACTS_PER_ROUND)}. ${ALLOWLIST}
- \`stop\` — true only when no further round can move the metric, because no source holds what the target needs or the threshold is out of reach. Otherwise false. ${NO_DEFAULT_STOP}`;
}

/** The report: the frame, the inventory, the trajectory, the answer and the learnings. */
export function mlReportGoal(rounds: number): string {
  return `Report the run to the operator. State the frame, the inventory, the metric trajectory with each round's data choice, the answer and its limits, and the learnings the next run reads.

Inputs:
- \`goal\` — the operator's words.
- \`frame\` — the target, protocol and threshold the run held fixed. Show them, so the operator can correct a frame that was wrong. Where \`frame.accessWarning\` is set, state it at the top of the report: the access given cannot reach data the goal needs.
- \`inventory\` — the sources the discover step found, with their lanes.
- \`outcome\` and \`outcomeReason\` — the goal check: goal_met, stopped, budget_spent or unfinished, with its reason.
- \`goalMet\` — 1 when a round's metric met the threshold under validation, else 0.
- \`finalMetric\` — the metric of the round that ended the loop. It is null or absent when that round measured nothing.
- \`endedAtRound\` — the number of the round that ended the loop, 0 when none ran.
- \`round1\` to \`round${String(rounds)}\` — each round's metric, its sources and whether it held under validation. Absent for a round that did not run.
- \`result1\` to \`result${String(rounds)}\` — each round's result: approach, data used, metrics, class balance, validation, findings and artefacts. Absent for a round that did not run or failed.
- \`reflection1\` to \`reflection${String(rounds)}\` — each round's reflection, with what its data yielded.
- \`failure1\` to \`failure${String(rounds)}\` — why a round failed, where it did.

Write:
- \`headline\` — one sentence: the answer and whether the goal was met.
- \`answer\` — the direct answer to the question, with its numbers. Where the goal was not met, give the best validated answer and how far it is from the threshold.
- \`classBalance\` — positives and rows in the training and evaluation data of the round behind the answer, or that the target is not a class.
- \`report\` — Markdown: the frame, the inventory with each lane, a table of the metrics per round with its sources, class balance and validation, the approach behind the answer, the artefacts and the limits.
- \`runSummary\` — two or three sentences naming the approach and the outcome.
- \`learnings\` — one to three learnings the next run of this skill reads. At least one names a data choice and what it yielded: the source, the fields and the metric they moved. Use kind search_heuristic for a tactic that worked, constraint for one to avoid, observation for a pattern in the data and next_direction for what to try next. Use category worked, failed, discovered or hypothesis, and source agent. Base each on what the rounds showed, and invent nothing.`;
}
