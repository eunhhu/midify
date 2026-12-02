export interface LyricLine {
  time: number
  text: string
}

/** LRC "[mm:ss.xx] 가사" → 시간순 줄. 한 줄에 타임스탬프가 여러 개여도 처리. */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = []
  const tag = /\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g
  for (const raw of lrc.split(/\r?\n/)) {
    const times: number[] = []
    let m: RegExpExecArray | null
    tag.lastIndex = 0
    let last = 0
    while ((m = tag.exec(raw))) {
      times.push(Number(m[1]) * 60 + Number(m[2]))
      last = tag.lastIndex
    }
    if (times.length === 0) continue
    const text = raw.slice(last).trim()
    for (const time of times) out.push({ time, text })
  }
  return out.sort((a, b) => a.time - b.time)
}

export function activeLine(lines: LyricLine[], t: number): number {
  let idx = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.time <= t + 0.15) idx = i
    else break
  }
  return idx
}
