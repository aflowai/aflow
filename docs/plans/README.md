# Plans

**Status:** in use. A plan written since Plan 337 opens with the decision card below, and Plan 354 is the newest entry in the index.

**Leaves alone:** the plans it indexes, which each keep their own status, the node card `plan.node.create` stores, the writing rules of Plan 333 D2 and the unpublished archive.

## The problem

A change large enough to argue with reaches review as code, where disagreement is expensive. Without one form, each plan lays out its decisions in its own way. The operator then cannot decide from it, and a reader in a year cannot find the alternative a decision rejected.

## The guide

A plan is a document written before the code, for a change large enough that the
approach is worth disagreeing with while disagreement is still cheap. Anything
that changes behaviour, a schema, an operation, persistence, security, or
architecture wants one. A failing test, a wrong error message, a broken link or a
dependency bump does not — open a pull request.

## Writing one

Number it from the highest number present, name it for the outcome rather than
the mechanism, and put it in this directory:

```
docs/plans/NNN-what-this-achieves.md
```

The plan opens with its decision card (Plan 337 D1). The operator decides from
the card, so it holds these sections, in this order:

```markdown
## Decision card

**What changes**

- Today: how it is now, in one item.
- After: how it is after the change, in one item.

**Why**

- Each reason, at least one.

**What it affects**

- Each package, surface or person the change reaches.

**Risks**

- Each risk. Mitigation: how the plan reduces it, where there is one.

**Open questions**

- Each question. Recommended: the answer you recommend.

**Not done on purpose**

- Each thing the plan leaves alone on purpose.

**Done when**

- The criteria the plan is done against.
```

Write one item for Today and one item for After. Write at least one reason
under Why. `plan.node.create` refuses a card that leaves out any of the three.
Keep any other section with nothing in it as its heading with no items. The
node card records it as an empty list. Write one or two short sentences an item.
The card on the plan's node holds the same sections, and Done when is the node's criteria.

Write the card and the plan to the writing rules of Plan 333 D2:

<!-- The rule lines copy WRITING_STYLE_RULES in packages/schemas/src/runtime/writingStyle.ts. -->

- No semicolons. Write two sentences.
- Keep each sentence under about 25 words.
- Use one verb, not a nominalisation: "analyse", not "perform an analysis of".
- Use no soft phrasal verbs: "find", not "figure out".
- Use no marketing adjectives.
- Make each list item stand alone. Do not end one with "and" or "or".
- Inside one unit, use one word per concept. Do not say "check", "validate" and "verify" for one action.
- Keep every hedge. "May have pushed" stays "may have pushed".
- Keep the present perfect where it carries meaning.

These rules are guidance only, and nothing checks them (Plan 333 D3).

After the card, what a reviewer needs from the plan:

- **The problem**, stated as the thing that is currently wrong or missing, with
  whatever evidence you have. A plan whose problem statement is a proposed
  solution cannot be argued with.
- **The decisions**, and for each the alternative you rejected and why. This is
  the part that survives; it is what a reader in a year needs.
- **What it affects** — packages, contracts, stored data, existing behaviour.
- **Phases**, each one landable and reviewable on its own, each with an exit you
  could disagree about having been met.
- **How it is proven.** Name the case that would fail if the change were wrong.
  "Tests pass" is not that.

Keep it honest as it lands. A plan that says a phase is built when it is not is
worse than no plan, because the next reader trusts it. If a phase turns out to be
the wrong shape, change the plan rather than quietly diverging from it.

## How it is proven

`plan.node.create` refuses a card that leaves out Today, After or Why, so a node card without them fails. The rest of the form is proven in review. A reviewer grades each changed file under `docs/plans/` against this page by its path, this file included. The case that fails if the guide is wrong is a plan the operator cannot decide from its card alone.

## Index

| Plan                                                                                        | What it achieves                                                                                        |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [315](315-local-first-run-ergonomics.md) ([findings](315-findings.md))                      | The local edition's first run                                                                           |
| [316](316-workflows-decide-without-a-language-model.md)                                     | Workflows decide without a language model                                                               |
| [317](317-agents-propose-workflow-changes-operators-approve.md)                             | Agents propose workflow changes; operators approve them                                                 |
| [318](318-a-fork-is-stored-where-it-is-decided.md)                                          | A fork is stored where it is decided                                                                    |
| [319](319-a-second-decision-model-openai-decisions.md)                                      | A second decision model                                                                                 |
| [320](320-agents-use-a-browser.md)                                                          | Agents use a browser                                                                                    |
| [321](321-the-loop-recovers-from-ci.md)                                                     | The loop recovers from CI                                                                               |
| [322](322-plans-are-platform-records.md)                                                    | Plans are platform records                                                                              |
| [323](323-models-that-run-on-this-computer.md) ([P0 measurements](323-p0/))                 | Models that run on this computer                                                                        |
| [324](324-helmsman-finds-capabilities-without-carrying-them.md)                             | Helmsman finds capabilities without carrying them                                                       |
| [325](325-the-product-answers-questions-about-itself.md)                                    | The product answers questions about itself                                                              |
| [326](326-codex-runs-on-this-computer.md)                                                   | Codex runs on this computer                                                                             |
| [327](327-the-operator-is-reachable-away-from-the-machine.md)                               | The operator is reachable away from the machine (P0 built)                                              |
| [328](328-a-harness-is-a-runner-with-a-coding-agent.md)                                     | A harness is a Runner with a coding agent                                                               |
| [329](329-planning-is-a-skill.md)                                                           | Planning is a skill                                                                                     |
| [330](330-default-spaces-quick-start.md)                                                    | Default spaces: a quick start installs with the product                                                 |
| [331](331-the-always-on-helmsman.md)                                                        | The always-on Helmsman                                                                                  |
| [332](332-the-plan-page-serves-the-operators-jobs.md)                                       | The plan page serves the operator's jobs                                                                |
| [333](333-agent-facing-english-is-controlled.md)                                            | Agents are told the shape of the English they write                                                     |
| [334](334-quick-starts-discoverable.md)                                                     | A new user finds the quick starts                                                                       |
| [335](335-local-profiles.md)                                                                | One person keeps separate profiles (P1 to P3 built, P4 removed)                                         |
| [336](336-mcp-on-the-private-network.md)                                                    | An MCP server on the operator's private network connects                                                |
| [337](337-plans-the-operator-can-decide-from.md)                                            | Plans the operator can decide from (P1, P3 template, P4 built)                                          |
| [338](338-the-operator-learns-what-waits-on-them.md)                                        | The operator learns what waits on them                                                                  |
| [339](339-the-loop-moves-on-events.md)                                                      | The loop moves on events                                                                                |
| [340](340-the-loop-works-against-any-forge.md)                                              | The loop works against any forge (P1 built)                                                             |
| [341](341-the-machine-is-measured.md)                                                       | The machine is measured                                                                                 |
| [342](342-a-run-keeps-what-it-read.md)                                                      | A run keeps what it read                                                                                |
| [345](345-nothing-waits-on-the-operator.md)                                                 | Nothing waits on the operator                                                                           |
| [346](346-a-revision-is-rehearsed-before-it-counts.md)                                      | A revision is rehearsed before it counts                                                                |
| [347](347-an-app-runs-the-engine-in-its-own-process.md)                                     | An app runs the engine in its own process                                                               |
| [348](348-a-host-app-mounts-the-agent-beside-its-own-ui.md)                                 | A host app mounts the agent beside its own UI                                                           |
| [349](349-where-helmsman-turn-tokens-go.md)                                                 | Where Helmsman turn tokens go (a measurement, nothing built)                                            |
| [350](350-every-agent-is-reachable-from-one-slack-app.md)                                   | Every agent is reachable from one Slack app (a design note, nothing built)                              |
| [351](351-an-agent-asks-an-agent-in-another-space.md)                                       | An agent asks an agent in another space (accepted, P1 and P5 built, P2 in part)                         |
| [352](352-what-an-agent-turn-carries.md) ([S6 design](352-s6-what-history-a-turn-keeps.md)) | What an agent turn carries (S1 to S5 accepted 2026-12-14, S6 and Anthropic 2026-12-15, S1 to S4 merged) |
| [353](353-a-run-knows-what-is-scheduled-for-it.md)                                          | A run knows what is scheduled for it (a design, nothing built)                                          |
| [354](354-a-long-conversation-hands-over-to-a-successor.md)                                 | A long Helmsman conversation hands over to a successor (a design note, nothing built)                   |

## What a plan is not

Not a log. Not a record of review conversations, dates, or who said what. Not a
place to narrate what you tried — that belongs in the pull request. A plan
describes the system as it is meant to be, and is edited as that understanding
changes.

## The earlier archive is not published

Several hundred numbered plans written before the engine was published record how
it came to be shaped this way. They are not in this repository: they carry cost
figures, commercial positioning, production identifiers and candid assessments of
unfinished work, none of which belongs in the documentation of a product somebody
is deciding whether to run.

So a reference to a `docs/plans/aflow/...` path in a source comment or a document
under `docs/dev/` points at something that is not here. That is deliberate rather
than a broken link. The invariant those references guard is always also expressed
in the code and in a test — that is the house rule for anything load-bearing,
precisely so the plan is never the only place a rule exists.

If a decision's rationale is genuinely missing and you need it, ask in an issue.
A plan that turns out to be worth publishing can be moved here.
