// Who may close whose shift. The server decides; this keeps the screen in step with it.
const SUPERVISOR_ROLES = ['URY Manager', 'System Manager'];

export const canCloseOthersShifts = (user: { name: string; roles?: string[] | null }): boolean =>
  user.name === 'Administrator' || Boolean(user.roles?.some((role) => SUPERVISOR_ROLES.includes(role)));

const parseStart = (value: string) => new Date(value.replace(' ', 'T'));

/** A shift's start: the time if it began today, with the date otherwise. */
export function formatShiftStart(value: string): string {
  const date = parseStart(value);
  if (Number.isNaN(date.getTime())) return value;
  if (date.toDateString() === new Date().toDateString()) {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** How long a shift has been open, in whole minutes; null if the clocks disagree. */
export function shiftAgeMinutes(value: string): number | null {
  const minutes = Math.floor((Date.now() - parseStart(value).getTime()) / 60000);
  return minutes >= 0 ? minutes : null;
}
