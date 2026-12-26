/** Short two-tone chime via Web Audio; silently does nothing where audio is unavailable. */
export function playChime(): void {
  try {
    const Ctx =
      (globalThis as { AudioContext?: typeof AudioContext }).AudioContext ??
      (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    ;[880, 660].forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      gain.gain.value = 0.2
      osc.connect(gain)
      gain.connect(ctx.destination)
      const start = ctx.currentTime + i * 0.35
      osc.start(start)
      osc.stop(start + 0.3)
    })
  } catch {
    // Audio is best effort; the board still highlights the number.
  }
}
