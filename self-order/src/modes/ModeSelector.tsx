import { useEffect, useState } from 'react'
import { dir, reasonLabel, t, type Lang } from './labels'
import { initialView, isReachable, selectGroup, selectMode, type SelectorView } from './selector'
import { getModeStep, type ModeStep } from './stepRegistry'
import type { ModesResponse, PublicEntry } from './types'

export interface ModeSelectorProps {
  modes: ModesResponse
  lang?: Lang
  onSelect: (mode: PublicEntry, step: ModeStep | null) => void
  onProof?: (mode: PublicEntry) => void
}

export function ModeSelector({ modes, lang = 'en', onSelect, onProof }: ModeSelectorProps) {
  const [view, setView] = useState<SelectorView>(() => initialView(modes))
  useEffect(() => {
    if (view.level === 'done') onSelect(view.mode, getModeStep(view.mode.ui_step))
    if (view.level === 'proof') onProof?.(view.mode)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  const go = setView

  return (
    <section dir={dir(lang)} lang={lang} aria-live="polite" data-testid="mode-selector" data-level={view.level}>
      <h2>{t('selector.title', lang)}</h2>
      {view.level === 'empty' && <p>{t('selector.empty', lang)}</p>}
      {view.level === 'groups' &&
        view.groups.map((g) => (
          <button key={g.code} type="button" onClick={() => go(selectGroup(modes, g.code))}>
            {t(g.label_key, lang)}
          </button>
        ))}
      {view.level === 'modes' && (
        <>
          {view.modes.map((m) => (
            <button
              key={m.code}
              type="button"
              disabled={!isReachable(m)}
              onClick={() => go(selectMode(modes, view.group.code, m.code))}
            >
              {t(m.label_key, lang)}
              {!isReachable(m) && <small> {reasonLabel(m.reason, lang)}</small>}
            </button>
          ))}
          {view.canGoBack && (
            <button type="button" onClick={() => go(initialView(modes))}>
              {t('selector.back', lang)}
            </button>
          )}
        </>
      )}
      {view.level === 'proof' && view.mode.proof_step && (
        <>
          <p>{t(`proof.${view.mode.proof_step}`, lang)}</p>
          <button type="button" onClick={() => go(initialView(modes))}>
            {t('selector.back', lang)}
          </button>
        </>
      )}
      {view.level === 'done' && (
        <p>
          <bdi>{t(view.group.label_key, lang)}</bdi> · <bdi>{t(view.mode.label_key, lang)}</bdi>
        </p>
      )}
    </section>
  )
}
