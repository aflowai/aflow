/**
 * `yarn channel:slack measure [--space <slug> --agent <slug>]`: runs P0 of
 * docs/dev/slack-thread-routing.md and writes the record beside the store.
 *
 * It posts one message into the operator's direct message channel, and with
 * `--agent` it starts one conversation with that agent. It exits non-zero
 * until P0 has met its exit. A record that sends §4 back to the operator
 * still meets the exit, so the command exits zero and prints that outcome.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

import { createAflowApi } from './aflowApi.js';
import { CHANNEL_SLACK_STORE_FILENAME, channelSlackDir, loadChannelSlackConfig } from './config.js';
import {
  formatRecord,
  measureThreadRouting,
  p0ExitMet,
  readStoreForMeasure,
} from './measure.js';
import { createSlackClient } from './slack.js';

export const MEASURE_RECORD_FILENAME = 'channel-slack.p0.json';

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { space: { type: 'string' }, agent: { type: 'string' } },
  });
  if ((values.space === undefined) !== (values.agent === undefined)) {
    console.error('Name --space and --agent together, or neither.');
    return 1;
  }
  const dir = channelSlackDir();
  const config = loadChannelSlackConfig(dir);
  const read = readStoreForMeasure(join(dir, CHANNEL_SLACK_STORE_FILENAME));
  if (read === undefined) {
    console.error('No Slack user is linked. Run `yarn channel:slack setup` and link one first.');
    return 1;
  }
  const record = await measureThreadRouting({
    slack: createSlackClient({
      botToken: config.SLACK_BOT_TOKEN,
      appToken: config.SLACK_APP_TOKEN,
    }),
    api: createAflowApi({
      apiUrl: config.AFLOW_API_URL,
      apiKey: config.AFLOW_API_KEY,
      fetchImpl: fetch,
    }),
    slackUserId: read.slackUserId,
    ...(read.operatorMessage === undefined ? {} : { operatorMessage: read.operatorMessage }),
    ...(values.space === undefined || values.agent === undefined
      ? {}
      : { agent: { spaceSlug: values.space, agentSlug: values.agent } }),
    now: () => new Date(),
    sleep: (ms) => sleep(ms),
    agentWaitMs: 5 * 60_000,
    pollMs: 2_000,
  });
  const path = join(dir, MEASURE_RECORD_FILENAME);
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  console.log(`${formatRecord(record)}\nThe record is in ${path}.`);
  return p0ExitMet(record) ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(
      `P0 measurement failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  },
);
