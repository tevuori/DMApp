export class CopilotScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private firstAt: number | null = null
  private active: AbortController | null = null
  private pending = false
  private urgent = false
  private disposed = false
  private failures = 0
  constructor(private readonly work: (signal: AbortSignal) => Promise<void>, private readonly onError: (error: unknown) => void) {}

  enqueue(urgent = false): void {
    if (this.disposed) return
    this.pending = true
    this.urgent ||= urgent
    if (this.active) return
    if (this.firstAt === null) this.firstAt = Date.now()
    if (this.timer) clearTimeout(this.timer)
    const delay = this.urgent ? 0 : Math.min(500, Math.max(0, 1800 - (Date.now() - this.firstAt)))
    this.timer = setTimeout(() => void this.run(), delay)
  }

  private async run(): Promise<void> {
    this.timer = null
    if (this.disposed || this.active || !this.pending) return
    this.pending = false
    this.urgent = false
    this.firstAt = null
    const controller = new AbortController()
    this.active = controller
    try {
      await this.work(controller.signal)
      this.failures = 0
    } catch (error) {
      if (!controller.signal.aborted) {
        this.onError(error)
        this.failures++
        if (this.failures <= 2) this.pending = true
      }
    } finally {
      this.active = null
      if (this.pending && !this.disposed) {
        this.timer = setTimeout(() => void this.run(), this.failures ? Math.min(15000, 1500 * 2 ** this.failures) : 100)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.active?.abort(new Error('Kontext kopilota se změnil.'))
    this.pending = false
  }
}
