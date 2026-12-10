import type { SkillDiagnostic } from '@aflow/schemas';

export function renderSkillDiagnostics(diagnostics: readonly SkillDiagnostic[]): string {
  return diagnostics.map((d) => `[${d.code}] ${d.detail}`).join('\n');
}
