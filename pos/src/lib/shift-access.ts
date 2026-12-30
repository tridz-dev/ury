// Who may close whose shift. The server decides; this keeps the screen in step with it.
const SUPERVISOR_ROLES = ['URY Manager', 'System Manager'];

export const canCloseOthersShifts = (user: { name: string; roles?: string[] | null }): boolean =>
  user.name === 'Administrator' || Boolean(user.roles?.some((role) => SUPERVISOR_ROLES.includes(role)));
