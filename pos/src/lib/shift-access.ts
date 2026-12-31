// Who may close whose shift. The server decides; this keeps the screen in step with it.
import { getActiveDirection, getActiveLanguage } from '../i18n';

const SUPERVISOR_ROLES = ['URY Manager', 'System Manager'];

export const canCloseOthersShifts = (user: { name: string; roles?: string[] | null }): boolean =>
  user.name === 'Administrator' || Boolean(user.roles?.some((role) => SUPERVISOR_ROLES.includes(role)));

const parseStart = (value: string) => new Date(value.replace(' ', 'T'));

/** A shift's start: the time if it began today, with the date otherwise, in the screen's language. */
export function formatShiftStart(value: string): string {
  const date = parseStart(value);
  if (Number.isNaN(date.getTime())) return value;
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  const text =
    date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString(getActiveLanguage(), time)
      : date.toLocaleDateString(getActiveLanguage(), { month: 'short', day: 'numeric', ...time });
  // Isolated (as <bdi> would), so it keeps its own order inside an Arabic sentence.
  return getActiveDirection() === 'rtl' ? `\u2068${text}\u2069` : text;
}

/** How long a shift has been open, in whole minutes; null if the clocks disagree. */
export function shiftAgeMinutes(value: string): number | null {
  const minutes = Math.floor((Date.now() - parseStart(value).getTime()) / 60000);
  return minutes >= 0 ? minutes : null;
}
