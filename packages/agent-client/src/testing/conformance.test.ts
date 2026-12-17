/**
 * Plan 348 §7, sidecar cases: every client scenario against the sidecar
 * transport, over a scripted sidecar that folds with the server's reducer and
 * speaks the gateway's protocol. A host project runs the same scenarios
 * against a live sidecar by handing `conformanceSuite` its own harness.
 */
import { describe, it } from 'vitest';

import { createAgentClient } from '../client.js';
import { conformanceSuite } from './conformance.js';
import { ScriptedSidecar } from './scriptedSidecar.js';

const scenarios = conformanceSuite(() => {
  const sidecar = new ScriptedSidecar();
  const transport = sidecar.transport();
  return {
    client: () => createAgentClient({ transport }),
    agent: sidecar.agentId,
    turnContexts: (sessionId) => Promise.resolve(sidecar.turnContextsOf(sessionId)),
    close: () => {
      sidecar.dropConnections();
    },
  };
});

describe('the sidecar transport conforms', () => {
  for (const scenario of scenarios) {
    it(scenario.name, () => scenario.run());
  }
});
