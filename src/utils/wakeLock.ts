export class ScreenWakeLock {
  private sentinel: WakeLockSentinel | null = null;
  private active = false;

  private onVisibilityChange = (): void => {
    if (this.active && document.visibilityState === 'visible') {
      void this.acquire();
    }
  };

  async enable(): Promise<void> {
    if (this.active) return;
    this.active = true;
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    await this.acquire();
  }

  private async acquire(): Promise<void> {
    if (!this.active || this.sentinel) return;
    try {
      if ('wakeLock' in navigator && navigator.wakeLock) {
        this.sentinel = await navigator.wakeLock.request('screen');
        this.sentinel.addEventListener('release', () => {
          this.sentinel = null;
        });
      }
    } catch {
      // Wake Lock can be rejected on low battery or unsupported browsers; fail silently.
    }
  }

  release(): void {
    this.active = false;
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    if (this.sentinel) {
      void this.sentinel.release().catch(() => {});
      this.sentinel = null;
    }
  }
}
