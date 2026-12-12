'use client';
import { Card, CardBody, Column, Text } from '@aflow/design-system';
import type { WithheldActionCenterItem } from '../../hooks/use-action-center-types.js';

/**
 * Names the items the server could not send as cards, so a request that does
 * not fit is missing visibly. Each line carries the item's id, kind and the
 * server's reason. Nothing here can be answered, because the server sent no
 * origin to answer against.
 */
export function WithheldItems({ withheld }: { withheld: readonly WithheldActionCenterItem[] }) {
  if (withheld.length === 0) return null;
  const count = withheld.length;
  return (
    <Card>
      <CardBody>
        <div data-action-center-withheld={String(count)}>
          <Column gap="sm">
            <Text size="sm" weight="medium" style={{ color: 'var(--color-warning-default)' }}>
              {count === 1
                ? '1 request could not be shown as a card.'
                : `${String(count)} requests could not be shown as cards.`}
            </Text>
            {withheld.map((entry, index) => (
              <Text key={entry.id ?? `withheld-${String(index)}`} size="xs" variant="muted">
                {`${entry.id ?? '(id over its limit)'} · ${entry.kind} · ${entry.reason}`}
              </Text>
            ))}
          </Column>
        </div>
      </CardBody>
    </Card>
  );
}
