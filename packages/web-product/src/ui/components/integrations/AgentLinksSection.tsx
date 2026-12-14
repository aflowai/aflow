'use client';

import { useId, useMemo, useState } from 'react';
import { Badge, Button, Card, CardBody, Column, Heading, Row, Text } from '@aflow/design-system';
import type { AgentLinkHalf } from '@aflow/schemas';
import { useApiMutation, useApiQuery } from '../../hooks/useApiQuery.js';
import { useSpace } from '../providers.js';

interface BindInput {
  peerSpaceId: string;
  ask?: boolean;
  answer?: boolean;
}

const linksKey = (spaceId: string) => ['space', spaceId, 'integrations', 'agent-links'];

function LinkStatus({ half }: { half: AgentLinkHalf }) {
  if (half.askLive) return <Badge variant="success">Live</Badge>;
  if (half.status === 'awaiting_peer')
    return <Badge variant="warning">Waiting for the other space</Badge>;
  return <Badge variant="neutral">Off</Badge>;
}

/**
 * The agent link halves this space holds (Plan 351 D1). Each row is this
 * space's half only: binding it writes nothing in the peer space, whose own
 * admin binds the half back. The routes are space-admin only.
 */
export function AgentLinksSection({ spaceId }: { spaceId: string }) {
  const { spaces } = useSpace();
  const selectId = useId();
  const [peerSpaceId, setPeerSpaceId] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);
  const query = useApiQuery<{ halves: AgentLinkHalf[] }>({
    key: linksKey(spaceId),
    path: `/spaces/${spaceId}/integrations/agent-links`,
    enabled: spaceId !== '',
    staleTime: 30_000,
  });
  // A link's tool shows in the connections editor, so that list reads again too.
  const invalidate = [linksKey(spaceId), ['space', spaceId, 'connections']];
  const settled = {
    spaceId,
    invalidate,
    onSuccess: () => {
      setRefusal(null);
    },
    onError: (error: Error) => {
      setRefusal(error.message);
    },
  };
  const bind = useApiMutation<BindInput>({
    path: `/spaces/${spaceId}/integrations/agent-links`,
    ...settled,
  });
  const remove = useApiMutation<string>({
    path: (halfId) => `/spaces/${spaceId}/integrations/agent-links/${encodeURIComponent(halfId)}`,
    method: 'DELETE',
    ...settled,
  });

  const halves = useMemo(() => query.data?.halves ?? [], [query.data]);
  const candidates = useMemo(() => {
    const bound = new Set(halves.map((h) => h.peerSpaceId));
    return spaces
      .filter((s) => s.id !== spaceId && !bound.has(s.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [spaces, halves, spaceId]);

  return (
    <Card style={{ backgroundColor: 'var(--color-surface-2)' }}>
      <CardBody>
        <Column gap="3">
          <Column gap="1">
            <Heading level={5}>Agent links</Heading>
            <Text size="sm" color="secondary">
              A link lets this space’s agent ask the agent of another space one question, and get
              its answer back. Each space links its own half. A link takes questions once the other
              space links back.
            </Text>
          </Column>

          {query.isError ? (
            <Text size="sm" color="secondary">
              Couldn’t load links. Reload the page to try again.
            </Text>
          ) : (
            halves.map((half) => (
              <Row
                key={half.halfId}
                gap="3"
                align="center"
                wrap
                style={{
                  padding: 'var(--space-2) 0',
                  borderTop: '1px solid var(--color-border-subtle)',
                }}
              >
                <Column gap="0" style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <Row gap="2" align="center">
                    <Text size="sm" weight="medium">
                      {half.peerSpaceName}
                    </Text>
                    <LinkStatus half={half} />
                  </Row>
                  <Text size="xs" color="secondary">
                    {half.askLive
                      ? `Agents here can ask ${half.peerSpaceName}.`
                      : half.status === 'awaiting_peer'
                        ? `${half.peerSpaceName} has not linked back yet.`
                        : `Agents here cannot ask ${half.peerSpaceName} now.`}
                    {half.answerLive ? ` ${half.peerSpaceName} can ask this space.` : ''}
                  </Text>
                </Column>
                <label style={{ display: 'flex', gap: 'var(--space-1)', alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={half.ask}
                    disabled={bind.isPending}
                    onChange={(e) => {
                      bind.mutate({ peerSpaceId: half.peerSpaceId, ask: e.target.checked });
                    }}
                  />
                  <Text size="xs">Ask</Text>
                </label>
                <label style={{ display: 'flex', gap: 'var(--space-1)', alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={half.answer}
                    disabled={bind.isPending}
                    onChange={(e) => {
                      bind.mutate({ peerSpaceId: half.peerSpaceId, answer: e.target.checked });
                    }}
                  />
                  <Text size="xs">Answer</Text>
                </label>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={remove.isPending}
                  onClick={() => {
                    remove.mutate(half.halfId);
                  }}
                >
                  Remove
                </Button>
              </Row>
            ))
          )}

          {candidates.length > 0 && (
            <Row gap="2" align="center" wrap>
              <label htmlFor={selectId}>
                <Text size="sm">Link to</Text>
              </label>
              <select
                id={selectId}
                value={peerSpaceId}
                onChange={(e) => {
                  setPeerSpaceId(e.target.value);
                }}
              >
                <option value="">Choose a space</option>
                {candidates.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="secondary"
                disabled={peerSpaceId === '' || bind.isPending}
                onClick={() => {
                  bind.mutate({ peerSpaceId });
                  setPeerSpaceId('');
                }}
              >
                Link
              </Button>
            </Row>
          )}
          {refusal !== null && (
            <Text size="sm" style={{ color: 'var(--color-danger-default)' }}>
              {refusal}
            </Text>
          )}
        </Column>
      </CardBody>
    </Card>
  );
}
