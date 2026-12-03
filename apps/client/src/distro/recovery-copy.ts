// SPDX-License-Identifier: Apache-2.0
import type { RecoveryCopy } from '@tano/kernel';
import { startupCopy } from '@tano/workbench/startup-copy';

type UiLocale = Parameters<typeof startupCopy>[0];
type DiagnosticsCopy = Pick<RecoveryCopy, 'recentErrors' | 'copyErrors' | 'copyFailed' | 'restoreAgent'>;

const diagnostics: Record<Exclude<UiLocale, 'zh-CN'>, DiagnosticsCopy> = {
  'en-US': {
    recentErrors: 'Recent errors', copyErrors: 'Copy error details',
    restoreAgent: 'Restore factory Agent',
    copyFailed: 'Copy failed. Copy the selected error details manually.',
  },
  'zh-TW': {
    recentErrors: '最近錯誤', copyErrors: '複製錯誤資訊',
    restoreAgent: '恢復出廠 Agent',
    copyFailed: '無法複製，請手動複製選取的錯誤資訊。',
  },
  'ja-JP': {
    recentErrors: '最近のエラー', copyErrors: 'エラーの詳細をコピー',
    restoreAgent: '出荷時の Agent に戻す',
    copyFailed: 'コピーできませんでした。選択されたエラーの詳細を手動でコピーしてください。',
  },
  'es-ES': {
    recentErrors: 'Errores recientes', copyErrors: 'Copiar detalles del error',
    restoreAgent: 'Restaurar el Agent de fábrica',
    copyFailed: 'No se pudo copiar. Copia manualmente los detalles seleccionados.',
  },
  'de-DE': {
    recentErrors: 'Letzte Fehler', copyErrors: 'Fehlerdetails kopieren',
    restoreAgent: 'Werkseinstellungen des Agent wiederherstellen',
    copyFailed: 'Kopieren fehlgeschlagen. Kopiere die ausgewählten Fehlerdetails manuell.',
  },
};

export function tanoRecoveryCopy(locale: UiLocale): Partial<RecoveryCopy> {
  const { failure: title, retry: restart } = startupCopy(locale);
  return locale === 'zh-CN' ? {
    title, restart: '重新启动', recentErrors: '最近错误', restoreAgent: '恢复出厂 Agent',
    copyErrors: '复制错误信息', copyFailed: '无法复制，请手动复制选中的错误信息。',
  } : { title, restart, ...diagnostics[locale] };
}
