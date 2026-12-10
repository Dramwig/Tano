export interface UpdateStatus {
  currentVersion: string;
  channel?: string;
  configured: boolean;
  reason: string | null;
  /** Native distribution identity chooses the manual download channel. */
  downloadUrl?: string;
  manual?: boolean;
}
export interface UpdateCandidate {
  id: string;
  version: string;
  notes: string;
  /** A Local announcement opens a release page and cannot be installed here. */
  manualUrl?: string | null;
  /** Native channels such as Microsoft Store may stage the package silently during check. */
  ready?: boolean;
}
export interface UpdateProgress {
  downloaded: number;
  total?: number;
  /** 0..1 completion when the channel reports progress without byte counts (Microsoft Store). */
  ratio?: number;
}
export type UpdatePhase =
  'idle' | 'checking' | 'available' | 'current' | 'downloading' | 'ready' | 'installing';
export interface UpdateHost {
  status(): Promise<UpdateStatus>;
  check(): Promise<UpdateCandidate | null>;
  download(id: string, progress: (value: UpdateProgress) => void): Promise<void>;
  install(id: string): Promise<void>;
  flush(): Promise<boolean>;
  disconnect(): Promise<void>;
  openRelease?(url: string): Promise<void>;
}

/** Owns the save/install order independently of the view and native updater. */
export class UpdateController {
  status?: UpdateStatus;
  candidate?: UpdateCandidate;
  phase: UpdatePhase = 'idle';
  error = '';
  progress: UpdateProgress = { downloaded: 0 };
  private loadingStatus = false;
  private epoch = 0;
  constructor(
    private host: UpdateHost,
    private changed: () => void,
  ) {}
  get busy() {
    return this.loadingStatus || ['checking', 'downloading', 'installing'].includes(this.phase);
  }
  reset() {
    this.epoch += 1;
    this.status = undefined;
    this.candidate = undefined;
    this.phase = 'idle';
    this.error = '';
    this.progress = { downloaded: 0 };
    this.loadingStatus = false;
    this.changed();
  }
  async initialize() {
    if (this.status || this.busy) return;
    await this.check();
  }
  async check() {
    if (this.busy) return;
    const currentEpoch = this.epoch;
    // A failed status IPC must remain retryable from the About panel.
    if (!this.status) {
      this.loadingStatus = true;
      this.error = '';
      this.changed();
      try {
        const status = await this.host.status();
        if (currentEpoch !== this.epoch) return;
        this.status = status;
      } catch (error) {
        if (currentEpoch !== this.epoch) return;
        this.error = String(error);
        return;
      } finally {
        if (currentEpoch === this.epoch) {
          this.loadingStatus = false;
          this.changed();
        }
      }
    }
    if (!this.status.configured && !this.status.manual) return;
    this.phase = 'checking';
    this.error = '';
    this.candidate = undefined;
    this.changed();
    try {
      const candidate = (await this.host.check()) ?? undefined;
      if (currentEpoch !== this.epoch) return;
      this.candidate = candidate;
      this.phase = this.candidate ? (this.candidate.ready ? 'ready' : 'available') : 'current';
    } catch (error) {
      if (currentEpoch !== this.epoch) return;
      this.phase = 'idle';
      this.error = String(error);
    }
    this.changed();
  }
  async download() {
    if (this.phase !== 'available' || !this.candidate) return;
    if (this.status?.manual || this.candidate.manualUrl) {
      this.error = '';
      try {
        const url = this.candidate.manualUrl;
        if (!url || !/^https:\/\/github\.com\/Dramwig\/Tano\/releases\/tag\/core-v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(url) || !this.host.openRelease)
          throw new Error('Local 发行版链接无效');
        await this.host.openRelease(url);
      } catch (error) { this.error = String(error); }
      this.changed();
      return;
    }
    this.phase = 'downloading';
    this.error = '';
    this.progress = { downloaded: 0 };
    this.changed();
    try {
      await this.host.download(this.candidate.id, (value) => {
        this.progress = value;
        this.changed();
      });
      this.phase = 'ready';
    } catch (error) {
      this.phase = 'available';
      this.error = String(error);
    }
    this.changed();
  }
  async install() {
    if (this.phase !== 'ready' || !this.candidate || this.status?.manual || this.candidate.manualUrl) return;
    this.phase = 'installing';
    this.error = '';
    this.changed();
    let installing = false;
    try {
      if (!(await this.host.flush())) throw new Error('还有未保存内容或冲突，请先保存或另存副本。');
      // The host disconnect hook finishes any active external editing session.
      await this.host.disconnect();
      // Capture any materialization that finished while suspending collaboration.
      if (!(await this.host.flush())) throw new Error('保存未完成，已取消安装。请处理后重试。');
      installing = true;
      await this.host.install(this.candidate.id);
    } catch (error) {
      this.error = `${String(error)}${installing ? '。请重新检查更新后重试安装；文件同步可在连接面板重连。' : ''}`;
      this.phase = installing ? 'idle' : 'ready';
      if (installing) this.candidate = undefined;
    }
    this.changed();
  }
}
