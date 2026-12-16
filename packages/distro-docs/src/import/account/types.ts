import type { PreparedImport } from '../document-import';
import type {
  ImportAccount,
  ImportAccountHost,
  ImportCapability,
  ImportConnectionInput,
  ImportProviderId,
  ImportRequest,
  ImportResource,
  ImportResponse,
} from '@tano.page/workbench/shell/contracts/workbench-session';

export type {
  ImportAccount,
  ImportAccountHost,
  ImportCapability,
  ImportConnectionInput,
  ImportProviderId,
  ImportRequest,
  ImportResource,
  ImportResponse,
};
export interface AccountImportService {
  host: ImportAccountHost;
  resources(account: ImportAccount, signal: AbortSignal): Promise<ImportResource[]>;
  prepare(account: ImportAccount, resources: ImportResource[], signal: AbortSignal, progress: (name: string) => void): Promise<PreparedImport>;
}
