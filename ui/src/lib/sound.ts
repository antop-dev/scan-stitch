let ctx: AudioContext | null = null

/** 스캔/합치기 완료 알림음(딩-동). 음원 파일 없이 Web Audio 로 만든다. 소리를 못 내도 작업에는 영향이 없도록 오류는 무시한다 */
export async function playDone() {
  try {
    ctx ??= new AudioContext()
    if (ctx.state !== 'running') await ctx.resume()
    const start = ctx.currentTime + 0.03
    for (const [freq, delay] of [[880, 0], [1318.5, 0.15]]) {
      const t = start + delay
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime(0.25, t + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.5)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t)
      osc.stop(t + 0.5)
    }
  } catch {
    /* 오디오 장치가 없는 환경 등 */
  }
}
