'use client';

import { createSessionEventsBroker } from '@aflow/agent-client/sidecar/external-schemas';
import { getRealtimeClient } from '../lib/realtimeClient.js';

export type {
  AcquireOptions,
  BrokerContext,
  ConnectionStatus,
  EventCallback,
  LiveDeltaCallback,
  LiveDeltaFrame,
  StatusCallback,
} from '@aflow/agent-client/sidecar/external-schemas';

/**
 * The web product's one broker, over the tab's shared socket. Both
 * environment reads stay here, where Next inlines them at build time.
 */
const broker = createSessionEventsBroker({
  realtime: getRealtimeClient,
  tenantId: (typeof process !== 'undefined' && process.env['NEXT_PUBLIC_TENANT_ID']) || '',
  dev: process.env['NODE_ENV'] !== 'production',
});

export const {
  acquire,
  release,
  subscribe,
  subscribeLiveDeltas,
  subscribeStatus,
  getEventsSnapshot,
  getStatusSnapshot,
  reconnect,
  resume,
  __resetForTests,
} = broker;
