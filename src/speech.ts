import { api } from "./api";

interface SpeechCallbacks {
  onStart: (text: string) => void;
  onIdle: () => void;
  onError: (message: string) => void;
}

export class SpeechQueue {
  private queue: string[] = [];
  private audio: HTMLAudioElement | null = null;
  private objectUrl: string | null = null;
  private cancelPlayback: (() => void) | null = null;
  private draining = false;
  private stopped = false;
  private generation = 0;
  private paused = false;
  private resumeWaiters: (() => void)[] = [];

  constructor(private callbacks: SpeechCallbacks) {}

  get pendingCount(): number {
    return this.queue.length + (this.draining ? 1 : 0);
  }

  /** 唱歌期间挂起 TTS：当前句播完后不再取下一条，解除暂停后从队列继续 */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      const waiters = this.resumeWaiters.splice(0);
      waiters.forEach((resolve) => resolve());
    }
  }

  enqueue(text: string): void {
    this.stopped = false;
    if (this.queue.length >= 10) this.queue.shift();
    this.queue.push(text);
    if (!this.draining) {
      const generation = ++this.generation;
      void this.drain(generation);
    }
  }

  stop(): void {
    this.generation += 1;
    this.stopped = true;
    this.queue = [];
    this.cancelPlayback?.();
    this.cancelPlayback = null;
    this.audio?.pause();
    this.audio = null;
    this.revokeObjectUrl();
    this.draining = false;
    const waiters = this.resumeWaiters.splice(0);
    waiters.forEach((resolve) => resolve());
    this.callbacks.onIdle();
  }

  private async drain(generation: number): Promise<void> {
    this.draining = true;

    while (
      this.queue.length > 0 &&
      !this.stopped &&
      generation === this.generation
    ) {
      if (this.paused) {
        await new Promise<void>((resolve) => this.resumeWaiters.push(resolve));
        continue;
      }
      const text = this.queue.shift();
      if (!text) continue;
      this.callbacks.onStart(text);
      try {
        const result = await api.speakText(text);
        if (this.stopped || generation !== this.generation) break;
        await this.play(result.audioBase64, result.mimeType);
      } catch (error) {
        if (!this.stopped && generation === this.generation) {
          this.callbacks.onError(error instanceof Error ? error.message : String(error));
        }
      }
    }

    if (generation === this.generation) {
      this.draining = false;
      this.callbacks.onIdle();
    }
  }

  private async play(audioBase64: string, mimeType: string): Promise<void> {
    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    this.objectUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    const audio = new Audio(this.objectUrl);
    this.audio = audio;

    try {
      await new Promise<void>((resolve, reject) => {
        this.cancelPlayback = resolve;
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error("浏览器无法播放合成音频"));
        void audio.play().catch(reject);
      });
    } finally {
      this.cancelPlayback = null;
      this.audio = null;
      this.revokeObjectUrl();
    }
  }

  private revokeObjectUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
