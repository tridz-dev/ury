// Who may close whose shift. The server decides; this keeps the screen in step with it.
const SUPERVISOR_ROLES = ['URY Manager', 'System Manager'];

export const canCloseOthersShifts = (user: { name: string; roles?: string[] | null }): boolean =>
  user.name === 'Administrator' || Boolean(user.roles?.some((role) => SUPERVISOR_ROLES.includes(role)));

/** A shift's start as the Sessions list and the closing dialog both show it. */
export function formatShiftStart(value: string): string {
  const date = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
