/**
 * The request shape of an inline agent, which `POST /v1/sessions` takes as
 * `agentConfig` and `buildInlineAgentDefinition` turns into a definition.
 */
import { z } from 'zod';
import { HarnessIntegrationDeclarationSchema } from '@aflow/schemas';

/**
 * Inline agent config: allows running an ad-hoc agent without pre-registering it.
 * The server passes it through the control plane without persisting it.
 */
const InlineAgentStepSchema = z.object({
  stepId: z.string().min(1).max(128),
  type: z.string().min(1).max(64),
  operation: z.string().min(1).max(128),
  config: z.record(z.unknown()).optional(),
  outputMapping: z.record(z.string()).optional(),
  name: z.string().max(255).optional(),
  description: z.string().max(2000).optional(),
  onSuccess: z
    .object({
      next: z.array(
        z.object({
          stepId: z.string(),
          priority: z.number().default(1),
          when: z.string().optional(),
        }),
      ),
    })
    .optional(),
  onFailure: z
    .object({
      next: z.array(
        z.object({
          stepId: z.string(),
          priority: z.number().default(1),
          when: z.string().optional(),
        }),
      ),
    })
    .optional(),
});

export const InlineAgentConfigSchema = z.object({
  /** Optional name for the inline agent (defaults to "inline-flow") */
  name: z.string().max(255).optional(),
  /** Start step ID (defaults to first step) */
  startStepId: z.string().optional(),
  /** Steps to execute (at least one required) */
  steps: z.array(InlineAgentStepSchema).min(1),
  /** The integrations a host.harness.run step of these steps may grant (`AgentDefinitionSchema.harnessIntegrations`) */
  harnessIntegrations: z.array(HarnessIntegrationDeclarationSchema).optional(),
});
