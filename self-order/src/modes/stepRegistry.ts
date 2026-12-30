// Client step registry: a mode's ui_step key resolves to a registered step.
// STEP_MANIFEST is the shipped manifest the server checks ui_step against (9.6 rule 4).
export interface ModeStep {
  key: string
  title_key?: string
}

export const STEP_MANIFEST = ['table.confirm', 'counter.number', 'pickup.time', 'delivery.address'] as const

const registry = new Map<string, ModeStep>()

export function registerModeStep(step: ModeStep): void {
  if (!step.key) throw new Error('registerModeStep: key required')
  registry.set(step.key, step)
}

export function getModeStep(key: string | null | undefined): ModeStep | null {
  if (!key) return null
  return registry.get(key) ?? null
}

export function registeredStepKeys(): string[] {
  return [...registry.keys()].sort()
}

export function resetModeSteps(): void {
  registry.clear()
}

for (const key of STEP_MANIFEST) registerModeStep({ key })
