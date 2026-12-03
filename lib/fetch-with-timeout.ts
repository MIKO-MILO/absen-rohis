export class FetchTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(
      `Koneksi timeout setelah ${Math.round(timeoutMs / 1000)} detik. Periksa status absensi Anda di halaman utama sebelum mencoba lagi.`
    )
    this.name = "FetchTimeoutError"
  }
}

export class NetworkOfflineError extends Error {
  constructor() {
    super("Tidak ada koneksi internet. Periksa Wi-Fi atau data seluler Anda lalu coba lagi.")
    this.name = "NetworkOfflineError"
  }
}

/**
 * Wrapper around `fetch` that enforces an AbortController timeout and
 * provides clear offline/timeout errors for unstable school networks.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 12000
): Promise<Response> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new NetworkOfflineError()
  }

  const controller = new AbortController()
  const externalSignal = init.signal

  const onExternalAbort = () => controller.abort(externalSignal?.reason)
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason)
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true })
    }
  }

  const timer = setTimeout(() => controller.abort(new FetchTimeoutError(timeoutMs)), timeoutMs)

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    })
  } catch (err) {
    if (controller.signal.aborted && controller.signal.reason instanceof FetchTimeoutError) {
      throw controller.signal.reason
    }
    if (err instanceof Error && err.name === "AbortError") {
      throw new FetchTimeoutError(timeoutMs)
    }
    throw err
  } finally {
    clearTimeout(timer)
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort)
    }
  }
}
