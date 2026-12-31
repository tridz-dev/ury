import { call } from '@ury/core';

export interface WorkingBranches {
  /** The branches whose staff list names the user. */
  branches: string[];
  /** The one the server uses for this sign-in. */
  branch: string | null;
  /** False while the server only took the first one. */
  chosen: boolean;
}

export async function getWorkingBranches(): Promise<WorkingBranches> {
  const { message } = await call.get<{ message: WorkingBranches }>('ury.ury_pos.api.get_working_branches');
  return message;
}

export async function setWorkingBranch(branch: string): Promise<WorkingBranches> {
  const { message } = await call.post<{ message: WorkingBranches }>('ury.ury_pos.api.set_working_branch', { branch });
  return message;
}
