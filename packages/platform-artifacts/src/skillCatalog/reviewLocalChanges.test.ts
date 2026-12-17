import { describe, it, expect } from 'vitest';
import AjvModule from 'ajv';
import {
  materializeAndValidateSkillConfig,
  runSkillTasks,
  type TaskAnswer,
} from '@aflow/cybernetic-runtime';
import {
  declareFolderPreviewCommand,
  HOST_HARNESS_CONCURRENCY_DEFAULT,
  HOST_KEEP_AWAKE_DEFAULT,
  HOST_SANDBOX_POSTURE_DEFAULT,
  HostBindingInspectInputSchema,
  HostBindingInspectOutputSchema,
  HostCommitDescribeInputSchema,
  type HostFolderUiAnswer,
  HostHarnessRunInputSchema,
  isEvalPlaneOperation,
  NEEDS_SETUP_FINDING_KIND,
  type PullRequestFinding,
  PullRequestFindingsSchema,
  pullRequestReviewRecord,
  substituteTemplateBinds,
  toJsonSchemaSync,
} from '@aflow/schemas';
import { REVIEW_TASKS } from './publishLocalChangesReview.js';
import {
  BROWSER_UNAVAILABLE_ON_HARNESS,
  RULE_PREVIEW,
  UI_NOT_SEEN_NO_GRANT,
  UI_NOT_SEEN_NO_PREVIEW,
  UI_NOT_SEEN_PREVIEW_UNAVAILABLE,
} from './localBrowserRule.js';
import {
  CHECKS_REUSED,
  CHECKS_REUSED_FAILED,
  CHECKS_RUN,
  PLAN_DOCUMENT_FORM,
  PLAN_INDEX_FORM,
  PUBLICATION_CHECK_SCHEMA,
  REUSED_FROM_PUBLICATION_CHECK,
  REVIEW_CHECKS_REUSED,
  REVIEW_CHECKS_REUSED_FAILED,
  REVIEW_CRITERIA,
  REVIEW_FINDING_SCHEMA,
  REVIEW_LOCAL_CHANGES,
  REVIEW_PREVIEW_PARAGRAPH,
  REVIEW_SEVERITIES,
  REVIEW_SUITE_CHECKS,
} from './reviewLocalChanges.js';
import { skillGuidance } from '../__tests__/skillGuidance.js';

const AjvCtor = (AjvModule as unknown as { default: typeof AjvModule }).default ?? AjvModule;

interface SchemaField {
  maxLength?: number;
  description?: string;
}

const wf = REVIEW_LOCAL_CHANGES.bundle.workflow;
const task = wf.tasks.find((t) => t.taskId === 'review');
const template = task?.inputTemplate as
  | {
      bindingId: unknown;
      task: unknown;
      inputs: Record<string, unknown>;
      outputSchema: Record<string, unknown>;
      maxTurns: unknown;
      resultRetries: number;
    }
  | undefined;

/** The brief a review is handed where the rule gives it no preview: the task prose alone. */
function reviewBrief(): string {
  return HostHarnessRunInputSchema.parse(
    substituteTemplateBinds(
      task?.inputTemplate ?? {},
      { bindingId: 'hb_repo', at: 'HEAD' },
      new Set(Object.keys(task?.inputBindings ?? {})),
    ),
  ).task;
}

describe('Review Local Changes — the first harness inside a skill', () => {
  it('has a valid contract', () => {
    const bundle = REVIEW_LOCAL_CHANGES.bundle;
    const { validity } = materializeAndValidateSkillConfig({
      tasks: wf.tasks,
      stateVariables: wf.stateVariables,
      output: wf.output,
      runInputs: wf.runInputs,
      mode: wf.mode,
      bundle: {
        uiOutput: bundle.manifest.uiOutput,
        taskCriteria: bundle.evalSuite?.taskCriteria,
        evalSuite: bundle.evalSuite,
      },
      campaign: {
        contract: bundle.manifest.campaign,
        goal: bundle.manifest.goal,
        outcomes: wf.outcomes,
        goalCriteria: bundle.evalSuite?.goalCriteria,
      },
    });
    expect(validity.diagnostics.map((d) => `${d.code}: ${d.detail}`)).toEqual([]);
    expect(validity.status).toBe('valid');
  });

  it('is a read of the folder, a decision by rule, and one read-only harness run', () => {
    expect(wf.tasks.map((t) => t.taskId)).toEqual([
      'read-ui',
      'decide-browser',
      'decide-checks',
      'review',
      'report-setup',
    ]);
    // Nothing in the skill writes: the folder is only read, and the decision is the orchestrator's.
    expect(wf.tasks.map((t) => t.operation)).toEqual([
      'host.binding.inspect',
      'workflow.run.decide',
      'workflow.run.decide',
      'host.harness.run',
      'workflow.run.decide',
    ]);
    expect(task?.type).toBe('operation');
    expect(task?.context?.capabilities?.operations).toEqual(['host.harness.run']);
    expect(task?.context?.capabilities?.integrations ?? []).toEqual([]);
    expect(template?.resultRetries).toBe(2);
    expect(reviewBrief()).toContain('Edit no file, stage nothing and commit nothing.');
  });

  it('takes the folder and the range’s two ends as run inputs, and carries them to the harness', () => {
    const required = (wf.runInputs ?? []).filter((i) => i.required).map((i) => i.id);
    expect(required).toEqual(['bindingId', 'at']);
    expect(task?.inputBindings?.['bindingId']).toMatchObject({ kind: 'run_input' });
    expect(Object.keys(template?.inputs ?? {})).toEqual([
      'range',
      'focus',
      'depth',
      'criteria',
      'priorFindings',
      'publicationCheck',
    ]);
    expect(template?.outputSchema).not.toHaveProperty('x-reviewRequest');
    expect(reviewBrief()).toContain('inputs of this task');
  });

  /** The harness call a run makes from these run inputs. */
  function harnessCall(runInputs: Record<string, unknown>) {
    return HostHarnessRunInputSchema.parse(
      substituteTemplateBinds(
        task?.inputTemplate ?? {},
        runInputs,
        new Set(Object.keys(task?.inputBindings ?? {})),
      ),
    );
  }

  // `at` once named the range's tip beside a `range` that named it again, and
  // nothing checked the two agreed: a checkout at one commit reviewing a range
  // ending at another. The range is now made from `at`, so they cannot differ.
  it('reads a range that ends at the commit its checkout stands on, whatever the caller passes', () => {
    const tip = 'c'.repeat(40);
    for (const [from, at] of [
      ['e'.repeat(40), tip],
      ['main', 'HEAD'],
      ['HEAD~3', 'HEAD'],
      ['main', 'feature'],
    ] as const) {
      const call = harnessCall({ bindingId: 'hb_repo', from, at });
      expect(call.base).toBe(at);
      expect(call.inputs).toMatchObject({ range: `${from}..${at}` });
    }
    // A single commit is `at` alone: the range is that commit.
    const single = harnessCall({ bindingId: 'hb_repo', at: tip });
    expect(single.base).toBe(tip);
    expect(single.inputs).toMatchObject({ range: tip });
  });

  it('takes no range whole, so no range can name a tip `at` does not', () => {
    expect((wf.runInputs ?? []).map((i) => i.id)).not.toContain('range');
    expect(Object.keys(task?.inputBindings ?? {})).not.toContain('range');
    // A caller still sending one is not heard: the range comes from `from` and `at`.
    const call = harnessCall({
      bindingId: 'hb_repo',
      range: 'main..elsewhere',
      from: 'main',
      at: 'HEAD',
    });
    expect(call.inputs).toMatchObject({ range: 'main..HEAD' });
    expect(call.base).toBe('HEAD');
  });

  it('checks out the commit the range ends at, and names the base only for the diff', () => {
    // A checkout at the range's base holds every changed file as it was
    // before the change, so "read every changed file whole" reads the old file
    // and a deep review's checks run on code the range did not write.
    const tip = 'c'.repeat(40);
    const parsed = harnessCall({ bindingId: 'hb_repo', from: 'e'.repeat(40), at: tip });
    expect(parsed.base).toBe(tip);
    expect(parsed.base).not.toBe('e'.repeat(40));
    expect(task?.inputBindings?.['at']).toEqual({ kind: 'run_input', path: 'at' });
    expect(task?.inputBindings?.['from']).toEqual({ kind: 'run_input', path: 'from' });
    // The skill says so, to the harness and to the Helmsman that fills `at`.
    expect(reviewBrief()).toContain('detached at the commit the range ends at');
    expect(reviewBrief()).toContain('names only where the diff starts');
    expect(skillGuidance(REVIEW_LOCAL_CHANGES)).toContain('detached at `at`');
    const at = (wf.runInputs ?? []).find((i) => i.id === 'at');
    expect(at?.description).toContain('"HEAD" for "main..HEAD"');
  });

  it('reads a range’s diff from where its two ends meet, and its commits as given', () => {
    // A branch its base moved past, read two-dot, shows every change the base
    // took since as one the branch undoes.
    expect(reviewBrief()).toContain('`git log <base>..<sha>`');
    expect(reviewBrief()).toContain('`git diff <base>...<sha>`');
    expect(reviewBrief()).not.toMatch(/git diff <base>\.\.<sha>/);
    const from = (wf.runInputs ?? []).find((i) => i.id === 'from');
    expect(from?.description).toContain('`<from>...<at>`');
    expect(skillGuidance(REVIEW_LOCAL_CHANGES)).toContain('`main...HEAD`');
  });

  it('makes brief a rung of its own, budgeted in coding-agent turns rather than asked for in prose', () => {
    const inputs = wf.runInputs ?? [];
    const depth = inputs.find((i) => i.id === 'depth')?.schema as { enum?: string[] } | undefined;
    expect(depth?.enum).toEqual(['brief', 'standard', 'deep']);
    const budget = inputs.find((i) => i.id === 'maxTurns');
    // Never required: the budget is what `brief` means, and the other two rungs
    // read the range through.
    expect(budget?.required).toBe(false);
    expect(budget?.schema).toMatchObject({ type: 'integer', maximum: 8 });
    expect(budget?.description).toContain('8');
    // It reaches the operation, rather than living in the description alone.
    expect(template?.maxTurns).toEqual({ $bind: 'maxTurns' });
    expect(task?.inputBindings?.['maxTurns']).toMatchObject({
      kind: 'run_input',
      path: 'maxTurns',
    });
    expect(reviewBrief()).toContain('At `brief`');
    // What tells the Helmsman that a request for something quick is this rung
    // and not a sentence in `focus`.
    expect(skillGuidance(REVIEW_LOCAL_CHANGES)).toContain('smoke test');
    expect(skillGuidance(REVIEW_LOCAL_CHANGES)).toContain(
      'not something to ask the coding agent for',
    );
  });

  it('promotes the verdict, the summary a person reads, and the findings a publication decides on one at a time', () => {
    expect((task?.promoteOutputs ?? []).map((p) => ('toState' in p ? p.toState : ''))).toEqual([
      'verdict',
      'reviewSummary',
      'findings',
    ]);
    const promoted = wf.tasks.flatMap((t) =>
      (t.promoteOutputs ?? []).map((p) => ('toState' in p ? p.toState : '')),
    );
    const declared = (wf.stateVariables ?? []).map((v) => v.variableId);
    expect(declared).toEqual(['verdict', 'reviewSummary', 'findings', 'uiNotSeen']);
    for (const id of promoted) expect(declared).toContain(id);
    // The summary stays the review as it is reported; the findings are for a run to act on.
    expect(wf.output?.primary).toBe('verdict');
  });

  it('makes the summary self-sufficient, in the schema and in the task prose', () => {
    const summary = (template?.outputSchema as { properties: Record<string, SchemaField> })
      .properties['summary'];
    expect(summary?.maxLength).toBe(16000);
    expect(summary?.description).toContain('file:line');
    expect(reviewBrief()).toContain('Write the summary as the deliverable');
  });

  // A review checkout holds no build output, so a type check that resolves the
  // project's packages through it can fail on files the range never touched.
  it('builds the checkout once at deep, before its type check and linter run', () => {
    const brief = reviewBrief();
    const deep = brief.split('\n').find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    expect(deep).toContain('This checkout starts with no build output.');
    expect(at("run the project's build once, before the first of those checks")).toBeGreaterThan(
      at('its type check, its linter'),
    );
    expect(deep).toContain('record it as the first check run');
    expect(deep).not.toContain('Build only what the range touches');
    expect(deep).toContain('Build the whole project otherwise.');
    // A check that could not run on a built checkout says so, rather than
    // reporting a failure the range did not cause.
    expect(deep).toContain(
      'Where the build fails, record each check that depends on it as skipped, with the build',
    );
    // The build stays inside the read-only promise.
    expect(brief).toContain('Edit no file, stage nothing and commit nothing.');
    expect(brief).toContain(
      'The build at `deep` writes build output only, and that is not an edit.',
    );
    // Only the deep rung builds.
    expect(
      brief
        .split('\n')
        .filter((line) => line.includes("project's build"))
        .every((line) => line.startsWith('- At `deep`')),
    ).toBe(true);

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    const cold = {
      verdict: 'approve',
      summary: 'The range is clean. Checks: yarn build, yarn typecheck and yarn lint passed.',
      findings: [],
      checksRun: [
        { command: 'yarn build', outcome: 'passed' },
        { command: 'yarn typecheck', outcome: 'passed' },
        { command: 'yarn lint', outcome: 'passed' },
      ],
    };
    expect(validate(cold)).toBe(true);
    const failedBuild = {
      verdict: 'comment',
      summary: 'The build failed, so the type check and the linter could not run.',
      findings: [],
      checksRun: [
        { command: 'yarn build', outcome: 'failed', detail: 'packages/authz: TS2307' },
        { command: 'yarn typecheck', outcome: 'skipped', detail: 'yarn build failed: TS2307' },
      ],
    };
    expect(validate(failedBuild)).toBe(true);
  });

  // A scoped build of the touched workspaces alone leaves an untouched
  // dependency without build output, so the touched workspace's type check
  // fails on a cold checkout exactly as an unbuilt one does.
  it('builds the dependency closure of the touched workspaces where the build is scoped', () => {
    const deep = reviewBrief()
      .split('\n')
      .find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const scoped = at(
      'Where the project defines a command that builds chosen workspaces, build each workspace the range touches and every workspace it depends on, directly or transitively.',
    );
    expect(
      at(
        "A touched workspace's type check reads the build output of its dependencies, so an untouched dependency is built too.",
      ),
    ).toBeGreaterThan(scoped);
    // The whole-project build stays the fallback where no scoped command exists.
    expect(at('Build the whole project otherwise.')).toBeGreaterThan(scoped);
    expect(at("run the project's build once, before the first of those checks")).toBeLessThan(
      scoped,
    );

    // A touched @aflow/web-product whose untouched @aflow/schemas is built
    // first is a scoped run the result schema admits.
    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'approve',
        summary:
          'The range is clean. Checks: the scoped build of @aflow/web-product and its dependencies, then yarn typecheck, passed.',
        findings: [],
        checksRun: [
          {
            command: 'yarn workspaces foreach -Rt --from @aflow/web-product run build',
            outcome: 'passed',
            detail: 'Built @aflow/schemas, @aflow/design-system and @aflow/web-product.',
          },
          { command: 'yarn typecheck', outcome: 'passed' },
        ],
      }),
    ).toBe(true);
  });

  // A range that touches only root-level files maps to no workspace, so a
  // scoped build selects nothing and the root type check stays cold.
  it('builds the whole project where the range touches root-level files or no workspace', () => {
    const deep = reviewBrief()
      .split('\n')
      .find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const scoped = at(
      'Where the project defines a command that builds chosen workspaces, build each workspace the range touches',
    );
    const rootOnly = at(
      'Where the range touches a file outside every workspace, or touches no workspace at all, build the whole project instead.',
    );
    // The root-level fallback qualifies the scoped build, so it follows it and
    // precedes the fallback for a project with no scoped command.
    expect(rootOnly).toBeGreaterThan(scoped);
    expect(rootOnly).toBeLessThan(at('Build the whole project otherwise.'));
    expect(deep).toContain(
      'A scoped build of no workspace builds nothing, and the root type check still reads the missing output.',
    );

    // A root-only range records the whole-project build, not an empty scoped one.
    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'approve',
        summary:
          'The range touches only root-level files. Checks: yarn build and yarn typecheck passed.',
        findings: [],
        checksRun: [
          {
            command: 'yarn build',
            outcome: 'passed',
            detail: 'The range touches no workspace, so the whole project was built.',
          },
          { command: 'yarn typecheck', outcome: 'passed' },
        ],
      }),
    ).toBe(true);
  });

  // A build inside the review checkout that writes over a tracked source file
  // makes the checks judge other bytes than the review reads.
  it('refuses a build that writes over a tracked source file and skips its checks', () => {
    const brief = reviewBrief();
    const deep = brief.split('\n').find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const outputOnly = at(
      "Write build output only to the locations the project's own build configuration names, such as its `dist` directories.",
    );
    expect(outputOnly).toBeGreaterThan(at('Build the whole project otherwise.'));
    expect(at('After each build, run `git status --porcelain`.')).toBeGreaterThan(outputOnly);
    const detect = at('A build that modifies or deletes a tracked file has failed');
    expect(detect).toBeGreaterThan(outputOnly);
    expect(
      at('A build that failed by this rule wrote over the source this review reads.'),
    ).toBeGreaterThan(detect);
    expect(at('Run no check on it')).toBeGreaterThan(detect);
    expect(deep).toContain(
      'read each changed file from the commit with `git show <sha>:<path>` from then on.',
    );
    // The overwrite is a build failure, so its checks take the skip rule with
    // the overwritten files as the reason.
    expect(
      at('For a build that wrote over the source, the reason names each tracked file it wrote.'),
    ).toBeGreaterThan(at('Where the build fails, record each check that depends on it as skipped'));
    expect(at('Where the build fails')).toBeGreaterThan(detect);
    expect(brief).toContain(
      'The build at `deep` writes build output only, and that is not an edit.',
    );
    expect(brief).toContain(
      'A build that modifies or deletes any other tracked file fails rather than proceeding.',
    );
    // One rule, stated once: no sentence forbids every tracked write outright.
    expect(brief).not.toContain('tracked source file');

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'comment',
        summary:
          'The build wrote over packages/lib/src/index.ts, so the type check and the linter were skipped.',
        findings: [],
        checksRun: [
          {
            command: 'yarn build',
            outcome: 'failed',
            detail: 'The build wrote over tracked source: packages/lib/src/index.ts.',
          },
          {
            command: 'yarn typecheck',
            outcome: 'skipped',
            detail: 'yarn build wrote over tracked source: packages/lib/src/index.ts.',
          },
          {
            command: 'yarn lint',
            outcome: 'skipped',
            detail: 'yarn build wrote over tracked source: packages/lib/src/index.ts.',
          },
        ],
      }),
    ).toBe(true);
  });

  // A project whose build regenerates a tracked file — a token sheet written
  // into src, a catalog hash snapshot — reports it modified after every build
  // that changes its content, and that write is the build doing its job.
  it("lets a build that regenerates a tracked generated file complete, and its checks stand where the content matches the commit's", () => {
    const brief = reviewBrief();
    const deep = brief.split('\n').find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const status = at('After each build, run `git status --porcelain`.');
    // The clobber rule and its one exception are a single sentence.
    const rule = at(
      'A build that modifies or deletes a tracked file has failed, except a generated file the build itself refreshes, which it reports as modified.',
    );
    expect(rule).toBeGreaterThan(status);
    const generated = at(
      'A file is generated where a codegen config the project declares names it as an output, or where a generate step the build runs writes it.',
    );
    expect(generated).toBeGreaterThan(rule);
    expect(
      at(
        'Find that step in the build script and each script it runs, down to the line that writes the path.',
      ),
    ).toBeGreaterThan(generated);
    const buildContent = at(
      "A refreshed generated file holds the build's content, even where the range also edits it, and the checks run on that content.",
    );
    expect(buildContent).toBeGreaterThan(generated);
    const compare = at('compare the two with `git show <sha>:<path> | cmp - <path>`.');
    expect(compare).toBeGreaterThan(buildContent);
    expect(at('Every other check keeps its own outcome.')).toBeGreaterThan(compare);
    expect(
      at(
        "The summary names each generated file the build refreshed, and each one whose content differs from the commit's.",
      ),
    ).toBeGreaterThan(compare);
    // Only a modified generated file is excepted. A deleted one is no regeneration.
    const exception = deep?.slice(deep.indexOf('except', rule), generated) ?? '';
    expect(exception).toContain('reports as modified');
    expect(exception).not.toContain('deleted');
    expect(brief).toContain(
      'The build at `deep` writes build output only, and that is not an edit. A generated file the build refreshes is build output.',
    );

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'approve',
        summary:
          "The range is clean. Checks: yarn build passed and refreshed the generated packages/design-system/src/tokens.css and packages/design-system/src/tokens.ts, whose content matches the commit's. yarn typecheck and yarn lint passed on the commit's content.",
        findings: [],
        checksRun: [
          {
            command: 'yarn build',
            outcome: 'passed',
            detail:
              "Refreshed generated files: packages/design-system/src/tokens.css, packages/design-system/src/tokens.ts (written by build:tokens). Both match the commit's content.",
          },
          { command: 'yarn typecheck', outcome: 'passed' },
          { command: 'yarn lint', outcome: 'passed' },
        ],
      }),
    ).toBe(true);
  });

  // A range can hand-edit a path its build generates. The build's write
  // stands, and the review reads the range's edit from the commit. A check
  // that passed on the build's content then says nothing about the commit's,
  // so it is recorded failed with the difference named, never passed.
  it('allows the build to rewrite a generated path the range also hand-edits, and fails each check that reads content differing from the commit', () => {
    const deep = reviewBrief()
      .split('\n')
      .find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const buildContent = at(
      "A refreshed generated file holds the build's content, even where the range also edits it, and the checks run on that content.",
    );
    expect(buildContent).toBeGreaterThan(at('except a generated file the build itself refreshes'));
    const compare = at(
      "Read the range's own change to it from the commit with `git show <sha>:<path>`, and compare the two with `git show <sha>:<path> | cmp - <path>`.",
    );
    expect(compare).toBeGreaterThan(buildContent);
    const failed = at(
      'Where they differ, record as failed, even where it passed, each check that reads a differing file, directly or through an import, or reads any build output.',
    );
    expect(failed).toBeGreaterThan(compare);
    const listed = at("List each differing path in that check's `differsFromCommit`.");
    expect(listed).toBeGreaterThan(failed);
    // The difference case grants no pass: only the checks reading no
    // differing file and no build output keep their own outcome.
    expect(at('Every other check keeps its own outcome.')).toBeGreaterThan(listed);

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'request_changes',
        summary:
          "major packages/design-system/src/tokens.css:4 holds a hand edit its build overwrites. Checks: yarn build passed and refreshed packages/design-system/src/tokens.css, whose content differs from the commit's. yarn typecheck failed, because it read the build's content of that file and not the commit's.",
        findings: [
          {
            severity: 'major',
            file: 'packages/design-system/src/tokens.css',
            line: 4,
            claim:
              'The hand edit to a generated file does not survive the build that generates it.',
            evidence:
              'git show <sha>:packages/design-system/src/tokens.css differs from the content build:tokens writes from tokens/tokens.json.',
          },
        ],
        checksRun: [
          {
            command: 'yarn build',
            outcome: 'passed',
            detail:
              "Refreshed generated file: packages/design-system/src/tokens.css. Its content differs from the commit's.",
          },
          {
            command: 'yarn typecheck',
            outcome: 'failed',
            detail:
              "It passed on the build's content, which differs from the commit's at packages/design-system/src/tokens.css.",
            differsFromCommit: ['packages/design-system/src/tokens.css'],
          },
        ],
      }),
    ).toBe(true);
  });

  // A check failed on regenerated content says nothing about the commit, so
  // the range was not judged and cannot be approved.
  it('never approves a range whose only failed check read content differing from the commit', () => {
    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    const review = {
      summary:
        "No findings. Checks: yarn build passed and refreshed packages/design-system/src/tokens.css, whose content differs from the commit's. yarn typecheck failed, because it read that file.",
      findings: [],
      checksRun: [
        {
          command: 'yarn build',
          outcome: 'passed',
          detail:
            "Refreshed generated file: packages/design-system/src/tokens.css. Its content differs from the commit's.",
        },
        {
          command: 'yarn typecheck',
          outcome: 'failed',
          detail: "It passed on the build's content, which differs from the commit's.",
          differsFromCommit: ['packages/design-system/src/tokens.css'],
        },
        { command: 'yarn lint', outcome: 'passed' },
      ],
    };
    expect(validate({ ...review, verdict: 'approve' })).toBe(false);
    expect(validate({ ...review, verdict: 'comment' })).toBe(true);

    // The marker belongs to a failed check only, so it cannot be dropped by
    // recording the check passed.
    const [build, typecheck, lint] = review.checksRun;
    expect(
      validate({
        ...review,
        verdict: 'comment',
        checksRun: [build, { ...typecheck, outcome: 'passed' }, lint],
      }),
    ).toBe(false);

    const verdict = (template?.outputSchema as { properties: Record<string, SchemaField> })
      .properties['verdict'];
    expect(verdict?.description).toContain(
      'A check failed with `differsFromCommit` never allows `approve`.',
    );
  });

  // A declaration file, a bundle or anything in dist built from a differing
  // generated file carries the build's content, not the commit's. A check over
  // it never opens the generated file and still judged other bytes.
  it('fails a check that reads a built artifact of a differing generated file, and blocks approve', () => {
    const deep = reviewBrief()
      .split('\n')
      .find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const failed = at('or reads any build output.');
    const artifact = at(
      'A check reads build output where it resolves a declaration file, a bundle or any other artifact under a build output location such as `dist`.',
    );
    expect(artifact).toBeGreaterThan(failed);
    const typeAware = at('A type check and a type-aware lint always read it.');
    expect(typeAware).toBeGreaterThan(artifact);
    expect(at('Every other check keeps its own outcome.')).toBeGreaterThan(typeAware);

    const differs = (
      template?.outputSchema as {
        properties: { checksRun: { items: { properties: Record<string, SchemaField> } } };
      }
    ).properties.checksRun.items.properties['differsFromCommit'];
    expect(differs?.description).toContain('where this check read that file or any build output');

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    const review = {
      summary:
        "No findings. Checks: yarn build passed and refreshed packages/design-system/src/tokens.ts, whose content differs from the commit's. yarn workspace @aflow/web-product typecheck failed, because it read packages/design-system/dist/tokens.d.ts, which the build wrote from that file.",
      findings: [],
      checksRun: [
        {
          command: 'yarn build',
          outcome: 'passed',
          detail:
            "Refreshed generated file: packages/design-system/src/tokens.ts. Its content differs from the commit's.",
        },
        {
          command: 'yarn workspace @aflow/web-product typecheck',
          outcome: 'failed',
          detail:
            "It passed on packages/design-system/dist/tokens.d.ts, which the build wrote from content that differs from the commit's.",
          differsFromCommit: ['packages/design-system/src/tokens.ts'],
        },
      ],
    };
    expect(validate({ ...review, verdict: 'approve' })).toBe(false);
    expect(validate({ ...review, verdict: 'comment' })).toBe(true);
    const [build, typecheck] = review.checksRun;
    expect(
      validate({
        ...review,
        verdict: 'comment',
        checksRun: [build, { ...typecheck, outcome: 'passed' }],
      }),
    ).toBe(false);
  });

  // A check that reads no differing file and no build output judged the
  // commit's own bytes, so its pass or its failure stands as run.
  it('keeps the outcome of a check that reads no differing file and no build output', () => {
    const deep = reviewBrief()
      .split('\n')
      .find((line) => line.startsWith('- At `deep`'));
    const sentence = 'Every other check keeps its own outcome.';
    expect(deep).toContain(sentence);
    expect(deep?.indexOf(sentence)).toBeGreaterThan(
      deep?.indexOf('or reads any build output.') ?? -1,
    );

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    const checksRun = (unitOutcome: 'passed' | 'failed') => [
      {
        command: 'yarn build',
        outcome: 'passed',
        detail:
          "Refreshed generated file: packages/design-system/src/tokens.ts. Its content differs from the commit's.",
      },
      {
        command: 'yarn typecheck',
        outcome: 'failed',
        detail: "It read build output, which carries the build's content of tokens.ts.",
        differsFromCommit: ['packages/design-system/src/tokens.ts'],
      },
      {
        command: 'node --test scripts/stackEnv.test.mjs',
        outcome: unitOutcome,
        ...(unitOutcome === 'failed' ? { detail: 'An assertion failed on its own input.' } : {}),
      },
    ];
    const summary =
      "No findings. Checks: yarn build passed and refreshed packages/design-system/src/tokens.ts, whose content differs from the commit's. yarn typecheck failed on that difference.";
    expect(
      validate({ verdict: 'comment', summary, findings: [], checksRun: checksRun('passed') }),
    ).toBe(true);
    expect(
      validate({ verdict: 'comment', summary, findings: [], checksRun: checksRun('failed') }),
    ).toBe(true);
  });

  // A workspace can read another workspace's build output through a path
  // import or a generated file that no dependency declaration names, so the
  // scoped closure can leave it unbuilt.
  it('retries with the whole-project build where a missing artifact is an unbuilt workspace', () => {
    const deep = reviewBrief()
      .split('\n')
      .find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const missing = at(
      'Where a scoped build passes but a check then fails on a missing build artifact, such as a module, a declaration file or a generated file, find where the missing artifact resolves before acting on it.',
    );
    expect(missing).toBeGreaterThan(
      at('Where the project defines a command that builds chosen workspaces'),
    );
    const unbuilt = at(
      "It is an unbuilt dependency only where it belongs to a workspace this project contains — its package name is that workspace's, or its path resolves inside that workspace — and that workspace's build output is absent.",
    );
    expect(unbuilt).toBeGreaterThan(missing);
    expect(
      at(
        "A path import into another workspace's build output, or a generated file, is a dependency no workspace declaration names.",
      ),
    ).toBeGreaterThan(unbuilt);
    const retry = at(
      'For an unbuilt dependency, run the whole-project build once, record it as its own check run, and run the check again on that build.',
    );
    expect(retry).toBeGreaterThan(unbuilt);
    expect(at('Record the check as failed only where it fails again.')).toBeGreaterThan(retry);
    // The retry build is a build like the first, so the overwrite rule covers it.
    expect(at('After each build, run `git status --porcelain`.')).toBeLessThan(missing);

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'approve',
        summary:
          'The scoped build left the generated schema catalog unbuilt, so the whole-project build ran and yarn typecheck passed on it.',
        findings: [],
        checksRun: [
          {
            command: 'yarn workspaces foreach -Rt --from @aflow/web-product run build',
            outcome: 'passed',
          },
          {
            command: 'yarn typecheck',
            outcome: 'failed',
            detail: "TS2307: Cannot find module '@aflow/schemas/dist/catalog.json'.",
          },
          {
            command: 'yarn build',
            outcome: 'passed',
            detail:
              'Whole-project retry: @aflow/schemas is a workspace of this project, and its dist was absent.',
          },
          {
            command: 'yarn typecheck',
            outcome: 'passed',
            detail: 'Run again on the whole-project build.',
          },
        ],
      }),
    ).toBe(true);
  });

  // A missing module the project does not contain anywhere is an import the
  // range broke, so a retry build would report it as environmental.
  it('records a check failing on a module that exists nowhere in the project as failed, with no retry', () => {
    const deep = reviewBrief()
      .split('\n')
      .find((line) => line.startsWith('- At `deep`'));
    expect(deep).toBeDefined();
    const at = (phrase: string) => {
      const index = deep?.indexOf(phrase) ?? -1;
      expect(index, phrase).toBeGreaterThan(-1);
      return index;
    };
    const retry = at('For an unbuilt dependency, run the whole-project build once');
    expect(retry).toBeGreaterThan(at('It is an unbuilt dependency only where'));
    const nowhere = at(
      "A missing artifact that resolves to no workspace and no path in this project is the range's own error, such as an import of a module that does not exist.",
    );
    expect(nowhere).toBeGreaterThan(retry);
    expect(at('Record that check as failed, with no retry build.')).toBeGreaterThan(nowhere);
    // No sentence sends every missing artifact to the retry unconditionally.
    expect(deep).not.toContain('the scoped build has left a dependency unbuilt');
    expect(deep).not.toContain('So run the whole-project build once');

    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'request_changes',
        summary:
          "major packages/web-product/src/ui/page.tsx:3 imports '@aflow/not-a-package', which no workspace provides. Checks: the scoped build passed, yarn typecheck failed.",
        findings: [
          {
            severity: 'major',
            file: 'packages/web-product/src/ui/page.tsx',
            line: 3,
            claim:
              "The import of '@aflow/not-a-package' names a module this project does not hold.",
            evidence: 'No workspace has that package name, and no path in the checkout matches it.',
          },
        ],
        checksRun: [
          {
            command: 'yarn workspaces foreach -Rt --from @aflow/web-product run build',
            outcome: 'passed',
          },
          {
            command: 'yarn typecheck',
            outcome: 'failed',
            detail:
              "TS2307: Cannot find module '@aflow/not-a-package'. It resolves to no workspace, so no retry build ran.",
          },
        ],
      }),
    ).toBe(true);
  });

  it('declares a result schema that admits a review and refuses one with no verdict', () => {
    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    const review = {
      verdict: 'request_changes',
      summary: 'The range adds a cache with no invalidation on write.',
      findings: [
        {
          severity: 'blocker',
          file: 'src/cache.ts',
          line: 42,
          claim: 'A write leaves the cached row stale.',
          evidence: 'set() writes the row and never calls invalidate(); readers hit the old value.',
          suggestion: 'Invalidate the key inside set().',
        },
      ],
      checksRun: [
        { command: 'yarn test:file src/cache.test.ts', outcome: 'failed', detail: '1 failing' },
      ],
    };
    expect(validate(review)).toBe(true);

    const { verdict: _verdict, ...noVerdict } = review;
    expect(validate(noVerdict)).toBe(false);

    // Only the rule writes a `needs_setup` finding: the reviewer's result has no kind.
    expect(
      validate({ ...review, findings: [{ ...review.findings[0], kind: 'needs_setup' }] }),
    ).toBe(false);
  });

  it('refuses an approval that contradicts its own findings, and admits one that does not', () => {
    // The executor compiles this schema with exactly these Ajv options
    // (`compileResultValidator`), so a conditional keyword either holds there
    // too or holds nowhere.
    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    const base = {
      summary: 'The range renames a field and updates its two callers.',
      findings: [
        {
          severity: 'major',
          file: 'src/user.ts',
          line: 7,
          claim: 'The third caller still reads the old field name.',
          evidence: 'src/report.ts:19 reads `user.name`, which this range removed.',
        },
      ],
    };
    expect(validate({ ...base, verdict: 'approve' })).toBe(false);
    expect(validate({ ...base, verdict: 'comment' })).toBe(false);
    expect(validate({ ...base, verdict: 'request_changes' })).toBe(true);

    const nitsOnly = {
      verdict: 'approve',
      summary: 'The range is correct; one name reads oddly.',
      findings: [
        {
          severity: 'nit',
          file: 'src/user.ts',
          line: 7,
          claim: '`u` would read better as `user`.',
          evidence: 'src/user.ts:7 binds the row to `u`.',
        },
      ],
    };
    expect(validate(nitsOnly)).toBe(true);
    expect(validate({ verdict: 'approve', summary: 'Nothing found.', findings: [] })).toBe(true);
  });

  it('carries in the schema that minors are approved and `comment` is a range it could not judge', () => {
    const verdict = (template?.outputSchema as { properties: Record<string, SchemaField> })
      .properties['verdict'];
    expect(verdict?.description).toContain('a range with only minors and nits is approved');
    expect(verdict?.description).toContain(
      '`comment` only when the review could not judge the range',
    );
    expect(verdict?.description).toContain('never as a way to attach remarks');
    expect(verdict?.description).toContain('`comment` makes it ask the operator');
  });

  it('runs beside any number of other reviews, so a waiting publication is never queued', () => {
    expect(REVIEW_LOCAL_CHANGES.bundle.manifest.concurrency?.maxConcurrentRuns).toBe('unlimited');
  });

  it('references no eval-plane operation', () => {
    const operations = wf.tasks.flatMap((t) => [
      ...(t.operation ? [t.operation] : []),
      ...(t.context?.capabilities?.operations ?? []),
    ]);
    expect(operations.filter((op) => isEvalPlaneOperation(op))).toEqual([]);
  });
});

// --- Plan 320 D20: the browser and the preview, by rule over the range -------

const RANGE = { bindingId: 'hb_app', from: 'main', at: 'feature' };

/** The folder's answer about the range, as the machine holding it returns it. */
function folderAnswer(ui: Partial<HostFolderUiAnswer> & Pick<HostFolderUiAnswer, 'preview'>) {
  return HostBindingInspectOutputSchema.parse({
    id: 'hb_app',
    sandbox: HOST_SANDBOX_POSTURE_DEFAULT,
    maxConcurrentHarnessRuns: HOST_HARNESS_CONCURRENCY_DEFAULT,
    keepAwake: HOST_KEEP_AWAKE_DEFAULT,
    ui: {
      uiPaths: ['src/web/**'],
      files: [],
      touched: false,
      browser: { harness: 'claude' },
      ...ui,
    },
  });
}

const TOUCHED = { files: ['src/web/Checkout.vue'], touched: true };

const VERDICT = { result: { verdict: 'approve', summary: 'Nothing found.', findings: [] } };

/** A review run over `runInputs`, the folder answering `read` and the harness approving. */
function review(
  read: TaskAnswer,
  runInputs: Record<string, unknown> = RANGE,
  verdict: TaskAnswer = VERDICT,
) {
  return runSkillTasks(
    wf.tasks,
    runInputs,
    (taskId) => (taskId === 'read-ui' ? read : verdict),
    wf.stateVariables,
  );
}

describe('Review Local Changes — the browser and the preview by rule (Plan 320 D20)', () => {
  it('asks the folder about the range as the review reads it, and the harness it would get', () => {
    const run = review(folderAnswer({ preview: 'declared' }), { ...RANGE, harness: 'codex' });
    expect(HostBindingInspectInputSchema.parse(run.inputs.get('read-ui'))).toEqual({
      bindingId: 'hb_app',
      ui: { from: 'main', at: 'feature', harness: 'codex' },
    });
    // A single commit is `at` alone.
    const single = review(folderAnswer({ preview: 'declared' }), {
      bindingId: 'hb_app',
      at: 'abc1234',
    });
    expect(single.inputs.get('read-ui')).toEqual({ bindingId: 'hb_app', ui: { at: 'abc1234' } });
  });

  it('takes the browser and the preview where the range touches uiPaths and the folder declares a preview', () => {
    const run = review(folderAnswer({ preview: 'declared', ...TOUCHED }));
    const call = HostHarnessRunInputSchema.parse(run.inputs.get('review'));
    expect(call.browser).toEqual({ profile: 'ephemeral' });
    expect(call.preview).toBe(RULE_PREVIEW);
    expect(call.task.endsWith(REVIEW_PREVIEW_PARAGRAPH)).toBe(true);
    // The review's depth is the caller's: the same checkout, range and budget as without it.
    const without = HostHarnessRunInputSchema.parse(
      review(folderAnswer({ preview: 'declared' })).inputs.get('review'),
    );
    expect(call.base).toBe(without.base);
    expect(call.inputs).toEqual(without.inputs);
    expect(call.maxTurns).toBe(without.maxTurns);
    expect(call.timeoutMs).toBe(without.timeoutMs);
    expect(run.state).toMatchObject({ verdict: 'approve' });
    expect(run.state).not.toHaveProperty('uiNotSeen');
  });

  it('asks the reviewer to open the pages the range changes, exercise what changed and report what it saw', () => {
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain('`previewUrl`');
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain('Open there the pages the range changes');
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain('exercise what changed');
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain('Report what you saw in the summary');
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain('What you saw is part of the verdict');
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain("keeps each one in the run's browser log");
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain('say in it what each screenshot showed');
    // The pull request's body links the browser log only once P6(d) builds it.
    expect(REVIEW_PREVIEW_PARAGRAPH).not.toContain('pull request');
    expect(REVIEW_PREVIEW_PARAGRAPH).toContain('the range as it will be pushed');
    // Only the run with the browser is told so.
    expect(reviewBrief()).not.toContain('previewUrl');
  });

  it('reviews as a diff where the range touches no UI file', () => {
    const run = review(folderAnswer({ preview: 'declared' }));
    expect(run.ran).toContain('review');
    expect(run.inputs.get('review')).not.toHaveProperty('browser');
    expect(run.inputs.get('review')).not.toHaveProperty('preview');
    expect(run.state).not.toHaveProperty('uiNotSeen');
  });

  it('never takes the browser for the focus, the depth or anything a caller passes', () => {
    const asking = {
      ...RANGE,
      focus: 'open the checkout page in a browser and click through it',
      depth: 'deep',
      browser: { profile: 'ephemeral' },
      preview: true,
    };
    const run = review(folderAnswer({ preview: 'declared' }), asking);
    const call = HostHarnessRunInputSchema.parse(run.inputs.get('review'));
    expect(call.browser).toBeUndefined();
    expect(call.preview).toBeUndefined();
    // No run input names a browser, and the rule reads neither the focus nor the depth.
    const ids = (wf.runInputs ?? []).map((i) => i.id);
    expect(ids).not.toContain('browser');
    expect(ids).not.toContain('preview');
    for (const id of ['read-ui', 'decide-browser']) {
      const bindings = Object.keys(wf.tasks.find((t) => t.taskId === id)?.inputBindings ?? {});
      expect(bindings).not.toContain('focus');
      expect(bindings).not.toContain('depth');
    }
  });

  it('says the folder declares no preview, with the command that declares one, and reviews on', () => {
    const run = review(folderAnswer({ preview: 'not_declared', ...TOUCHED }));
    expect(run.ran).toContain('review');
    expect(run.inputs.get('review')).not.toHaveProperty('browser');
    expect(run.state['uiNotSeen']).toContain(UI_NOT_SEEN_NO_PREVIEW);
    expect(run.state['uiNotSeen']).toContain('`aflow folder hb_app preview --command');
    expect(run.state).toMatchObject({ verdict: 'approve' });
  });

  it('degrades to the needs_setup line where the grant lacks the browser, never failing the review', () => {
    const run = review(
      folderAnswer({
        preview: 'declared',
        ...TOUCHED,
        browser: { harness: 'claude', unavailable: 'grant' },
      }),
    );
    expect(run.ran).toContain('review');
    expect(run.statuses.get('review')).toBe('succeeded');
    expect(run.inputs.get('decide-browser')).toBeDefined();
    expect(run.state['uiNotSeen']).toBe(UI_NOT_SEEN_NO_GRANT);
    expect(run.state).toMatchObject({ verdict: 'approve' });
  });

  it('says which harness cannot take a browser', () => {
    const run = review(
      folderAnswer({
        preview: 'declared',
        ...TOUCHED,
        browser: { harness: 'codex', unavailable: 'harness' },
      }),
    );
    expect(run.ran).toContain('review');
    expect(run.state['uiNotSeen']).toContain(`${BROWSER_UNAVAILABLE_ON_HARNESS} codex`);
  });

  it.each([
    ['its fixed port is in use', 'preview port 41802 is in use.'],
    [
      'it never answers',
      'The preview `yarn dev` did not answer at http://127.0.0.1:47101/ within 120 s. What it printed is in `previewLog`.',
    ],
  ])(
    'reviews on and says so where the preview the rule gave it cannot be had: %s (D21)',
    (_case, happened) => {
      // The executor reviewed without the preview and its browser and said
      // what happened to the preview, rather than failing the review.
      const run = review(folderAnswer({ preview: 'declared', ...TOUCHED }), RANGE, {
        ...VERDICT,
        previewUnavailable: happened,
      });
      expect(HostHarnessRunInputSchema.parse(run.inputs.get('review')).preview).toBe(RULE_PREVIEW);
      expect(run.statuses.get('review')).toBe('succeeded');
      expect(run.state['uiNotSeen']).toBe(`${UI_NOT_SEEN_PREVIEW_UNAVAILABLE}: ${happened}`);
      expect(run.state).toMatchObject({ verdict: 'approve' });
    },
  );

  it('says nothing after a review that had its preview', () => {
    const run = review(folderAnswer({ preview: 'declared', ...TOUCHED }), RANGE, {
      ...VERDICT,
      previewUrl: 'http://127.0.0.1:47101/',
    });
    expect(run.statuses.get('report-setup')).toBe('skipped');
    expect(run.state).not.toHaveProperty('uiNotSeen');
  });

  it('reviews without a browser where the folder cannot be read', () => {
    const run = review('fail');
    expect(run.ran).toContain('review');
    expect(run.inputs.get('review')).not.toHaveProperty('browser');
    expect(run.state).toMatchObject({ verdict: 'approve' });
  });

  it('says so to the Helmsman, which never asks for the browser', () => {
    expect(skillGuidance(REVIEW_LOCAL_CHANGES)).toContain('The browser is never asked for');
    expect(skillGuidance(REVIEW_LOCAL_CHANGES)).toContain('`uiNotSeen` says why');
  });
});

// --- Plan 320 D21: the needs_setup finding, of the review's own kind --------

const NIT = {
  severity: 'nit',
  file: 'src/web/Checkout.vue',
  line: 4,
  claim: 'The class name repeats the component name.',
  evidence: 'class="checkout-checkout".',
};
const WITH_NIT = { result: { verdict: 'approve', summary: 'One nit.', findings: [NIT] } };

const validFinding = new AjvCtor({ allErrors: true, strict: false }).compile(REVIEW_FINDING_SCHEMA);

/** The review's findings, its own first, and the one its rule added last. */
function setupFinding(run: ReturnType<typeof review>): Record<string, unknown> {
  const findings = run.state['findings'] as Array<Record<string, unknown>>;
  expect(findings.slice(0, -1)).toEqual([NIT]);
  const added = findings.at(-1) ?? {};
  expect(validFinding(added)).toBe(true);
  expect(added).toMatchObject({
    kind: NEEDS_SETUP_FINDING_KIND,
    severity: 'minor',
    file: 'src/web/Checkout.vue',
  });
  expect(added['evidence']).toContain('`src/web/Checkout.vue`');
  return added;
}

describe('Review Local Changes — needs_setup where the review had no browser (Plan 320 D21)', () => {
  it('reports a folder with no preview as a minor finding of its own kind, with the command that declares one', () => {
    const run = review(folderAnswer({ preview: 'not_declared', ...TOUCHED }), RANGE, WITH_NIT);
    const added = setupFinding(run);
    expect(added['claim']).toBe('UI change not seen in a browser: the folder declares no preview');
    expect(added['suggestion']).toContain(`\`${declareFolderPreviewCommand('hb_app')}\``);
    expect(added['suggestion']).toContain('aflow folder hb_app preview --command');
    // The verdict is the reviewer's, and the line beside it stands.
    expect(run.state).toMatchObject({ verdict: 'approve' });
    expect(run.state['uiNotSeen']).toContain(UI_NOT_SEEN_NO_PREVIEW);
  });

  it('reports a harness without browser arguments the same way, naming the harness', () => {
    const run = review(
      folderAnswer({
        preview: 'declared',
        ...TOUCHED,
        browser: { harness: 'codex', unavailable: 'harness' },
      }),
      RANGE,
      WITH_NIT,
    );
    const added = setupFinding(run);
    expect(added['claim']).toContain(`${BROWSER_UNAVAILABLE_ON_HARNESS} codex`);
    expect(added['claim']).toContain('`aflow harness browser codex`');
  });

  it('reports a grant without browser.page:write as needs_setup, never a permission failure', () => {
    const run = review(
      folderAnswer({
        preview: 'declared',
        ...TOUCHED,
        browser: { harness: 'claude', unavailable: 'grant' },
      }),
      RANGE,
      WITH_NIT,
    );
    expect([...run.statuses.values()]).not.toContain('failed');
    expect(setupFinding(run)['claim']).toBe(UI_NOT_SEEN_NO_GRANT);
  });

  it('reports a preview the rule gave the review and it could not have, saying what happened', () => {
    const happened = 'preview port 41802 is in use.';
    const run = review(folderAnswer({ preview: 'declared', ...TOUCHED }), RANGE, {
      ...WITH_NIT,
      previewUnavailable: happened,
    });
    expect(setupFinding(run)['claim']).toBe(`${UI_NOT_SEEN_PREVIEW_UNAVAILABLE}: ${happened}`);
  });

  it('adds nothing where the review had its preview, or its range touched no UI', () => {
    for (const [label, read, verdict] of [
      [
        'preview open',
        folderAnswer({ preview: 'declared', ...TOUCHED }),
        { ...WITH_NIT, previewUrl: 'http://127.0.0.1:47101/' },
      ],
      ['no UI file', folderAnswer({ preview: 'not_declared' }), WITH_NIT],
    ] as const) {
      const run = review(read, RANGE, verdict);
      expect(run.state['findings'], label).toEqual([NIT]);
    }
  });

  it('adds nothing to a review that did not finish, so a publication still reads it as unfinished', () => {
    const run = review(folderAnswer({ preview: 'not_declared', ...TOUCHED }), RANGE, 'fail');
    expect(run.statuses.get('review')).toBe('failed');
    expect(run.state).not.toHaveProperty('findings');
  });

  it('names the kind in the brief, so the reviewer writes no finding of a missing browser itself', () => {
    expect(reviewBrief()).toContain('`needs_setup`');
    expect(reviewBrief()).toContain('Write no finding about a missing browser or preview');
    const findings = (wf.stateVariables ?? []).find((v) => v.variableId === 'findings');
    expect(findings?.writers).toBe('append');
    expect(findings?.description).toContain('`needs_setup`');
  });
});

describe("Review Local Changes — a publication's check of the same commit, reused", () => {
  const TIP = 'c'.repeat(40);
  const PASSED = {
    sha: TIP,
    passed: true,
    checks: ['node', 'scripts/verify-commit.mjs'],
    summary: '`node scripts/verify-commit.mjs` passed on ccccccc in 664 s.',
    tail: 'ok   tests (20 files, 4 workers) (210.0 s)\nok   eslint (6 files, errors only) (9.1 s)\n',
    durationMs: 664_000,
    skippedListenerTests: 0,
    failingGuard: null,
    skipped: null,
  };
  const FAILED = {
    ...PASSED,
    passed: false,
    summary: '`node scripts/verify-commit.mjs` exited 1 on ccccccc after 41 s: the check failed.',
    tail: 'ok   large-files guard (2.0 s)\nFAIL tsc packages/schemas/tsconfig.json (41.3 s)\n',
    failingGuard: 'tsc packages/schemas/tsconfig.json',
  };
  const PUBLICATION = { bindingId: 'hb_app', from: 'e'.repeat(40), at: TIP, depth: 'deep' };

  /** A review the folder answers without UI, started with `runInputs`. */
  function checked(runInputs: Record<string, unknown>) {
    const run = review(folderAnswer({ preview: 'declared' }), runInputs);
    const call = HostHarnessRunInputSchema.parse(run.inputs.get('review'));
    return { run, call, decision: run.outputs.get('decide-checks')?.['decision'] };
  }

  it('takes the check as an optional run input, held to the shape a publication hands', () => {
    const input = (wf.runInputs ?? []).find((i) => i.id === 'publicationCheck');
    expect(input?.required).toBe(false);
    expect(input?.schema).toEqual(PUBLICATION_CHECK_SCHEMA);
    const validate = new AjvCtor({ strict: false }).compile(PUBLICATION_CHECK_SCHEMA);
    expect(validate(PASSED)).toBe(true);
    expect(validate(FAILED)).toBe(true);
    // A short sha cannot name the tree it ran on.
    expect(validate({ ...PASSED, sha: 'ccccccc' })).toBe(false);
  });

  // (a) The same commit: the check arrives as data, and the brief asks for no suite.
  it('hands the check of the same commit to the review as data, with no suite-rerun instruction', () => {
    const { call, decision } = checked({ ...PUBLICATION, publicationCheck: PASSED });
    expect(decision).toBe(CHECKS_REUSED);
    expect(call.inputs).toMatchObject({ publicationCheck: PASSED });
    expect(call.task).toContain(REVIEW_CHECKS_REUSED);
    expect(call.task).not.toContain(REVIEW_SUITE_CHECKS);
    expect(call.task).not.toContain('also run the checks this project defines');
    expect(call.task).toContain("Do not run the project's checks over the touched files again");
    // The verdict still names what ran, marked as the publication's.
    expect(REVIEW_CHECKS_REUSED).toContain(`\`reused\` \`${REUSED_FROM_PUBLICATION_CHECK}\``);
    expect(REVIEW_CHECKS_REUSED).toContain("reused from the publication's check");
    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      template?.outputSchema ?? {},
    );
    expect(
      validate({
        verdict: 'approve',
        summary: "Clean. Checks reused from the publication's check: verify-commit passed.",
        findings: [],
        checksRun: [
          {
            command: 'node scripts/verify-commit.mjs',
            outcome: 'passed',
            reused: REUSED_FROM_PUBLICATION_CHECK,
            detail: PASSED.tail,
          },
        ],
      }),
    ).toBe(true);
    expect(
      validate({
        verdict: 'approve',
        summary: 'Clean.',
        findings: [],
        checksRun: [{ command: 'yarn test', outcome: 'passed', reused: 'somewhere' }],
      }),
    ).toBe(false);
  });

  // (b) Another commit, or no check at all: the suite runs as it does today.
  it('runs the suite as before where the check ran on another commit, or none was handed', () => {
    const today = checked(PUBLICATION);
    expect(today.decision).toBe(CHECKS_RUN);
    expect(today.call.task).toContain(REVIEW_SUITE_CHECKS);
    expect(today.call.inputs).not.toHaveProperty('publicationCheck');

    for (const publicationCheck of [
      { ...PASSED, sha: 'd'.repeat(40) },
      { ...PASSED, skipped: true },
    ]) {
      const other = checked({ ...PUBLICATION, publicationCheck });
      expect(other.decision).toBe(CHECKS_RUN);
      expect(other.call.task).toContain(REVIEW_SUITE_CHECKS);
      expect(other.call.task).not.toContain(REVIEW_CHECKS_REUSED);
      expect(other.call.inputs).not.toHaveProperty('publicationCheck');
      // The brief is the one a review started without a check gets.
      expect(other.call.task).toBe(today.call.task);
    }
    // `at` compared as written: a ref never stands for the sha the check names.
    expect(checked({ ...PUBLICATION, at: 'HEAD', publicationCheck: PASSED }).decision).toBe(
      CHECKS_RUN,
    );
  });

  // (c) Reuse drops the blanket rerun, not the review's own judgement.
  it('still lets the review run a narrower check of its own choosing', () => {
    for (const publicationCheck of [PASSED, FAILED]) {
      const { call } = checked({ ...PUBLICATION, publicationCheck });
      expect(call.task).toContain('Your own judgement of what to run still stands.');
      expect(call.task).toContain('such as one test file the finding touches, run it');
      expect(call.task).toContain('record it in `checksRun` as run, without `reused`');
    }
  });

  // (d) A failed check stays failed.
  it('hands a failed check over as failed, never as a pass', () => {
    const { call, decision } = checked({ ...PUBLICATION, publicationCheck: FAILED });
    expect(decision).toBe(CHECKS_REUSED_FAILED);
    expect(call.inputs).toMatchObject({ publicationCheck: { passed: false } });
    expect(call.task).toContain(REVIEW_CHECKS_REUSED_FAILED);
    expect(call.task).not.toContain(REVIEW_CHECKS_REUSED);
    expect(call.task).not.toContain(REVIEW_SUITE_CHECKS);
    expect(REVIEW_CHECKS_REUSED_FAILED).toContain('and they failed');
    expect(REVIEW_CHECKS_REUSED_FAILED).toContain('`outcome` `failed`');
    expect(REVIEW_CHECKS_REUSED_FAILED).toContain('Never record it as passed.');
    expect(REVIEW_CHECKS_REUSED_FAILED).not.toContain('`outcome` `passed`');
    // Only a check that says it passed is reused as one.
    const unsaid = checked({ ...PUBLICATION, publicationCheck: { ...PASSED, passed: 'yes' } });
    expect(unsaid.decision).toBe(CHECKS_REUSED_FAILED);
  });
});

describe('Review Local Changes — the plan form, as data the review reads', () => {
  const call = HostHarnessRunInputSchema.parse(
    substituteTemplateBinds(
      task?.inputTemplate ?? {},
      { bindingId: 'hb_repo', from: 'main', at: 'HEAD' },
      new Set(Object.keys(task?.inputBindings ?? {})),
    ),
  );
  const severityOf = (fragment: string) =>
    PLAN_DOCUMENT_FORM.requires.find((c) => c.requires.includes(fragment))?.severityWhenUnmet;

  it('hands the harness the plan form beside the range, scoped to plan documents by path', () => {
    expect(call.inputs?.['criteria']).toEqual(REVIEW_CRITERIA);
    expect(REVIEW_CRITERIA).toEqual([
      expect.objectContaining({
        appliesTo: expect.stringContaining('Each changed plan document'),
        form: PLAN_DOCUMENT_FORM.form,
      }),
      expect.objectContaining({
        appliesTo: expect.stringContaining('The plan document form does not apply to it.'),
        form: PLAN_INDEX_FORM.form,
      }),
    ]);
    expect(REVIEW_CRITERIA[0]?.requires).toEqual(PLAN_DOCUMENT_FORM.requires);
    expect(REVIEW_CRITERIA[1]?.requires).toEqual(PLAN_INDEX_FORM.requires);
  });

  // Nothing in the platform runs these patterns: the coding agent reads them as
  // text, beside the brief's sentence saying how to apply them. So the text the
  // harness is handed is what is pinned.
  it('hands the harness each pathPattern as this exact text, the index excluded from the plan form', () => {
    const delivered = call.inputs?.['criteria'] as Array<Record<string, unknown>>;
    expect(
      delivered.map((criterion) => [criterion['pathPattern'], criterion['appliesTo']]),
    ).toEqual([
      [
        '^docs/plans/(?:[^/]+/)*(?!00-)\\d+-[^/]*\\.md$',
        'Each changed plan document: a Markdown file under docs/plans/ whose name starts with its plan number, by its path alone. An index numbered 00 is not one.',
      ],
      [
        '^docs/plans/(?:[^/]+/)*(?:README|00-[^/]*)\\.md$',
        'Each changed index, README or guide under docs/plans/: a README.md, or a Markdown file numbered 00, by its path alone. The plan document form does not apply to it.',
      ],
    ]);
  });

  it('holds an index, a README and the guide to the truth of what they say', () => {
    const severity = (fragment: string) =>
      PLAN_INDEX_FORM.requires.find((c) => c.requires.includes(fragment))?.severityWhenUnmet;
    expect(severity('link resolves')).toBe('minor');
    expect(severity('status it states is true')).toBe('major');
    expect(severity('no log output')).toBe('minor');
    expect(severity('no secret')).toBe('blocker');
    expect(JSON.stringify(PLAN_INDEX_FORM)).not.toMatch(
      /problem section|alternative|exit|proof section|open question|leaves alone/i,
    );
  });

  it('grades each part of the form at the severity the plan form sets', () => {
    expect(severityOf('problem section')).toBe('major');
    expect(severityOf('alternative it rejected')).toBe('major');
    expect(severityOf('exit a reader can check')).toBe('major');
    expect(severityOf('proof section')).toBe('major');
    expect(severityOf('recommendation')).toBe('minor');
    expect(severityOf('leaves alone')).toBe('minor');
    expect(severityOf('status line')).toBe('major');
    for (const criterion of PLAN_DOCUMENT_FORM.requires) {
      expect(Object.keys(REVIEW_SEVERITIES)).toContain(criterion.severityWhenUnmet);
    }
  });

  it('says what a plan holds whatever its domain, naming no code, repository or test', () => {
    expect(JSON.stringify(PLAN_DOCUMENT_FORM)).not.toMatch(/code|repositor|test|docs\/|file/i);
  });

  it('names the criteria input in the brief once: a pathPattern is a regular expression over the whole root-relative path, graded at severityWhenUnmet', () => {
    const sentence =
      'Apply each form in `criteria` only to the changed files whose path, relative to the repository root, its `pathPattern` regular expression matches in full, and grade each unmet form point at its `severityWhenUnmet`.';
    expect(call.task.split(sentence)).toHaveLength(2);
    expect(call.task.replace(` ${sentence}`, '')).not.toMatch(
      /docs\/plans|plan document|criteria/i,
    );
  });
});

describe('Review Local Changes — the closed findings of earlier rounds', () => {
  /** One branch's first round: two findings a commit fixed, and one the operator ruled out of scope. */
  const FIXED_MAJOR = {
    severity: 'major',
    file: 'scripts/checkout.mjs',
    line: 58,
    claim: 'A linked dependency lets a checkout write into the source tree.',
    state: 'closed',
    closure: 'fixed',
    reason: 'Fixed by "Copy installed dependencies into checkouts".',
  } as const satisfies PullRequestFinding;
  const FIXED_MINOR = {
    severity: 'minor',
    file: 'scripts/checkout.mjs',
    line: 262,
    claim: 'The copy step logs nothing when it skips a package.',
    state: 'closed',
    closure: 'fixed',
    reason: 'Fixed by "Log each skipped package".',
  } as const satisfies PullRequestFinding;
  const RULING = {
    severity: 'major',
    file: 'docs/plans/320-agents-use-a-browser.md',
    line: 58,
    claim: 'The plan names no exit a reader can check for P2.',
    state: 'closed',
    closure: 'out_of_scope',
    reason: "The operator's word: this branch changes the checkout copy, not plan 320.",
  } as const satisfies PullRequestFinding;
  const CLOSED: PullRequestFinding[] = [FIXED_MAJOR, FIXED_MINOR, RULING];

  function reviewCall(runInputs: Record<string, unknown>) {
    return HostHarnessRunInputSchema.parse(
      substituteTemplateBinds(
        task?.inputTemplate ?? {},
        runInputs,
        new Set(Object.keys(task?.inputBindings ?? {})),
      ),
    );
  }

  /** The inputs a publication starts its review with, from its own run inputs. */
  function publicationReviewInputs(reviewTask: (typeof REVIEW_TASKS)[number], findings: unknown) {
    const started = substituteTemplateBinds(
      reviewTask.inputTemplate,
      { bindingId: 'hb_repo', from: 'a'.repeat(40), at: 'c'.repeat(40), findings },
      new Set(Object.keys(reviewTask.inputBindings)),
    ) as { inputs: Record<string, unknown> };
    return started.inputs;
  }

  it("takes the earlier rounds' findings as an optional run input, in the form a publication hands on", () => {
    const input = (wf.runInputs ?? []).find((i) => i.id === 'priorFindings');
    expect(input?.required).toBe(false);
    expect(input?.schema).toEqual({ ...toJsonSchemaSync(PullRequestFindingsSchema) });
    expect(task?.inputBindings?.['priorFindings']).toEqual({
      kind: 'run_input',
      path: 'priorFindings',
    });
    const validate = new AjvCtor({ strict: false }).compile(input?.schema ?? {});
    expect(validate(CLOSED)).toBe(true);
    expect(validate([{ ...CLOSED[0], closedBy: 'someone' }])).toBe(false);
  });

  it('hands each closed finding to the reviewer whole: finding, file, line and close reason', () => {
    const call = reviewCall({
      bindingId: 'hb_repo',
      from: 'main',
      at: 'HEAD',
      priorFindings: CLOSED,
    });
    expect(call.inputs?.['priorFindings']).toEqual(CLOSED);
    // A first review has no earlier rounds, and its inputs carry no key for them.
    const first = reviewCall({ bindingId: 'hb_repo', from: 'main', at: 'HEAD' });
    expect(first.inputs ?? {}).not.toHaveProperty('priorFindings');
  });

  it('tells the reviewer the two closures are read differently', () => {
    const brief = reviewBrief();
    expect(brief).toContain(
      'One marked `closed` carries a `closure` and a `reason`, and the two closures are read differently.',
    );
    expect(brief).toContain('An `open` one may be raised again where the range still leaves it.');
    expect(skillGuidance(REVIEW_LOCAL_CHANGES)).toContain('`priorFindings`');
  });

  it('re-checks a fixed closure against the range and raises it again, at its original severity, where its defect remains', () => {
    const brief = reviewBrief();
    expect(brief).toContain(
      "A `fixed` closure says a commit fixed the defect. Its reason records that round's judgment, and it never outweighs the code in front of you.",
    );
    expect(brief).toContain(
      'Re-check the finding against the range, wherever its line now falls. Where its defect is gone, do not raise it again.',
    );
    expect(brief).toContain(
      'Where the range still holds its defect, raise it again at its original severity, whatever its reason says.',
    );
    expect(brief).toContain(
      "Copy the closed finding's `file` and `claim` into the new finding's `reraises`.",
    );
    const input = (wf.runInputs ?? []).find((i) => i.id === 'priorFindings');
    expect(input?.description).toContain(
      'The review re-checks each `fixed` closure against the range and raises it again, at its original severity, where the range still holds its defect.',
    );
  });

  it('holds an out-of-scope ruling across rounds and never raises it again, while the pull request lists it', () => {
    const brief = reviewBrief();
    expect(brief).toContain(
      "An `out_of_scope` closure records a ruling that the defect lies outside this branch: the operator's word, or a round's recorded decision. The ruling holds across rounds. Do not raise its defect again, even where the range still holds it.",
    );
    expect(brief).toContain(
      'The pull request lists every such ruling under its own heading each round, so the ruling stays in view.',
    );
    const input = (wf.runInputs ?? []).find((i) => i.id === 'priorFindings');
    expect(input?.description).toContain(
      'An `out_of_scope` closure is a ruling, and the review does not raise it again.',
    );
    // A fixed closure's reason never quiets a defect the range still holds.
    expect(brief).not.toMatch(/Raise no finding again that a closed one/);
  });

  it('lets the reviewer name the fixed closure a finding raises again, by its file and claim', () => {
    const reraises = (REVIEW_FINDING_SCHEMA.properties as Record<string, { required?: string[] }>)[
      'reraises'
    ];
    expect(reraises?.required).toEqual(['file', 'claim']);
    const finding = {
      severity: 'major',
      file: 'scripts/checkout.mjs',
      line: 61,
      claim: 'A checkout still writes into the source tree.',
      evidence: 'The link is still made for workspace packages.',
      reraises: { file: FIXED_MAJOR.file, claim: FIXED_MAJOR.claim },
    };
    expect(validFinding(finding)).toBe(true);
    expect(validFinding({ ...finding, reraises: { file: FIXED_MAJOR.file } })).toBe(false);
  });

  describe("a publication's record of a closed finding its review re-checked", () => {
    function recordOf(reviewFindings: Array<Record<string, unknown>>) {
      return pullRequestReviewRecord(
        HostCommitDescribeInputSchema.parse({
          bindingId: 'hb_repo',
          range: `${'a'.repeat(40)}..${'c'.repeat(40)}`,
          findings: CLOSED,
          review: {
            verdict: reviewFindings.length === 0 ? 'approve' : 'request_changes',
            outcome: 'completed',
            findings: reviewFindings,
          },
        }),
      );
    }

    it('hands on a re-raised fixed major as open at major in place of its closure, and holds the push to it', () => {
      const record = recordOf([
        {
          severity: FIXED_MAJOR.severity,
          file: FIXED_MAJOR.file,
          line: 61,
          claim: 'A checkout still writes into the source tree.',
          evidence: 'The link is still made for workspace packages.',
          reraises: { file: FIXED_MAJOR.file, claim: FIXED_MAJOR.claim },
        },
      ]);
      expect(record.findings).toEqual([
        {
          severity: 'major',
          file: FIXED_MAJOR.file,
          line: 61,
          claim: 'A checkout still writes into the source tree.',
          state: 'open',
        },
        // The ruling goes on ahead of the fixed closure whose defect is gone.
        RULING,
        FIXED_MINOR,
      ]);
      // The stale closure that called the live defect fixed is not handed on.
      expect(record.findings).not.toContainEqual(FIXED_MAJOR);
      expect(record.severest).toBe('major');
    });

    it('raises nothing and holds no push where every closed defect is gone', () => {
      const record = recordOf([]);
      expect(record.findings).toEqual([RULING, FIXED_MAJOR, FIXED_MINOR]);
      expect(record.findings.every((finding) => finding.state === 'closed')).toBe(true);
      expect(record).not.toHaveProperty('severest');
    });
  });

  it("starts a publication's review, and its retry, with the earlier rounds' findings", () => {
    expect(REVIEW_TASKS).toHaveLength(2);
    for (const reviewTask of REVIEW_TASKS) {
      expect(reviewTask.inputBindings['findings']).toEqual({
        kind: 'run_input',
        path: 'findings',
      });
      expect(publicationReviewInputs(reviewTask, CLOSED)['priorFindings']).toEqual(CLOSED);
      expect(publicationReviewInputs(reviewTask, undefined)).not.toHaveProperty('priorFindings');
    }
  });

  it('keeps a closed mark from round 1 in the review context of rounds 2, 3 and 4', () => {
    const [reviewCommit] = REVIEW_TASKS;
    if (reviewCommit === undefined) throw new Error('no review task');
    let carried: PullRequestFinding[] = CLOSED;
    for (let round = 2; round <= 4; round += 1) {
      // Each round's review is handed the closed marks the round before passed on.
      const priorFindings = publicationReviewInputs(reviewCommit, carried)['priorFindings'];
      expect(priorFindings).toEqual(expect.arrayContaining(CLOSED));
      // Its own review finds every closed defect gone, and its publication hands on the record.
      const record = pullRequestReviewRecord(
        HostCommitDescribeInputSchema.parse({
          bindingId: 'hb_repo',
          range: `${'a'.repeat(40)}..${'c'.repeat(40)}`,
          findings: priorFindings,
          review: {
            verdict: 'approve',
            outcome: 'completed',
            findings: [
              {
                severity: 'nit',
                file: `src/round${String(round)}.ts`,
                claim: 'A name could be clearer.',
                evidence: 'Read.',
              },
            ],
          },
        }),
      );
      expect(record.findings).toEqual(expect.arrayContaining(CLOSED));
      carried = record.findings;
    }
  });
});
