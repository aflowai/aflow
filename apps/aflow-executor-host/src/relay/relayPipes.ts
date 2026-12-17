/**
 * The relay transport a harness's MCP servers share (Plan 320 D11, Plan 328
 * D1): the stdio relay script, its pair of named pipes for each turn, the
 * bounded reading of what the sandbox writes into them, and the one MCP
 * configuration a turn hands its harness.
 *
 * Each server — the browser, the `aflow` bridge — gets a pipe pair of its own.
 * A line written to a FIFO goes to whichever reader takes it first, so two
 * relays reading one response pipe would take each other's answers, and two
 * writers on one request pipe can interleave a line longer than `PIPE_BUF`.
 *
 * The pipes sit in a directory the run already writes, so nothing here widens
 * the sandbox. This is the one module the one-spawn-path guard admits for
 * `mkfifo`, which Node has no call for; it runs nothing else.
 */
import { execFile } from 'node:child_process';
import { constants, openSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { HarnessMcpConfig, HarnessMcpServer } from '../harnessProfiles.js';

/** The relay script, copied into a run's scratch for each server that serves it. */
export const RELAY_SOURCE = fileURLToPath(new URL('../browser/harnessRelay.mjs', import.meta.url));

/**
 * The longest request line a turn's relay may send. Typed text and evaluated
 * expressions are the large arguments, and none comes near this.
 */
export const MAX_REQUEST_LINE_BYTES = 1024 * 1024;

/** Calls one turn may have performing at once; the host executor is shared, so the rest wait their turn. */
export const MAX_CALLS_IN_FLIGHT_PER_TURN = 4;
/** Calls one turn may have waiting behind those; one past it is answered at once and not kept. */
export const MAX_CALLS_WAITING_PER_TURN = 4 * MAX_CALLS_IN_FLIGHT_PER_TURN;

const makeFifo = promisify(execFile);

/** One turn's pipes for one server, open on the executor's side. */
export interface RelayPipePair {
  /** What the relay writes: one JSON request per line. Untrusted. */
  readonly requests: Socket;
  /** What the executor writes back: one JSON answer per line. */
  readonly responses: Socket;
  destroy(): void;
}

/**
 * Makes a request pipe and a response pipe and opens both. Opened for reading
 * and writing both, so neither open waits for the relay and the request pipe
 * never reads as ended while the turn lasts.
 */
export async function openRelayPipePair(
  requestPath: string,
  responsePath: string,
): Promise<RelayPipePair> {
  await makeFifo('mkfifo', ['-m', '600', requestPath, responsePath]);
  const requests = new Socket({
    fd: openSync(requestPath, constants.O_RDWR | constants.O_NONBLOCK),
    readable: true,
    writable: false,
  });
  const responses = new Socket({
    fd: openSync(responsePath, constants.O_RDWR | constants.O_NONBLOCK),
    readable: false,
    writable: true,
  });
  requests.on('error', () => undefined);
  responses.on('error', () => undefined);
  return {
    requests,
    responses,
    destroy: () => {
      requests.destroy();
      responses.destroy();
    },
  };
}

/**
 * Reads a request pipe a line at a time, bounding each line. The request pipe
 * is writable from inside the sandbox, so what arrives on it is bounded here
 * rather than trusted to be the relay's. A line past the cap calls
 * `onOverflow` and reads nothing more.
 */
export function readBoundedLines(
  socket: Socket,
  options: {
    readonly maxBytes?: number;
    readonly ended: () => boolean;
    readonly onLine: (line: string) => void;
    readonly onOverflow: () => void;
  },
): void {
  const maxBytes = options.maxBytes ?? MAX_REQUEST_LINE_BYTES;
  let partial: Buffer[] = [];
  let partialBytes = 0;
  socket.on('data', (chunk: Buffer) => {
    let rest = chunk;
    while (!options.ended()) {
      const newline = rest.indexOf(0x0a);
      const segment = newline === -1 ? rest : rest.subarray(0, newline);
      if (partialBytes + segment.length > maxBytes) {
        partial = [];
        options.onOverflow();
        return;
      }
      if (newline === -1) {
        partial.push(segment);
        partialBytes += segment.length;
        return;
      }
      const line = Buffer.concat([...partial, segment]).toString('utf8');
      partial = [];
      partialBytes = 0;
      rest = rest.subarray(newline + 1);
      options.onLine(line);
    }
  });
}

/** The arguments a relay is started with, by the harness, for one server and turn. */
export function relayArgs(args: {
  readonly relayPath: string;
  readonly toolsPath: string;
  readonly requestPath: string;
  readonly responsePath: string;
  /** What the relay calls itself in its MCP handshake. */
  readonly serverName: string;
  /** What a call answers once its run has ended. */
  readonly endedText: string;
}): string[] {
  return [
    args.relayPath,
    args.toolsPath,
    args.requestPath,
    args.responsePath,
    args.serverName,
    args.endedText,
  ];
}

/** One stdio server as the harness is handed it: the relay, started with its arguments. */
export function relayServer(name: string, args: readonly string[]): HarnessMcpServer {
  return { name, command: process.execPath, args };
}

/**
 * Writes the one MCP configuration a turn hands its harness, naming every
 * server the run has. A harness loads one configuration, so a run with a
 * browser and a bridge names both in it.
 */
export async function writeTurnMcpConfig(
  configPath: string,
  servers: readonly HarnessMcpServer[],
): Promise<void> {
  await writeFile(
    configPath,
    JSON.stringify({
      mcpServers: Object.fromEntries(
        servers.map((server) => [
          server.name,
          { type: 'stdio', command: server.command, args: [...server.args] },
        ]),
      ),
    }),
    { mode: 0o600 },
  );
}

/**
 * The configurations a run's turns hand their harness, one file per turn under
 * the run's scratch. A turn with no server gets none. `remove` takes a turn's
 * file away once the turn has ended.
 */
export function turnMcpConfigs(scratchDir: string): {
  write(
    servers: ReadonlyArray<HarnessMcpServer | undefined>,
  ): Promise<HarnessMcpConfig | undefined>;
  remove(config: HarnessMcpConfig | undefined): Promise<void>;
} {
  let written = 0;
  return {
    write: async (maybeServers) => {
      const servers = maybeServers.filter((server) => server !== undefined);
      if (servers.length === 0) return undefined;
      written += 1;
      const configDir = join(scratchDir, 'mcp-config');
      await mkdir(configDir, { recursive: true, mode: 0o700 });
      const configPath = join(configDir, `turn-${String(written)}.json`);
      await writeTurnMcpConfig(configPath, servers);
      return { servers, configPath };
    },
    remove: async (config) => {
      if (config !== undefined) await rm(config.configPath, { force: true });
    },
  };
}
