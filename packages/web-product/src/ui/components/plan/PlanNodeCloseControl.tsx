'use client';

/**
 * The operator's own writes on an open plan node (Plan 322 P3.2), held in the
 * board's rail: mark it done with how its criteria were met — for a `decide`
 * node, the choice — or drop it, and the branch under it with it. The form
 * shows the node as the rail read it when the form opened, and writes against
 * the revision that read showed, whatever the page has read since; a node
 * changed since is refused rather than overwritten, and a refusal reads it
 * again. On a decision with a card, **Decide** opens with each open question
 * and its recommended answer, one line each (Plan 337 D3).
 */
import { useState } from 'react';
import { Button, Column, Row, Text, Textarea } from '@aflow/design-system';
import type { PlanNode, PlanNodeStatus, PlanTreeNode } from '@aflow/schemas';
import { planCardDecidePrefill } from '../../lib/plan-card.js';
import type { PlanNodeAction } from '../../lib/plan-node-guide.js';
import { WithConsequence } from './PlanNodeGuide.js';

/** What the operator asks of one node: close it, against the revision they read. */
export interface PlanNodeCloseRequest {
  nodeId: string;
  expectedRevision: number;
  status: 'done' | 'dropped';
  outcome?: string;
}

export type PlanNodeCloseAnswer = { ok: true } | { ok: false; message: string };

export type PlanNodeCloser = (request: PlanNodeCloseRequest) => Promise<PlanNodeCloseAnswer>;

/** The rail's read of the node in full: what the form decides against. */
export interface PlanNodeRead {
  /** Absent until the rail's own read, made when it opened, has answered. */
  node: PlanNode | undefined;
  error: Error | null;
  /** Read the node again; answers with the node as it now stands. */
  refetch: () => Promise<PlanNode | undefined>;
}

export function isClosedStatus(status: PlanNodeStatus): boolean {
  return status === 'done' || status === 'dropped';
}

/**
 * The node as an open form first read it. The page re-reads the plan on every
 * write and run change (Plan 332 D9), so the live read can move under an open
 * form; the write stays pinned to the revision the operator saw, and the form
 * says when the live read has moved past it.
 */
export function usePinnedNode(
  read: PlanNodeRead,
  formOpen: boolean,
): {
  shown: PlanNode | undefined;
  movedSinceOpened: boolean;
  setPinned: (node: PlanNode | undefined) => void;
} {
  const [pinned, setPinned] = useState<PlanNode | undefined>(undefined);
  if (!formOpen) {
    if (pinned !== undefined) setPinned(undefined);
  } else if (pinned === undefined && read.node !== undefined) {
    setPinned(read.node);
  }
  const shown = formOpen ? (pinned ?? read.node) : read.node;
  const movedSinceOpened =
    shown !== undefined && read.node !== undefined && read.node.revision !== shown.revision;
  return { shown, movedSinceOpened, setPinned };
}

const CLOSING_COPY: Record<
  'done' | 'decide' | 'dropped',
  { open: string; field: string; confirm: string }
> = {
  done: { open: 'Mark done', field: 'How its criteria were met', confirm: 'Mark done' },
  decide: {
    open: 'Decide',
    field: 'Your decision — recorded as its outcome',
    confirm: 'Record decision',
  },
  dropped: { open: 'Drop', field: 'Why it is dropped (optional)', confirm: 'Drop' },
};

export function PlanNodeCloseControl({
  node,
  openUnder,
  read,
  onClose,
  choosing,
  onChoose,
}: {
  /** The node as the page read it: its revision is the board's or the lane's. */
  node: Pick<PlanTreeNode, 'nodeId' | 'kind' | 'revision'>;
  /** Open steps lie under it, so a drop takes the branch. */
  openUnder: boolean;
  read: PlanNodeRead;
  onClose: PlanNodeCloser;
  /** Which form is open, held by the rail so a card's Decide opens it directly. */
  choosing: 'done' | 'dropped' | null;
  onChoose: (choosing: 'done' | 'dropped' | null) => void;
}) {
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { shown, movedSinceOpened, setPinned } = usePinnedNode(read, choosing !== null);
  // Decide on a carded decision opens with each question and its recommended
  // answer (Plan 337 D3). The prefill remembers the revision and the text it
  // was made from. A refusal can pin a rewritten card: an untouched field takes
  // the new questions, and an edited one stays as the operator wrote it, with a notice.
  const [prefill, setPrefill] = useState<{
    revision: number;
    text: string;
    cardChanged: boolean;
  } | null>(null);
  const deciding = choosing === 'done' && node.kind === 'decide';
  if (choosing === null) {
    if (prefill !== null) setPrefill(null);
  } else if (deciding && shown !== undefined) {
    if (prefill === null) {
      const made = planCardDecidePrefill(shown.card);
      setPrefill({ revision: shown.revision, text: made, cardChanged: false });
      if (made.length > 0 && text.length === 0) setText(made);
    } else if (prefill.revision !== shown.revision) {
      const made = planCardDecidePrefill(shown.card);
      const untouched = text === prefill.text;
      if (made !== prefill.text && untouched) setText(made);
      setPrefill({
        revision: shown.revision,
        text: made,
        cardChanged: prefill.cardChanged || (made !== prefill.text && !untouched),
      });
    }
  }
  const fromCard = deciding && (shown?.card?.questions.length ?? 0) > 0;
  const closedNow =
    read.node !== undefined && isClosedStatus(read.node.status) ? read.node.status : undefined;

  const copyFor = (status: 'done' | 'dropped') =>
    CLOSING_COPY[status === 'done' && node.kind === 'decide' ? 'decide' : status];
  const actionFor = (status: 'done' | 'dropped'): PlanNodeAction =>
    status === 'dropped'
      ? openUnder
        ? 'drop_branch'
        : 'drop'
      : node.kind === 'decide'
        ? 'decide'
        : 'mark_done';

  if (choosing === null) {
    return (
      <Row gap="sm" align="start" wrap>
        <WithConsequence action={actionFor('done')}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              onChoose('done');
            }}
          >
            {copyFor('done').open}
          </Button>
        </WithConsequence>
        <WithConsequence action={actionFor('dropped')}>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onChoose('dropped');
            }}
          >
            {openUnder ? 'Drop branch' : copyFor('dropped').open}
          </Button>
        </WithConsequence>
      </Row>
    );
  }

  const copy = copyFor(choosing);
  const outcome = text.trim();
  const reset = () => {
    onChoose(null);
    setText('');
    setError(null);
  };
  const submit = async () => {
    if (!shown) return;
    setPending(true);
    setError(null);
    const answer = await onClose({
      nodeId: node.nodeId,
      expectedRevision: shown.revision,
      status: choosing,
      ...(outcome.length > 0 ? { outcome } : {}),
    });
    setPending(false);
    if (answer.ok) {
      reset();
    } else {
      setError(answer.message);
      // Show the node as it now stands, so a retry is decided against that.
      setPinned(await read.refetch());
    }
  };

  return (
    <Column gap="xs" data-plan-close={choosing}>
      {shown === undefined && read.error === null && (
        <Text size="sm" variant="muted">
          Reading the step…
        </Text>
      )}
      {movedSinceOpened ? (
        <Text size="xs" variant="muted" data-plan-close-moved>
          This step changed since this form opened; a write now is refused and shows it as it
          stands.
        </Text>
      ) : (
        shown !== undefined &&
        shown.revision !== node.revision && (
          <Text size="xs" variant="muted">
            This step changed since the plan was read; this is how it stands now.
          </Text>
        )
      )}
      {closedNow !== undefined && (
        <Text size="sm" tone="danger" role="alert">
          {`This step is ${closedNow} now.`}
        </Text>
      )}
      <Textarea
        aria-label={copy.field}
        placeholder={copy.field}
        value={text}
        rows={fromCard ? Math.min(12, Math.max(3, text.split('\n').length + 1)) : 3}
        disabled={pending}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      {prefill?.cardChanged === true && (
        <Text size="xs" tone="warning" data-plan-decide-card-changed>
          The card's questions changed after you edited this field. Read them above before you
          record the decision.
        </Text>
      )}
      {fromCard && (
        <Text size="xs" variant="muted" data-plan-decide-hint>
          Each line holds one open question and the recommended answer. Edit any line, then record
          the decision. The text becomes the outcome.
        </Text>
      )}
      {choosing === 'dropped' && openUnder && (
        <Text size="xs" variant="muted">
          The open steps under it leave the plan with it.
        </Text>
      )}
      {error !== null && (
        <Text size="sm" tone="danger" role="alert">
          {error}
        </Text>
      )}
      <Row gap="sm" align="start" wrap>
        <WithConsequence action={actionFor(choosing)}>
          <Button
            size="sm"
            variant={choosing === 'dropped' ? 'danger' : 'primary'}
            loading={pending}
            disabled={
              pending ||
              shown === undefined ||
              closedNow !== undefined ||
              (choosing === 'done' && outcome.length === 0)
            }
            onClick={() => {
              void submit();
            }}
          >
            {choosing === 'dropped' && openUnder ? 'Drop branch' : copy.confirm}
          </Button>
        </WithConsequence>
        <WithConsequence action="cancel">
          <Button size="sm" variant="ghost" disabled={pending} onClick={reset}>
            Cancel
          </Button>
        </WithConsequence>
      </Row>
    </Column>
  );
}
