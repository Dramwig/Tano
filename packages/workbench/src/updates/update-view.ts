import { t } from '../i18n/i18n';
import type { UpdateCandidate, UpdatePhase, UpdateProgress, UpdateStatus } from './controller';

/**
 * Server-side compatibility verdict supplied by a product host (for example a
 * cloud service). The About page merges it with the native updater so the user
 * sees one status and one next step instead of two competing panels.
 */
export interface UpdateAdvisory {
  status: 'supported' | 'recommended' | 'deprecated' | 'blocked';
  /** The connected server is older than this client; only an administrator can fix it. */
  serverOutdated?: boolean;
  latestVersion?: string;
  minimumVersion?: string;
  deprecatedAfter?: string;
  reason?: string;
  releaseNotesUrl?: string;
}
export interface UpdateAdvisorySource {
  readonly current: UpdateAdvisory | undefined;
  check(): unknown;
}

export interface UpdaterState {
  phase: UpdatePhase;
  status?: UpdateStatus;
  candidate?: UpdateCandidate;
  progress: UpdateProgress;
  error: string;
  busy: boolean;
}

export type UpdateTone = 'ok' | 'info' | 'warn' | 'danger' | 'neutral';
export type UpdateActionKind = 'check' | 'download' | 'install' | 'open-release' | 'open-downloads';
export interface UpdateAction {
  kind: UpdateActionKind;
  label: string;
  primary?: boolean;
}
export interface UpdateView {
  tone: UpdateTone;
  busy: boolean;
  title: string;
  detail: string;
  /** Present while downloading; `value` is omitted when the size is unknown. */
  progress?: { value?: number; text: string };
  /** At most two actions; the first one is the recommended next step. */
  actions: UpdateAction[];
  notice?: { tone: 'warn' | 'danger'; text: string };
  /** Version that the user can move to, when known. */
  nextVersion?: string;
  store: boolean;
}

export function newerVersion(candidate: string | undefined, current: string): string | undefined {
  if (!candidate) return undefined;
  const parse = (value: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(value)?.slice(1).map(Number);
  const next = parse(candidate), now = parse(current);
  if (!next) return undefined;
  if (!now) return candidate;
  for (let i = 0; i < 3; i++) if (next[i] !== now[i]) return next[i]! > now[i]! ? candidate : undefined;
  return undefined;
}

/** Whether a host advisory alone is worth showing (web and mobile have no native updater). */
export function advisoryNeedsAttention(advisory: UpdateAdvisory | undefined) {
  return !!advisory && (advisory.status !== 'supported' || !!advisory.serverOutdated);
}

function advisoryNotice(advisory: UpdateAdvisory | undefined): UpdateView['notice'] {
  if (!advisory) return undefined;
  const reason = advisory.reason?.trim();
  const join = (text: string) => (reason ? `${text} ${reason}` : text);
  if (advisory.status === 'blocked') {
    const minimum = advisory.minimumVersion ? ` ${t('最低支持版本：{0}。', [advisory.minimumVersion])}` : '';
    return { tone: 'danger', text: join(`${t('当前版本已无法使用云同步与协作，更新后即可恢复；本地文件不受影响。')}${minimum}`) };
  }
  if (advisory.status === 'deprecated') {
    return {
      tone: 'warn',
      text: join(advisory.deprecatedAfter
        ? t('此版本将于 {0} 停止支持云服务，请及时更新。', [advisory.deprecatedAfter])
        : t('此版本即将停止支持云服务，请及时更新。')),
    };
  }
  if (advisory.serverOutdated) return { tone: 'warn', text: t('云服务器版本较旧，部分功能可能不可用，请联系服务器管理员升级。') };
  return undefined;
}

function megabytes(bytes: number) {
  return (bytes / 1024 / 1024).toFixed(1);
}

/**
 * Collapses the native updater state and an optional host advisory into one
 * user-facing status. Returns undefined when there is nothing to show.
 */
export function resolveUpdateView(input: {
  version: string;
  updater?: UpdaterState;
  advisory?: UpdateAdvisory;
}): UpdateView | undefined {
  const { version, updater, advisory } = input;
  const notice = advisoryNotice(advisory);
  const severity = advisory?.status === 'blocked' ? 'danger' : advisory?.status === 'deprecated' ? 'warn' : undefined;
  const advised = newerVersion(advisory?.latestVersion, version);
  const store = updater?.status?.channel === 'microsoft-store';
  const base = { busy: false, actions: [] as UpdateAction[], notice, store };
  const check = (label = t('检查更新')): UpdateAction => ({ kind: 'check', label });
  const downloads = (primary = false): UpdateAction => ({
    kind: 'open-downloads',
    label: store ? t('打开 Microsoft Store') : t('前往官网下载'),
    primary,
  });
  /** The server knows a newer or required version that the native updater cannot deliver. */
  const outdatedByAdvisory = () => {
    if (!advisory || advisory.status === 'supported') return undefined;
    const title = advisory.status === 'blocked'
      ? t('需要更新才能继续使用云服务')
      : advisory.status === 'deprecated'
        ? t('此版本即将停止支持')
        : advised ? t('发现新版本 {0}', [advised]) : undefined;
    if (!title) return undefined;
    return { title, tone: (severity ?? 'info') as UpdateTone, nextVersion: advised };
  };

  // Web and mobile builds have no native updater: only surface server verdicts that need attention.
  if (!updater) {
    if (!advisoryNeedsAttention(advisory)) return undefined;
    const outdated = outdatedByAdvisory();
    return {
      ...base,
      tone: outdated?.tone ?? 'warn',
      title: outdated?.title ?? t('云服务需要升级'),
      detail: advised ? t('当前版本 {0}，推荐版本 {1}。', [version, advised]) : t('当前版本 {0}', [version]),
      nextVersion: advised,
      actions: [check(t('重新检查'))],
    };
  }

  const { status, candidate, phase, progress } = updater;
  if (!status) {
    if (updater.busy) return { ...base, busy: true, tone: 'neutral', title: t('正在检查更新…'), detail: t('当前版本 {0}', [version]) };
    return { ...base, tone: 'warn', title: t('检查更新失败'), detail: t('暂时无法读取更新状态。'), actions: [check(t('重试'))] };
  }

  const manual = status.manual === true;
  if (!status.configured && !manual) {
    const outdated = outdatedByAdvisory();
    if (store) {
      return {
        ...base,
        tone: outdated?.tone ?? 'neutral',
        title: outdated?.title ?? t('需要从 Microsoft Store 启动才能检查更新'),
        detail: status.reason || t('当前未以 Microsoft Store 应用身份运行，无法使用应用内更新；可以在商店中获取新版本。'),
        nextVersion: outdated?.nextVersion,
        actions: [downloads(!!outdated)],
      };
    }
    return {
      ...base,
      tone: outdated?.tone ?? 'neutral',
      title: outdated?.title ?? t('此安装包不支持自动更新'),
      detail: outdated
        ? t('此安装包无法在应用内更新，请从官网下载新版安装包覆盖安装；文档与设置会保留。')
        : status.reason || t('有新版本时，请从官网下载安装包覆盖安装；文档与设置会保留。'),
      nextVersion: outdated?.nextVersion,
      actions: [downloads(!!outdated)],
    };
  }

  const next = candidate?.version || undefined;
  const found = next ? t('发现新版本 {0}', [next]) : store ? t('Microsoft Store 有可用更新') : t('有可用更新');
  switch (phase) {
    case 'checking':
      return { ...base, busy: true, tone: 'neutral', title: t('正在检查更新…'), detail: t('当前版本 {0}', [version]) };
    case 'available':
      if (manual || candidate?.manualUrl) {
        return {
          ...base,
          tone: severity ?? 'info',
          title: found,
          detail: t('此版本需要手动下载安装：打开发行页面，下载后覆盖安装即可。'),
          nextVersion: next,
          actions: [{ kind: 'open-release', label: t('前往下载'), primary: true }],
        };
      }
      return {
        ...base,
        tone: severity ?? 'info',
        title: found,
        detail: candidate?.notes?.trim() || (store
          ? t('通过 Microsoft Store 下载；如果商店需要确认，会弹出系统窗口。')
          : t('当前版本 {0}，下载完成后可一键安装。', [version])),
        nextVersion: next,
        actions: [{ kind: 'download', label: t('下载更新'), primary: true }],
      };
    case 'downloading': {
      const total = progress.total && progress.total > 0 ? progress.total : undefined;
      const ratio = typeof progress.ratio === 'number' ? Math.min(1, Math.max(0, progress.ratio)) : undefined;
      return {
        ...base,
        busy: true,
        tone: 'info',
        title: next ? t('正在下载 {0}', [next]) : t('正在下载更新'),
        detail: store ? t('正在通过 Microsoft Store 下载，不影响你继续编辑。') : t('下载完成后会校验签名，不影响你继续编辑。'),
        nextVersion: next,
        progress: ratio !== undefined
          ? { value: ratio, text: `${Math.round(ratio * 100)}%` }
          : {
              value: total ? Math.min(1, progress.downloaded / total) : undefined,
              text: total ? `${megabytes(progress.downloaded)} / ${megabytes(total)} MiB` : `${megabytes(progress.downloaded)} MiB`,
            },
      };
    }
    case 'ready':
      return {
        ...base,
        tone: severity ?? 'info',
        title: next ? t('新版本 {0} 已准备就绪', [next]) : t('更新已准备就绪'),
        detail: store
          ? t('Microsoft Store 已下载完成。安装前会先保存所有文档，然后自动重新启动 Tano。')
          : t('安装前会先保存所有文档，然后重新启动 Tano；离线协作草稿保留在本机。'),
        nextVersion: next,
        actions: [{ kind: 'install', label: t('重启并安装'), primary: true }],
      };
    case 'installing':
      return { ...base, busy: true, tone: 'info', title: t('正在安装更新…'), detail: t('正在保存文档并准备重新启动。'), nextVersion: next };
    case 'current': {
      const outdated = outdatedByAdvisory();
      if (outdated) {
        return {
          ...base,
          tone: outdated.tone,
          title: outdated.title,
          detail: outdated.nextVersion
            ? t('应用内更新暂未推送新版本，可以稍后再检查，或直接前往官网下载。')
            : t('请前往官网下载最新版本，或稍后再检查更新。'),
          nextVersion: outdated.nextVersion,
          actions: [downloads(true), check()],
        };
      }
      return { ...base, tone: 'ok', title: t('已是最新版本'), detail: t('启动时会自动检查更新。'), actions: [check()] };
    }
    default:
      if (updater.error) {
        return { ...base, tone: 'warn', title: t('检查更新失败'), detail: t('请检查网络后重试。'), actions: [check(t('重试'))] };
      }
      return { ...base, tone: severity ?? 'neutral', title: t('软件更新'), detail: t('启动时会自动检查更新，也可以手动检查。'), actions: [check()] };
  }
}
