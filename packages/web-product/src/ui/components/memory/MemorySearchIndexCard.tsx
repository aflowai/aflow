'use client';

import Link from 'next/link';
import { Badge, Button, Card, CardBody, Column, Heading, Row, Text } from '@aflow/design-system';
import type { EmbeddingModelChoice, SpaceMemoryEmbedding } from '@aflow/schemas';
import { useApiMutation } from '../../hooks/useApiQuery.js';
import { memoryEmbeddingKey, useSpaceMemoryEmbedding } from '../../hooks/use-memory-embedding.js';
import { spaceRoute } from '../../lib/space-routes.js';

function formatCost(tokens: number, pricePer1M: number | null): string {
  if (pricePer1M === null) return 'an unpriced amount';
  const usd = (tokens / 1_000_000) * pricePer1M;
  return usd < 0.01 ? 'under $0.01' : `about $${usd.toFixed(2)}`;
}

function modelLabel(choice: EmbeddingModelChoice): string {
  return `${choice.displayName} (${choice.provider})`;
}

export function MemorySearchIndexCard({
  spaceId,
  spaceSlug,
  canEdit,
}: {
  spaceId: string;
  spaceSlug: string | undefined;
  canEdit: boolean;
}) {
  const { data, isLoading, error } = useSpaceMemoryEmbedding(spaceId);
  const key = memoryEmbeddingKey(spaceId);

  const retry = useApiMutation<undefined, SpaceMemoryEmbedding>({
    path: `/spaces/${spaceId}/memory/embedding/retry`,
    invalidate: [key],
  });

  if (isLoading) return <Text variant="muted">Loading…</Text>;
  if (error) return <Text tone="danger">{error.message}</Text>;
  if (!data) return null;

  const docs = data.documents;
  const pending = docs.pending ?? 0;
  const failed = docs.failed ?? 0;
  const unconfigured = docs.unconfigured ?? 0;
  const retryable = failed + unconfigured;
  const credentialsHref = spaceRoute(spaceSlug, '/settings/credentials');
  const modelsHref = spaceRoute(spaceSlug, '/settings/agent');

  return (
    <Card>
      <CardBody>
        <Column gap="md">
          <Column gap="xs">
            <Row gap="sm" align="center" wrap>
              <Heading level={4}>Search index</Heading>
              {data.state === 'ready' ? (
                <Badge variant="success">Searches by meaning</Badge>
              ) : (
                <Badge variant="warning">Keyword search only</Badge>
              )}
            </Row>
            <Text variant="muted">
              Memory is searched by meaning through an embedding model. Every document in a space is
              embedded by the same model, so changing it embeds them all again by itself. Choose the
              model with the space&rsquo;s other models.
            </Text>
          </Column>

          {data.model && (
            <Text>
              {modelLabel(data.model)}
              {data.funding === 'space' && ' — billed to this space’s key'}
              {data.funding === 'platform' && ' — provided by the platform'}
              {!data.chosen && ' — the default'}
            </Text>
          )}
          <Text size="sm" variant="muted">
            Embedding every document again costs{' '}
            {formatCost(data.reindexTokens, data.model?.pricePer1M ?? null)}.{' '}
            <Link href={modelsHref} style={{ color: 'var(--color-content-link)' }}>
              Choose the embedding model in Models &amp; reasoning →
            </Link>
          </Text>

          {data.reason && (
            <Column gap="xs">
              <Text tone="warning">{data.reason}</Text>
              <Link
                href={credentialsHref}
                style={{ color: 'var(--color-content-link)', fontSize: 'var(--font-size-sm)' }}
              >
                Open Credentials →
              </Link>
            </Column>
          )}

          <Row gap="sm" wrap>
            <Badge variant="neutral">{docs.indexed ?? 0} indexed</Badge>
            {pending > 0 && <Badge variant="info">{pending} waiting to be embedded</Badge>}
            {unconfigured > 0 && (
              <Badge variant="warning">{unconfigured} waiting for a provider</Badge>
            )}
            {failed > 0 && <Badge variant="failed">{failed} failed</Badge>}
            {(docs.disabled ?? 0) > 0 && (
              <Badge variant="neutral">{docs.disabled} not indexed</Badge>
            )}
          </Row>

          {data.lastError && (
            <Text size="sm" tone="danger">
              Latest failure, {data.lastError.path}: {data.lastError.message}
            </Text>
          )}

          {canEdit && retryable > 0 && data.state === 'ready' && (
            <Row gap="sm" wrap>
              <Button
                variant="secondary"
                onClick={() => {
                  retry.mutate(undefined);
                }}
                disabled={retry.isPending}
              >
                Embed {retryable} again
              </Button>
            </Row>
          )}
          {retry.error && <Text tone="danger">{retry.error.message}</Text>}
        </Column>
      </CardBody>
    </Card>
  );
}
