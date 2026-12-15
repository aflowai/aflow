import type { HelpArticleInput } from '@aflow/schemas';

export const APPROVALS_ARTICLES: readonly HelpArticleInput[] = [
  {
    id: 'what-is-waiting-for-me',
    theme: 'approvals',
    question: 'Where do I find approvals and other things waiting for me?',
    summary:
      "Everything in a space that needs a person collects in the Workbench beside the chat: approvals for writes and other actions, questions a run is waiting on, decisions the space's plan leaves to you, account sign-ins an integration needs, and proposals from agents such as the Coach. While anything is pending, a yellow indicator appears in the header of every page in the space, Chat included. Choosing it opens Chat with the Workbench on its Space tab, and on Chat it keeps the conversation you are in. The Helmsman can also bring an item into the chat. A question the Helmsman itself asks, and a Coach proposal it brings forward, can be answered right there. For any other item, such as an approval, a plan step or a sign-in, its card shows the item's kind, title and state, and you answer it where the item lives: on the Plan page or under Pending in the Workbench. Ask it what is waiting on you, and it counts the pending plan steps, run approvals and sign-ins, and points you at each one. Work that waits on an item stays paused until it is answered.",
    body: `## Where

- **Chat** — the **Workbench** sits beside the conversation. It is open when you start a new chat. In a conversation where you folded it to its strip, it stays folded when you come back to that conversation. Below **Pending**, the sections **Plan**, **Schedules**, **Skills**, **Applets**, **Agents**, **Integrations** and **Coach review** start folded: choose a heading to open it. A section that has never shown anything in the space sits behind one **More** fold at the bottom, whose heading names the sections behind it. Once a section has shown something, this browser keeps it in its place, even after it empties. A section you open under **More** stays there while it is open. Once you fold it, or fold **More**, a count or badge on its heading brings it to its place. Folding **More** also folds every section open under it. A section you open under **More** that has something in it moves to its place the next time the Workbench opens. A section you opened stays open when you switch to another tab beside the chat and back to **Space**. It also stays open when you move to another space and come back, and on a phone when you switch to **Chat** and back. The page keeps which sections are open for each space only while it stays loaded, so a reload folds them again. A folded **Plan** heading counts the plan steps pending on you, as the sidebar's **Plan** entry does, and its **Board** link opens the planning board. Open, it lists the steps under **Pending approval** and under **Running**, each by its title and linked to that step on the **Plan** page. A folded **Skills** heading counts the skills, such as **3 skills**, and the running and paused runs of the skills it lists. A folded **Schedules** heading says how many schedules an agent has set up lately, such as **4 set up by an agent lately**. A schedule that has since run out still counts there, so the open section can read **No upcoming schedules**. The open section also lists the schedules you created, which that heading does not count. A folded **Integrations** heading counts the integrations the Action Center asks you to connect. Open the section to count every integration that needs setup. A folded **Coach review** heading still counts its proposals. It also says **Reviewing** for a review the Coach starts while the Workbench is open, until that review ends, fails, is cancelled or stalls. Open **Coach review** to see a review that started earlier or has stalled. On a phone, switch between **Chat** and **Workbench** at the top; the Workbench shows how many items need you.
- **Opening Chat** — **Chat** with nothing else in its address returns you to your last conversation with the agent it opens on: the space's default agent, or the Helmsman where the space names none. It looks only among that agent's 10 newest conversations in the space, and resumes one you started, used in the last six hours, that has not ended. Otherwise it starts a new chat. A link that names a conversation, an agent, a rehearsal, a draft or the Workbench opens what it names instead. The address names the conversation (\`?session=…\`), so a reload or a shared link opens the same one. **New chat** in the header starts a fresh one.
- **Every page in the space** — a yellow indicator in the page header while one or more items are pending. Choosing it opens **Chat** with the **Workbench** on its **Space** tab. On **Chat** itself it opens the Workbench beside the conversation you are in, and on a phone it switches the view to **Workbench**.
- **The sidebar** — **Chat** shows how many items are pending, the same count as the indicator, and shows none when nothing is pending. Choosing it opens **Chat** as the label does.
- **What the count leaves out** — the count leaves Coach proposals out everywhere it shows: the indicator, the count beside **Chat** in the sidebar, and the Workbench's badges. Those badges sit on its folded rail beside the chat, on its **Space** tab, and on the **Workbench** switch on a phone. Coach proposals stay under **Coach review** in the Workbench. While only Coach proposals wait, the indicator stays its resting colour and says they wait in **Coach review**. Proposals from other sources, such as a Helmsman patch, still count.
- **In the conversation** — the Helmsman can bring an item into the chat. A question the Helmsman itself asks, and a Coach proposal it brings forward, can be answered in the chat. For any other item, such as an approval, a plan step or a sign-in, its card shows the item's kind, title and state, and it points to where you answer it: the step on the **Plan** page for a plan step, or **Pending** in the **Workbench** for anything else.

## What appears

**Pending** holds items that are blocking work now:

- **Approvals**: a write the agent wants to make, an approval a skill asks for as one of its steps, or another action that asks first. A write approval card has **Approve**, **Deny** and an optional reason.
- **Plan steps**: a step of the space's plan that waits on you, from the moment it is blocked. **Pending approval · …** is a blocked step, with **Approve** to start it and **Drop** to leave it out. A step whose note opens with its merge, such as **Merged as PR #451**, is not listed. **Pending review · …** is a merge waiting for you to judge it, with **Close done** and **Drop**. At most 50 are listed, the newest first, and the **Plan** page holds the rest.
- **Inputs**: a question a run is waiting for you to answer, and a decision the space's plan leaves to you — a step of kind **decide**, titled **Pending decision · …**. Write your choice and choose **Decide**; it is recorded as the step's outcome and the step is marked done, as it would be on the **Plan** page. If the Helmsman changed the question after you opened it, your answer is refused and the card shows the question as it now stands. Every input also has **Don’t answer**, even when the question only offers fixed choices. Choose it, add a reason if you like, then choose **Stop asking**. The agent is told you declined, and its run goes on or ends as the agent decides. A declined plan decision is dropped.
- **No longer needed**: an item a paused conversation raised, whose run was cancelled after it asked, or whose conversation runs only on schedules that are all paused. It sits below everything else with the reason, and the header count leaves it out. You can still answer it, and a question still has **Don’t answer**. Cancelling a paused conversation also closes its open question as declined.
- **Connections**: a **Connect** or **Reconnect** card when an integration needs you to sign in with an account, or a sign-in has expired.
- **Requests that could not be shown**: a request too large or malformed to send as a card. A notice at the top of **Pending** gives its count, and lists each request's id, kind and reason. It cannot be answered here. Answer it from the run that asked for it. An approval, an input or a connection among them counts toward the Pending badge, the indicator and the count beside **Chat**. A proposal among them does not count. A request addressed to another person, or one that is no longer needed, does not count either. If the Helmsman brings one into the chat, its card says it is not shown as a card and points you to that run. A card whose text was too long is shown shortened instead.

Proposals are changes an agent wants to make to skills, evaluations or integrations. Each sits in a section named for its source. **Coach review** holds the Coach's proposals, and every other source, such as **Helmsman patch**, has a section of its own. Proposals do not block a run. They wait for you to **Ratify**, **Reject** or **Dismiss** them.

## When an item names someone else

A request addressed to another person stays visible, says who it is waiting on, and is not counted in your total. It can be handed to someone else from the card.

## What happens after you answer

The work that was waiting on the item continues from where it stopped; nothing needs to be restarted. **Pending** is hidden when nothing is pending, and the indicator goes back to its resting colour.`,
    editions: ['enterprise', 'community-local'],
    anchors: {
      routes: ['s/[space]/chat'],
      operations: ['user.interaction.ask', 'user.interaction.approve'],
    },
    related: [
      'write-approval',
      'proposals-need-approval',
      'run-failed-or-paused',
      'connect-mcp-server',
    ],
    keywords: [
      'action center',
      'bell',
      'yellow indicator',
      'inbox',
      'pending',
      'notifications',
      'pending approval',
      'pending review',
      'workbench',
      'waiting',
      'blocked',
      'hitl',
    ],
  },
  {
    id: 'write-approval',
    theme: 'approvals',
    question: 'Why is a write waiting for my approval, and how do I change which writes ask first?',
    summary:
      'Every endpoint of an API integration carries a risk tier. Before the agent, or a step of a running skill, makes a write call, the space checks that tier against its Write Policy. The default follows the space’s autonomy. Under full, low-risk and medium-risk writes (external sends, hard-to-undo changes, a merge) run unattended, and high-risk writes (money movement, destructive changes at scale) wait for a person to approve them in the Workbench. Under ratify, the default for a space that never chose, medium-risk writes wait for a person too. A write that waits is not sent until you approve. Denying stops that call and tells the agent why. Space admins set the autonomy and change the defaults per tier under Settings → Autonomy.',
    body: `## Where

Approve or deny under **Pending** in the Workbench. Change the rules under **Settings → Autonomy**.

## Why it is waiting

Each endpoint carries one of three risk tiers, and the Store's connectors come with every write endpoint tiered, whether you install the connector on its own or a Store listing installs it for you:

- **Low**: internal, reversible writes: post a message, create an issue, add a record. Runs unattended by default.
- **Medium**: external sends or hard-to-undo changes: email or SMS, merging a pull request, deleting one thing. Runs unattended by default, where the space's autonomy is full, and requires approval where it is ratify.
- **High**: financial or destructive at scale: charges, refunds, bulk or irreversible deletes. Requires approval by default.

The autonomy is ratify unless an admin of the space set it to full. Set it with the **Posture** control on **Settings → Autonomy**, or tell the Helmsman in chat; it sets the space it runs in when an admin asks. The page shows which holds.

Read-only calls are never gated. An endpoint with no tier counts as read-only for a GET request and as low for any other method.

## The card

The card shows the risk badge, the method, the host, the endpoint and the request body with secrets removed.

- **Approve**: that exact request goes out. If the agent changes the request, it asks again.
- **Deny**: the call does not run. The agent is told it was refused, with your reason if you wrote one, and does not retry it. The rest of the run carries on.

A skill's step that makes a gated write waits the same way: its run shows as paused, and the card names the skill. Approving sends the step's request; denying fails that step with your reason, and the skill goes on as it does when that step fails.

Only a person approves; the Helmsman cannot approve a write on your behalf.

## Changing the rules

On **Settings → Autonomy**, each tier offers **Default**, which follows the space's autonomy, **Require approval** or **Run unattended**; choose **Save Changes**. Only space admins can change it. Setting High to run unattended shows a warning: do this only for a trusted, deliberately automated space.

## Other actions that ask first

On the local edition, the same card asks before the agent acts in a browser profile set to ask before acting, and before the Helmsman changes the models on this computer.`,
    editions: ['enterprise', 'community-local'],
    anchors: {
      routes: ['s/[space]/settings/write-policy', 's/[space]/chat'],
      operations: ['api.http.call', 'space.autonomy.update'],
    },
    related: [
      'what-is-waiting-for-me',
      'connect-an-integration',
      'agent-browser',
      'run-models-locally',
    ],
    keywords: [
      'write policy',
      'risk tier',
      'approve',
      'deny',
      'gated',
      'unattended',
      'send email',
      'refund',
      'human in the loop',
      'safety',
    ],
  },
  {
    id: 'proposals-need-approval',
    theme: 'approvals',
    question: 'Why do changes from the Coach or the Helmsman need my approval?',
    summary:
      'Agents propose changes to what a space runs; a person decides. The Coach reviews completed skill runs and proposes improvements, and the Helmsman proposes new skills and integrations it drafts in chat. Each proposal waits in the Workbench, under its source, until you Ratify, Reject or Dismiss it. Its card lists its id, who created it, its source, the reason, when, and the skill it changes. A proposal that replaces an earlier one links to it. Ratifying applies the whole change or none of it. Rejecting, with a reason, tells the Coach not to keep proposing the same change. The Helmsman asks you before it ratifies anything for you.',
    body: `## Where

The **Workbench** in **Chat**, opened from the yellow indicator in the page header. Each proposal sits under a heading that names its source, such as **Coach review** or **Helmsman patch**. The Helmsman can also show a proposal in the chat itself.

## What gets proposed

A proposal names its kind, for example:

- **Workflow Refinement** or **Eval Change**: the Coach, after reviewing runs of a skill.
- **Skill Compose**: a new skill the Helmsman drafted with you.
- **Capability Binding**: an integration the Helmsman drafted.
- **Store Install**: something to install from the Store, in a space whose autonomy is ratify.

## Who proposed it, and why

Under its title, a card lists where the proposal came from, one field to a line:

- **ID**: the proposal's id, which an agent names when it acts on the proposal.
- **Created by**: the conversation it came from, linked by its title. Without a title, the agent's role name or its id.
- **Source**: **Coach review**, **Helmsman patch**, **Composed skill**, **Capability binding**, **Operator amendment** or **Platform issue**. A patch another agent made names that agent.
- **Reason**: the reason, in the words of whoever proposed it.
- **When**: when it was proposed.
- **Target**: the skill it changes.
- **Supersedes**: the earlier proposal this one replaces, linked to its card on the skill's **Proposals & Feedback** tab. It shows only when an agent withdrew the earlier proposal and named this one as its replacement.

While a proposal is pending, the conversation that proposed it can withdraw it. The Coach can withdraw any proposal an agent made, including a Helmsman patch. No other conversation can withdraw it. A withdrawn card adds **Withdrawn by**, naming the agent that withdrew it, and the reason it gave.

## Acting on a proposal

- **Details** shows the change and any validation flags. When there are flags, **Ratify** waits until you have opened the details.
- **Ratify** applies the change. It applies completely or not at all; if applying fails, the proposal stays pending and shows the error.
- **Reject** asks why you are rejecting it. A rejected change is not proposed again in the same form.
- **Dismiss** sets it aside without that signal, so the Coach may raise the issue again.

## When a proposal is out of date

If the skill changed after the proposal was written, the card says so. **Regenerate** asks the Coach for a fresh proposal against the current version; **Apply anyway…** applies it after you review the difference.

## Why it works this way

A proposal changes what every later run does. Keeping that decision with a person means a skill changes only when someone has looked at what changes.`,
    editions: ['enterprise', 'community-local'],
    anchors: {
      routes: ['s/[space]/chat'],
      operations: ['proposal.ratify', 'proposal.reject', 'proposal.dismiss'],
    },
    related: [
      'what-is-waiting-for-me',
      'skill-evals-and-coach-proposals',
      'create-or-change-a-skill',
      'helmsman-runner-coach',
    ],
    keywords: [
      'ratify',
      'reject',
      'dismiss',
      'coach',
      'proposal',
      'staged change',
      'review',
      'regenerate',
      'stale',
    ],
  },
];
