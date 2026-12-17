import type { HelpArticleInput } from '@aflow/schemas';

export const TROUBLESHOOTING_ARTICLES: readonly HelpArticleInput[] = [
  {
    id: 'run-failed-or-paused',
    theme: 'troubleshooting',
    question: 'A run failed or seems stuck. How do I find out why and get it going again?',
    summary:
      "When a conversation fails, the chat ends on a card that says it stopped and why, such as 'Stopped: it repeated the same action five times.' The card offers Start fresh with this context, Retry where a retry can succeed, and Inspect. Inspect opens the Workbench, whose Timeline tab lists every step and its result. A run that is paused is usually waiting for you: an approval, an answer, or a missing connection, each shown as an item in the Workbench or as an Approve or Submit row on the run's page. A conversation marked Idle has finished its turn and waits for your next message. For a skill, the Runs tab lists every run with its status; Open shows which task failed or is waiting.",
    body: `## A conversation failed

The chat ends with a card that says the conversation stopped, and why, in plain words. For example, **Stopped: it repeated the same action five times.** When it knows the step that failed, the card names it under **Step:**. The card never acts on its own.

- **Start fresh with this context** opens a new conversation with a first message already written. It names the conversation that stopped, the reason and your last exchange in it. Read it, edit it and send it. Once you send it, the failed conversation links to the new one with **Open the newer conversation**.
- **Retry** runs the failed conversation again. It appears only where a retry can succeed. A conversation stopped because a tool kept failing offers no Retry and takes no new message, because a retry would repeat the same failure. A retry after the loop guard stopped a run starts its count afresh and tells the assistant what it repeated.
- **Inspect** opens the Workbench. Its **Timeline** tab lists every step of the conversation with its result. Each agent turn folds its tool calls under one line: choose it to show them. A folded line shows **Failed** where one of its tool calls failed. Where a call waits on an executor that has not taken it, the line names the wait, such as **Waiting for the host executor**.

If the error is about a model key, a banner above the composer names the provider: add the key, or choose a model from a provider you already have.

## A run is paused

A paused run is usually waiting for a person. Look for:

- An item in the **Workbench** under **Pending**: an approval for a write, a question, or a proposal.
- On the skill run's page, a task marked **Paused — action expected**, with **Approve** or **Submit** in place.
- A skill that starts with a connection missing pauses at the beginning; complete the setup it names.
- A question from the assistant after the loop guard stopped it. It says which call it repeated, how many times, and what the last one returned. Answer with one message, and the assistant goes on with a fresh count.

Once you answer, the run continues.

An approval or question must be resolved on its task; acknowledging the run cannot answer it. If the run reports that its resume contract is unavailable, it stays paused. Ask the Helmsman to inspect the pause before trying to resume it again.

## A conversation says Idle

**Idle** means the Helmsman has answered and is waiting for your next message. Nothing is stuck.

## A skill run failed or will not move

1. Open **Skills**, select the skill, and choose **Runs**.
2. **Open** on the run shows each task with its status; **View execution** shows what a task did. **Session** opens **Run Details** for the steps underneath.
3. While a run is in progress, the run page offers **Pause**, **Resume** and **Cancel**.

**Run Details** marks a run that waits on a finished sub-run as **Stuck — parent waiting on a terminal child**.

## Ask the Helmsman

In the same space, ask the Helmsman what happened to a run. It can read the run's steps and errors and say what to change.

## A bar says your session needs renewing

That bar is about your sign-in to the app, not a run. When it offers **Sign in again**, use it.`,
    editions: ['enterprise', 'community-local'],
    anchors: {
      routes: [
        's/[space]/chat',
        's/[space]/skills',
        's/[space]/runs/[runId]',
        's/[space]/sessions/[sessionId]',
      ],
      operations: ['workflow.run.detail'],
    },
    related: [
      'sessions-and-runs',
      'what-is-waiting-for-me',
      'write-approval',
      'skill-needs-setup',
      'no-key-resolves-model',
    ],
    keywords: [
      'error',
      'failed',
      'stuck',
      'paused',
      'idle',
      'stalled',
      'retry',
      'cancel',
      'not working',
      'debug',
    ],
  },
];
