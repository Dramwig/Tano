import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface LiveBridgeFileInfo {
  version: number;
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

export interface LiveBridgeAttachment {
  name: string;
  mime: string;
  data: string;
}

export interface LiveBridgeRpcResponse {
  ok: boolean;
  data?: unknown;
  attachments?: LiveBridgeAttachment[];
  error?: string;
  code?: string;
}

export class LiveBridgeClient {
  constructor(
    private readonly dataDir: string,
    private readonly workspaceId: string,
    private readonly access: 'read' | 'review' | 'write',
  ) {}

  private readInfo(): LiveBridgeFileInfo {
    const filePath = join(this.dataDir, 'live-bridge.json');
    let raw: string;
    try {
      raw = readFileSync(filePath, 'utf8');
    } catch {
      throw new Error('Tano 桌面端未运行或未启动本机活体桥接（未找到 live-bridge.json）');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('live-bridge.json 格式损坏');
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as LiveBridgeFileInfo).port !== 'number' ||
      typeof (parsed as LiveBridgeFileInfo).token !== 'string' ||
      !(parsed as LiveBridgeFileInfo).token
    ) {
      throw new Error('live-bridge.json 缺少有效的端口或令牌');
    }
    return parsed as LiveBridgeFileInfo;
  }

  async call(
    method: string,
    params: Record<string, unknown>,
    clientName: string,
    timeoutMs = 45_000,
  ): Promise<LiveBridgeRpcResponse> {
    const info = this.readInfo();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`http://127.0.0.1:${info.port}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${info.token}`,
        },
        body: JSON.stringify({
          method,
          params,
          workspaceId: this.workspaceId,
          clientName,
          access: this.access,
        }),
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed: LiveBridgeRpcResponse;
      try {
        parsed = JSON.parse(text) as LiveBridgeRpcResponse;
      } catch {
        throw new Error(`活体桥接返回了无效响应（HTTP ${response.status}）`);
      }
      if (!response.ok || !parsed.ok) {
        throw new Error(parsed.error || `活体桥接请求失败（HTTP ${response.status}）`);
      }
      return parsed;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`活体桥接调用 ${method} 超时`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
