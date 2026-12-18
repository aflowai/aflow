import type { HelpArticleInput } from '@aflow/schemas';

export const AUTOMATION_ARTICLES: readonly HelpArticleInput[] = [
  {
    id: 'schedule-or-trigger-a-skill',
    theme: 'automation',
    question: 'How do I run a skill on a schedule or when something happens?',
    summary:
      'Ask the Helmsman in chat, for example "run the weekly report every Monday at 9:00". It can schedule work once at a set time, on a repeating schedule in a time zone, or when another agent\'s run finishes, and it can create a webhook that starts a run whenever an outside system calls it. Everything armed this way is listed under Triggers in the sidebar, with when it runs next and when it last ran, and can be paused, resumed or deleted there. A triggered run reaches exactly what a run you start yourself reaches.',
    body: `## Where

**Triggers** in the sidebar lists everything that starts work in the current space without anybody asking: **On a schedule** and **On an event**.

## Setting one up

Ask in chat and say what should run and when. The Helmsman can arrange:

- **Once** — at a date and time up to 90 days ahead.
- **Repeating** — every day, on weekdays, weekly, monthly, hourly, or another pattern, in a time zone you name.
- **After another run** — when a given agent's run succeeds, fails, or finishes either way.
- **On a webhook** — an address an outside system calls, such as a repository host or a payment provider. Each call starts a new run. The signing secret is shown once, when the webhook is created; keep it then. Only space or tenant admins can create webhooks.

A schedule runs as the person who created it, with that person's access.

A schedule the Helmsman creates replaces an active schedule you created with the same target, the same name and the same trigger. The target is the agent a schedule starts or the run it resumes. The trigger is the kind of schedule, and for one that runs after another run, the agent it waits on. The replaced schedule is deleted, never fires again and leaves Triggers. A schedule another person created is never replaced, even with the same target and name. Schedules with different names coexist, even for one target. A repeating schedule and one that runs after another run coexist under one name, and so do two that wait on different agents. A paused or expired schedule is not replaced. To keep two schedules of one target side by side, give each its own name. An agent that schedules its own next run once is refused when that run lands within 5 minutes of an active schedule of the same agent. Two sessions of one agent would otherwise start together. The agent is told the schedule and its time, so it can pick another. It also keeps one pending wake of its own at a time. While one is pending, a second one under another name is refused at any time of day, and so is resuming a paused one. Arming the same name again moves the pending wake. A one-shot you asked for is not one of its wakes, so it never blocks the agent and you can pause and resume it as before.

## Limits on schedules set up in chat

A schedule the Helmsman creates fires at most once a minute. A repeating one runs until its end date, 30 days after it is set up unless it is given another, and has no limit on how many times it runs unless you ask for one. A schedule that runs when another agent finishes stops after 50 runs at most, or sooner if it is given a lower limit. Before a schedule reaches its end date or its limit, the conversation that set it up is told, so you can move the end date or lift the limit. A schedule that has ended shows as **expired**; ask the Helmsman for a new one, or for a later end date when you set it up.

## Reading the Triggers page

Each schedule shows its name, when it repeats, what it will ask the agent to do, when it runs next and when it last ran. **set up in chat** marks one an agent created during a conversation. A failed last run shows **Last run failed:** with the reason. **Open the armed session** opens the session a firing wakes, where the schedule targets one. Otherwise **Open the last run** opens the session its last firing ran. Both open in a new tab. Schedules that can still run come first, then the five expired ones that ended most recently. **Show older** below them reveals the other expired schedules, and **Hide older** folds them again. Each webhook shows when it was last called.

## Schedules in the Workbench

The **Workbench** beside the chat lists, under **Schedules**, the upcoming schedules, soonest first. It lists the first 20, and a line under them counts the rest, such as **7 more upcoming on Triggers**. It lists one you created as well as one an agent set up in chat. A schedule is listed while it is active and has a next run. One whose run is due or late but has not started yet stays listed, first, and its line says how late it is, such as **due now** or **due 12 min ago**. A one-shot that has run, a paused schedule and one that has reached its end are not listed. The Triggers page still shows them, and the Action Center notice for one an agent set up stays for 7 days. Each schedule takes one line, with its name and when it runs next, such as **next in 4 min**. Choose the line to open it: it shows when it repeats, what it will ask the agent to do and when it last ran, with how many times it has run. It also carries the same session link as the Triggers page. Where that session is the conversation you are reading, it names this conversation instead of linking, such as **Wakes this conversation**. A schedule that has been renewed shows as its renewal, which is the one still running. The section starts folded: choose its heading to open it. Folded, its heading says how many schedules an agent has set up lately, such as **1 set up by an agent lately**, from the Action Center notices. That count leaves out the schedules you created, so the open list can hold more. Once it is open, the **Triggers** link at its right opens the Triggers page. With nothing to list, it reads **No upcoming schedules**.

## Pausing and removing

- **Pause** stops a schedule from firing; **Resume** starts it again.
- **Delete** removes a schedule or a webhook and cannot be undone.

Archiving a space pauses all its schedules and webhooks, and restoring it leaves them paused until you resume them.

## A conversation that wakes itself later

An agent can also wake its own conversation later, for example "check the position again in 30 minutes" or "at 18:00". It writes what its next turn should read. When the time comes, that text appears in the chat as a message from **Wake**, and the agent answers it as it answers you. A wake is not a schedule. It is not listed under Triggers or in the Workbench, and it arrives once. It reaches only a conversation that is still open: a conversation that has ended is not woken. Ask the agent to cancel a wake it has set.`,
    editions: ['enterprise', 'community-local'],
    anchors: {
      routes: ['s/[space]/triggers', 's/[space]/chat'],
      operations: [
        'agent.schedule.create',
        'agent.schedule.update',
        'agent.schedule.wake',
        'api.webhook.upsert',
      ],
    },
    related: ['what-is-a-skill', 'sessions-and-runs', 'run-failed-or-paused', 'what-is-a-space'],
    keywords: [
      'cron',
      'recurring',
      'daily',
      'weekly',
      'timer',
      'webhook',
      'event',
      'automation',
      'pause schedule',
      'unattended',
      'wake',
      'check again later',
    ],
  },
];
