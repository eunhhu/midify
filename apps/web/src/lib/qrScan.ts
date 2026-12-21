/**
 * 카메라로 QR 읽기 (PC 로그인 승인). BarcodeDetector가 있으면(안드로이드 크롬) 그걸로,
 * 없으면(아이폰 사파리) jsQR을 그때 불러서 화면을 몇 번씩 떠서 읽는다
 */
type Detector = { detect: (src: HTMLVideoElement) => Promise<{ rawValue: string }[]> }
type DetectorClass = { new (o: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> }

export const canScan = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

/**
 * 카메라를 켜서 video에 비추고 읽는다. onText가 true를 돌려주면(쓸 만한 글) 멈춘다.
 * 돌려받은 함수로 언제든 끈다. 카메라 권한을 거절하면 던진다
 */
export async function startScan(video: HTMLVideoElement, onText: (text: string) => boolean): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
  let stopped = false
  const stop = () => {
    stopped = true
    for (const t of stream.getTracks()) t.stop()
    video.srcObject = null
  }
  try {
    video.muted = true
    video.setAttribute('playsinline', '')
    video.srcObject = stream
    await video.play()

    let detect: () => Promise<string | null>
    const D = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector
    const formats = D ? await D.getSupportedFormats?.().catch(() => [] as string[]) : []
    if (D && formats?.includes('qr_code')) {
      const d = new D({ formats: ['qr_code'] })
      detect = async () => (await d.detect(video))[0]?.rawValue ?? null
    } else {
      const { default: jsQR } = await import('jsqr')
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      detect = async () => {
        const w = video.videoWidth
        const h = video.videoHeight
        if (!w || !h) return null
        // 크게 뜰 필요 없다: 긴 쪽 640px면 화면 가득한 QR은 충분히 읽힌다
        const k = Math.min(1, 640 / Math.max(w, h))
        canvas.width = Math.round(w * k)
        canvas.height = Math.round(h * k)
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
        return jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data ?? null
      }
    }

    void (async () => {
      while (!stopped) {
        try {
          const text = await detect()
          if (text && !stopped && onText(text)) return stop()
        } catch {}
        await new Promise((r) => setTimeout(r, 180))
      }
    })()
  } catch (e) {
    stop()
    throw e
  }
  return stop
}
