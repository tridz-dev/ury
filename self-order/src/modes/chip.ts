import { t, type Lang } from './labels'
import type { GroupCode } from './types'

const GROUP_KEY: Record<GroupCode, string> = { DINING: 'group.dining', TAKEAWAY: 'group.takeaway' }

/** Chip text "group · detail", at most two segments. */
export function chipText(group: GroupCode, detail: string | null | undefined, lang: Lang = 'en'): string {
  const head = t(GROUP_KEY[group], lang)
  return detail ? `${head} · ${detail}` : head
}
