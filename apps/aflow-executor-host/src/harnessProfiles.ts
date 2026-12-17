/**
 * Harness profiles — which coding agents this machine will run, and under what
 * widening of the standing boundary.
 *
 * A profile lives in the machine's half of the policy for the same reason the
 * execution grant does: the executable path is the thing that runs, so letting
 * the appliance name it would make "run a command" mean "run any command". The
 * server addresses a profile by id and cannot introduce one.
 *
 * A harness needs two things the default boundary refuses, and both are the
 * operator's to grant rather than the platform's to assume: read access to the
 * credential it already holds under home, and egress to whatever backs it.
 * Neither is inferred from the harness's name — a domain list written from
 * memory is a constant nobody measured, and it fails closed in a way that looks
 * like the harness is broken. Instead the boundary refuses, the refusal names
 * the host it refused, and the operator adds that host.
 */
import { z } from 'zod';

import { assertSafeEnv, EnvPolicyError } from './envPolicy.js';

/**
 * What this harness will print, so the executor knows how to read it.
 *
 * It travels with the flags rather than with the id: an event stream is a
 * property of how the CLI was started, and a profile whose arguments were
 * edited apart from this field would have its output read the wrong way with
 * no error anywhere. `text` is the default because it is what a CLI prints
 * when nobody asked for anything else.
 */
export const HarnessOutputFormatSchema = z.enum(['claude-stream-json', 'codex-jsonl', 'text']);
export type HarnessOutputFormat = z.infer<typeof HarnessOutputFormatSchema>;

export const HarnessMcpFormatSchema = z.enum(['claude-json', 'codex-toml']);
export type HarnessMcpFormat = z.infer<typeof HarnessMcpFormatSchema>;

export const HarnessProfileSchema = z.object({
  id: z.string().min(1).describe('How a run addresses this harness.'),
  /**
   * What an operator would call this harness. The id is the wire spelling and is
   * not a name, so a surface with only the id has to show `claude` where a
   * person expects `Claude Code`. Optional: a hand-written profile need not
   * carry one, and a missing name reads better than one invented from the id.
   */
  label: z.string().min(1).optional(),
  executable: z
    .string()
    .min(1)
    .describe('Absolute path, or a name resolved against PATH on this machine.'),
  /** Fixed arguments before the prompt — subcommand, flags. */
  args: z.array(z.string()).default([]),
  /** The shape of what those arguments make it print. */
  output: HarnessOutputFormatSchema.default('text'),
  /**
   * How the task text is passed. Exactly one element must be the placeholder
   * `{prompt}`, which is replaced with the task; the argv is never assembled by
   * string interpolation, so a prompt cannot become an argument.
   */
  promptArgs: z.array(z.string()).default(['{prompt}']),
  /**
   * Paths under the denied home region this harness may read — its credential
   * and its configuration. Nothing is granted by default.
   */
  authPaths: z.array(z.string()).default([]),
  /**
   * Paths outside the worktree this harness writes to run at all — its own
   * scratch area. Declared rather than assumed: a harness that sandboxes its
   * own shell needs somewhere to build that sandbox, and where it puts it is
   * the harness's business, not something this platform should know.
   */
  writePaths: z.array(z.string()).default([]),
  /**
   * How this harness is told to name a new conversation, and to pick one back
   * up. Both carry `{session}` where the conversation id goes. A harness that
   * declares neither cannot be continued — which is a fact about the harness,
   * so it is recorded here rather than assumed either way.
   */
  sessionArgs: z.array(z.string()).default([]),
  resumeArgs: z.array(z.string()).default([]),
  /**
   * How this harness is told how many turns it may take, carrying `{turns}`
   * where the number goes. Empty means the CLI has no such flag: a run asking
   * for a budget runs without one, bounded by its timeout, and its result says
   * the budget was not applied (Plan 326 D5).
   */
  turnsArgs: z.array(z.string()).default([]),
  /**
   * How this harness is told which model to run, carrying `{model}` where the
   * name goes. Empty means the CLI takes no such argument, and a run naming a
   * model is refused rather than run on whatever the harness would have chosen —
   * a comparison silently run on the wrong model answers a different question
   * than the one asked.
   */
  modelArgs: z.array(z.string()).default([]),
  /**
   * The model a run gets when it names none, spelled as the harness names it.
   * Passed through `modelArgs` exactly as a run's own model would be, so a
   * profile without them refuses every run rather than quietly running the
   * harness's default in its place. Absent means the harness's own default.
   */
  model: z.string().min(1).optional(),
  /**
   * How this harness is handed an MCP server. A run asking for a browser gets
   * it this way, as a server the executor answers; empty means the harness
   * cannot be handed one, and such a run is refused rather than run without
   * the browser it asked for. Carries the placeholder of `mcpFormat`.
   */
  mcpArgs: z.array(z.string()).default([]),
  /**
   * What `mcpArgs` hand over (Plan 326 D3). `claude-json`: the path of a JSON
   * configuration file, at `{mcpConfig}`. `codex-toml`: one configuration
   * override declaring the server inline, at `{mcpServers}` — for a harness
   * that takes no configuration file.
   */
  mcpFormat: HarnessMcpFormatSchema.default('claude-json'),
  /**
   * An environment variable that should receive a fresh, writable configuration
   * directory for the run. A harness given one keeps its state there instead of
   * under the operator's home, which means the standing denial of home survives
   * intact — nothing has to be carved out of it for the harness to work.
   */
  configDirEnv: z.string().min(1).optional(),
  /**
   * Files of the operator's own sign-in, by absolute path, copied into the
   * run's configuration directory before each turn and written back after it
   * when the harness refreshed them (Plan 326 D4). The copy is made outside
   * the boundary, as the operator, so home stays denied to the harness. Only
   * meaningful with `configDirEnv`; each lands under its own base name.
   */
  configSeed: z.array(z.string().min(1)).default([]),
  /**
   * How long a seeded file goes unwritten before its harness rewrites it on
   * the next start. Runs seeded from a file at least this old take turns, so
   * two of them never refresh the same single-use token at once. Absent means
   * runs never wait on each other.
   */
  configSeedRefreshAgeMs: z.number().int().min(1).optional(),
  /**
   * Variables the harness is started with, on the machine's word. Held to the
   * same rule as a job's own: nothing that steers the sandbox launcher, its
   * proxy or the process's loader, so a profile cannot widen the boundary it
   * runs inside.
   */
  env: z
    .record(z.string())
    .default({})
    .superRefine((env, ctx) => {
      try {
        assertSafeEnv(env);
      } catch (error) {
        if (!(error instanceof EnvPolicyError)) throw error;
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: error.message });
      }
    }),
  /** Hosts this harness may reach. Empty means the run has no egress at all. */
  allowedDomains: z.array(z.string()).default([]),
  /**
   * Ports on this machine the harness's ephemeral browser may load, on
   * loopback alone, on a run with no preview. Not how a preview is reached: a
   * run asking for one gets its own port instead (Plan 320 D19), and the
   * harness never starts a server. Set on the machine, never by a run, and
   * never one of this stack's own ports — refused at declaration and at the
   * connection.
   */
  browserLocalPorts: z.array(z.number().int().min(1).max(65_535)).default([]),
  /**
   * How to obtain the credential the harness already holds, for the case where
   * it does not hold it in a file. On macOS a signed-in coding agent typically
   * keeps its token in the Keychain, which the boundary cannot reach — reaching
   * it needs a Unix socket, and that grant is all-or-nothing, so permitting the
   * Keychain would also permit the SSH agent and the Docker socket.
   *
   * So the executor fetches it outside the boundary, as the operator, and hands
   * the harness the result through the environment. The command is the
   * operator's own, in the file that already names what runs; the platform
   * hardcodes no credential store and reads nothing it was not pointed at.
   */
  credential: z
    .object({
      /** Prints the credential on stdout. Runs unconfined, as the operator. */
      command: z.array(z.string().min(1)).min(1),
      /** Field to take when the command prints JSON — dotted, e.g. `a.b.token`. */
      jsonPath: z.string().optional(),
      /** Environment variable the harness reads the credential from. */
      env: z.string().min(1),
    })
    .optional(),
});
export type HarnessProfile = z.infer<typeof HarnessProfileSchema>;

export const PROMPT_PLACEHOLDER = '{prompt}';
export const SESSION_PLACEHOLDER = '{session}';
export const TURNS_PLACEHOLDER = '{turns}';
export const MODEL_PLACEHOLDER = '{model}';
export const MCP_CONFIG_PLACEHOLDER = '{mcpConfig}';
export const MCP_SERVERS_PLACEHOLDER = '{mcpServers}';

/** The placeholder a profile's `mcpArgs` carry, by its format. */
export function mcpPlaceholder(profile: Pick<HarnessProfile, 'mcpFormat'>): string {
  return profile.mcpFormat === 'codex-toml' ? MCP_SERVERS_PLACEHOLDER : MCP_CONFIG_PLACEHOLDER;
}

/** One stdio MCP server a run hands its harness. */
export interface HarnessMcpServer {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

/**
 * What one turn hands its harness: every server the run has — the browser,
 * the `aflow` bridge — and the one configuration file naming them all.
 */
export interface HarnessMcpConfig {
  readonly servers: readonly HarnessMcpServer[];
  readonly configPath: string;
}

/**
 * The server as one configuration override: `mcp_servers.<name>={...}`, its
 * value an inline TOML table. Every string is written as a JSON string, whose
 * escapes are TOML basic-string escapes, so a path holding a quote or a
 * backslash stays one string.
 */
export function codexMcpOverride(server: HarnessMcpServer): string {
  if (!/^[A-Za-z0-9_-]+$/.test(server.name)) {
    throw new HarnessProfileError(
      `MCP server name '${server.name}' cannot be a bare TOML key.`,
      'malformed_profile',
    );
  }
  const args = server.args.map((arg) => JSON.stringify(arg)).join(',');
  return `mcp_servers.${server.name}={command=${JSON.stringify(server.command)},args=[${args}]}`;
}

export class HarnessProfileError extends Error {
  constructor(
    message: string,
    readonly kind: 'unknown_profile' | 'malformed_profile' | 'unsupported_request',
  ) {
    super(message);
    this.name = 'HarnessProfileError';
  }
}

export function requireProfile(
  profiles: ReadonlyMap<string, HarnessProfile>,
  profileId: string,
): HarnessProfile {
  const profile = profiles.get(profileId);
  if (!profile) {
    const known = [...profiles.keys()].sort();
    throw new HarnessProfileError(
      known.length === 0
        ? `No coding harness is configured on this machine. Add one to the host policy before running '${profileId}'.`
        : `Unknown harness '${profileId}' on this machine. Configured: ${known.join(', ')}.`,
      'unknown_profile',
    );
  }
  return profile;
}

/**
 * Fill a one-slot argument template, the shape every substituted template in a
 * profile shares: the value occupies its own element, so nothing is quoted, and
 * a template with no slot or two is a profile that would silently drop or
 * duplicate the value.
 */
function fillTemplate(
  profile: HarnessProfile,
  template: readonly string[],
  field: string,
  placeholder: string,
  value: string,
): string[] {
  const slots = template.filter((arg) => arg === placeholder).length;
  if (slots !== 1) {
    throw new HarnessProfileError(
      `Harness '${profile.id}' must carry exactly one ${placeholder} in ${field}; found ${String(slots)}.`,
      'malformed_profile',
    );
  }
  return template.map((arg) => (arg === placeholder ? value : arg));
}

/** True when this harness can be told how many turns it may take. */
export function takesTurnBudget(profile: HarnessProfile): boolean {
  return profile.turnsArgs.length > 0;
}

/**
 * The turn-budget arguments for a run, or none when the run asked for no
 * budget or the harness cannot take one. Not taking one is not a refusal: the
 * run's timeout still bounds it, and the caller reports the budget as
 * unapplied.
 */
function buildTurnsArgs(profile: HarnessProfile, maxTurns: number | undefined): string[] {
  if (maxTurns === undefined || !takesTurnBudget(profile)) return [];
  return fillTemplate(profile, profile.turnsArgs, 'turnsArgs', TURNS_PLACEHOLDER, String(maxTurns));
}

/**
 * The model arguments for a run: the run's own model, else the profile's, else
 * none. Refused the same way a turn budget is: a harness that cannot be told
 * which model to run would answer on its default, and a run or profile that
 * pinned a model did so because the default was not the question.
 */
function buildModelArgs(profile: HarnessProfile, runModel: string | undefined): string[] {
  const model = runModel ?? profile.model;
  if (model === undefined) return [];
  if (profile.modelArgs.length === 0) {
    throw new HarnessProfileError(
      runModel !== undefined
        ? `Harness '${profile.id}' takes no model argument on this machine, so \`model\` cannot be ` +
            'applied. Send the task without it and the harness runs its own default.'
        : `Harness '${profile.id}' takes no model argument on this machine, so its configured ` +
            `model '${model}' cannot be applied. Clear it on this machine: ` +
            `aflow harness model ${profile.id} --clear`,
      'unsupported_request',
    );
  }
  return fillTemplate(profile, profile.modelArgs, 'modelArgs', MODEL_PLACEHOLDER, model);
}

/** The command on the machine that gives an existing harness profile its `mcpArgs`. */
export function setMcpArgsCommand(profileId: string): string {
  return `aflow harness browser ${profileId}`;
}

/**
 * Refuses a run that asks for a browser when the profile has no way to hand
 * the harness an MCP configuration. Asked before any checkout is made.
 */
export function assertTakesMcpConfig(profile: HarnessProfile): void {
  if (profile.mcpArgs.length > 0) return;
  throw new HarnessProfileError(
    `Harness '${profile.id}' has no \`mcpArgs\` on this machine, so it cannot be handed a ` +
      'browser. Send the task without `browser`, or have the operator set them on the machine: ' +
      setMcpArgsCommand(profile.id),
    'unsupported_request',
  );
}

function buildMcpArgs(profile: HarnessProfile, mcp: HarnessMcpConfig | undefined): string[] {
  if (mcp === undefined || mcp.servers.length === 0) return [];
  assertTakesMcpConfig(profile);
  // A configuration file names every server at once. An inline override
  // declares one, so each server gets its own.
  if (profile.mcpFormat !== 'codex-toml') {
    return fillTemplate(
      profile,
      profile.mcpArgs,
      'mcpArgs',
      mcpPlaceholder(profile),
      mcp.configPath,
    );
  }
  return mcp.servers.flatMap((server) =>
    fillTemplate(
      profile,
      profile.mcpArgs,
      'mcpArgs',
      mcpPlaceholder(profile),
      codexMcpOverride(server),
    ),
  );
}

/**
 * Build the harness argv. The prompt occupies its own element, so no quoting,
 * escaping or shell parsing stands between the task text and the harness.
 */
export function buildHarnessArgv(
  profile: HarnessProfile,
  prompt: string,
  sessionArgs: string[] = [],
  maxTurns?: number,
  model?: string,
  mcp?: HarnessMcpConfig,
): string[] {
  // Filled before anything else so a profile that cannot take the task at all
  // says so, rather than reporting a dial the run could simply drop.
  const promptArgs = fillTemplate(
    profile,
    profile.promptArgs,
    'promptArgs',
    PROMPT_PLACEHOLDER,
    prompt,
  );
  return [
    profile.executable,
    ...profile.args,
    ...sessionArgs,
    ...buildTurnsArgs(profile, maxTurns),
    ...buildModelArgs(profile, model),
    ...buildMcpArgs(profile, mcp),
    ...promptArgs,
  ];
}

/** Pick a dotted field out of parsed JSON, refusing anything that is not a string. */
function pluck(value: unknown, path: string): string | undefined {
  let cursor: unknown = value;
  for (const segment of path.split('.')) {
    if (typeof cursor !== 'object' || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return typeof cursor === 'string' ? cursor : undefined;
}

/**
 * The credential as the harness will receive it. Kept separate from the run so
 * the value has one short-lived home and never passes through a result, a log
 * line or a payload.
 */
export function readCredentialFromOutput(profile: HarnessProfile, stdout: string): string {
  const spec = profile.credential;
  if (!spec) {
    throw new HarnessProfileError(
      `Harness '${profile.id}' declares no credential source.`,
      'malformed_profile',
    );
  }
  if (spec.jsonPath === undefined) {
    const value = stdout.trim();
    if (value === '') {
      throw new HarnessProfileError(
        `The credential command for '${profile.id}' produced nothing.`,
        'malformed_profile',
      );
    }
    return value;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new HarnessProfileError(
      `The credential command for '${profile.id}' did not print JSON, but a jsonPath was configured.`,
      'malformed_profile',
    );
  }
  const value = pluck(parsed, spec.jsonPath);
  if (value === undefined || value === '') {
    throw new HarnessProfileError(
      `The credential command for '${profile.id}' printed JSON with no string at '${spec.jsonPath}'.`,
      'malformed_profile',
    );
  }
  return value;
}

/** True when this harness told us how to pick a conversation back up. */
export function supportsContinuation(profile: HarnessProfile): boolean {
  return profile.resumeArgs.length > 0;
}

/**
 * True when the conversation id is minted here and handed to the harness.
 * Otherwise the harness names its own conversation and reports the id in its
 * event stream (Plan 326 D2).
 */
export function mintsConversationId(profile: HarnessProfile): boolean {
  return profile.sessionArgs.length > 0;
}

/**
 * The conversation arguments for a run: naming a new one, or resuming it.
 * Substituted the same way the prompt is — the id occupies its own element, so
 * nothing has to be quoted.
 */
export function buildSessionArgs(
  profile: HarnessProfile,
  conversationId: string | undefined,
  resuming: boolean,
): string[] {
  const template = resuming ? profile.resumeArgs : profile.sessionArgs;
  if (template.length === 0) return [];
  if (conversationId === undefined) {
    throw new HarnessProfileError(
      `Harness '${profile.id}' has no conversation id to ${resuming ? 'resume' : 'name'}.`,
      'malformed_profile',
    );
  }
  return fillTemplate(
    profile,
    template,
    resuming ? 'resumeArgs' : 'sessionArgs',
    SESSION_PLACEHOLDER,
    conversationId,
  );
}
