// SPDX-License-Identifier: Apache-2.0
import type { FileIconTheme, FileIconThemeRef } from '../appearance';
import type { ObjectPluginManifest } from './plugins';
import type { DistroActivationHints } from '../modules/distro';
import type { SettingEnabledWhen, SettingScope } from '../settings';

export const workspacePluginPath = '.tano/plugins.tano.json';
export const pluginPackageLimit = 4 * 1024 * 1024;
export const pluginStorageLimit = 256 * 1024;
export const pluginCacheLimit = 64 * 1024 * 1024;
/** Target limit for modern portable policies without inline raster PNGs. */
export const workspacePluginPolicyLimit = 1 * 1024 * 1024;
/** Backward-compatible read limit for legacy policies containing pre-migration inline PNG icons. */
export const legacyWorkspacePluginPolicyLimit = 16 * 1024 * 1024;
export interface PluginPackageUsage {
  used: number;
  limit: number;
  entryLimit: number;
  entries: { integrity: string; pluginId: string; version: string; bytes: number;
    state: 'pending' | 'ready' | 'deleting'; pinned: boolean; createdAt: string; removable?: boolean }[];
}
export const pluginPermissions = ['attachments.read', 'attachments.write', 'documents.read', 'documents.write', 'documents.move', 'documents.trash', 'objects.read', 'objects.write',
  'relations.read', 'relations.write', 'storage', 'network', 'connections', 'native', 'ui', 'ai.invoke'] as const;
export type PluginPermission = typeof pluginPermissions[number];
export type WorkspacePersonalPluginPolicy = 'allow' | 'read-only' | 'block';
export interface PluginAttachmentWriteRequest {
  name: string;
  contentBase64: string;
  documentPath?: string;
  mimeType?: string;
}
export const pluginAttachmentWriteLimit = 400 * 1024;
export const pluginAttachmentWriteExtensions = [
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg',
  '.pdf', '.txt', '.csv', '.json', '.bib', '.mermaid',
  '.docx', '.xlsx', '.pptx', '.mp3', '.wav', '.mp4', '.zip',
] as const;
export type PluginMode = 'required' | 'recommended' | 'optional' | 'disabled';
export type PluginMenuLocation = 'workspace' | 'document' | 'file';
export interface PluginCommandDefinition { id: string; label: string; shortcut?: string; menus?: PluginMenuLocation[] }
export interface PluginSlashCommandDefinition {
  id: string;
  label: string;
  command: string;
  description?: string;
  keywords?: string[];
}
export const pluginInputRuleLimit = 64;
export const pluginInputRuleScopes = ['anywhere', 'lineStart', 'emptyBlock'] as const;
export type PluginInputRuleScope = typeof pluginInputRuleScopes[number];
export const pluginInputRuleEditors = ['rich', 'source'] as const;
export type PluginInputRuleEditor = typeof pluginInputRuleEditors[number];
export const pluginInputRuleLinePrefixes = ['digits'] as const;
export type PluginInputRuleLinePrefix = typeof pluginInputRuleLinePrefixes[number];
export interface PluginInputRuleDefinition {
  id: string;
  label: string;
  input: string;
  output: string;
  scope: PluginInputRuleScope;
  editors?: PluginInputRuleEditor[];
  /** Optional companion rule ID in the same module (e.g. closing bracket paired with opening bracket). */
  pairWith?: string;
  /** When true with `pairWith`, only triggers when the paired rule's output is unclosed before the cursor. */
  requireOpenPair?: boolean;
  /** Optional fixed prefix requirement for `lineStart` rules (e.g. `'digits'` for ordered list markers). */
  linePrefix?: PluginInputRuleLinePrefix;
  /** Optional display example shown in settings UI when different from raw input/output. */
  displayInput?: string;
  displayOutput?: string;
  defaultEnabled?: boolean;
  group?: string;
}
export interface PluginActiveEditorSnapshot {
  fileId: string;
  path: string;
  mode: 'rich' | 'source';
  readOnly: boolean;
  selection: { from: number; to: number; empty: boolean };
  selectedText: string;
  blockType?: string;
  hash: string;
}
export interface PluginFrontmatterPatch {
  set?: Record<string, PluginJson>;
  remove?: string[];
}
export interface PluginCodeBlockRendererDefinition {
  languages: string[];
  view: string;
  label?: string;
  height?: number;
}
export type PluginEditorDecorationTone = 'info' | 'accent' | 'warning' | 'danger' | 'muted';
export interface PluginEditorDecoration {
  id?: string;
  from: number;
  to: number;
  tone?: PluginEditorDecorationTone;
  badge?: string;
  tooltip?: string;
  command?: string;
}
export type PluginViewLayout = 'contained' | 'fill';
export const pluginViewLocations = [
  'panel',
  'tab',
  'sidebar',
  'settings',
  'documentSidebar',
  'documentHeader',
  'documentFooter',
  'homeTab',
  'newTab',
] as const;
export type PluginViewLocation = typeof pluginViewLocations[number];
export interface PluginViewDefinition {
  id: string;
  label: string;
  location?: PluginViewLocation;
  layout?: PluginViewLayout;
  searchTerms?: string;
}
export type PluginStatusBarAlign = 'left' | 'right';
export type PluginStatusBarTone = 'default' | 'accent' | 'warning' | 'danger';
export interface PluginStatusBarItem {
  id: string;
  text: string;
  tooltip?: string;
  align?: PluginStatusBarAlign;
  priority?: number;
  tone?: PluginStatusBarTone;
  command?: string;
}
export type PluginUiTone = 'info' | 'success' | 'warning' | 'error';
export interface PluginUiPickItem {
  id: string;
  label: string;
  description?: string;
  detail?: string;
}
export interface PluginUiPickOptions {
  title: string;
  placeholder?: string;
  items: PluginUiPickItem[];
}
export interface PluginUiPromptOptions {
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
}
export interface PluginUiConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}
export interface PluginUiToastOptions {
  message: string;
  tone?: PluginUiTone;
}
export type PluginFileHandlerMode = 'preview' | 'editor';
export interface PluginFileHandlerDefinition { extensions: string[]; mode: PluginFileHandlerMode; view: string; command: string }
export type PluginSettingFieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'select'
  | 'text'
  | 'string-list'
  | 'color';
export interface PluginSettingsSectionDefinition {
  id: string;
  label: string;
  description?: string;
  order?: number;
}
export interface PluginSettingField {
  key: string;
  label: string;
  description?: string;
  type: PluginSettingFieldType;
  default?: string | number | boolean | string[];
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  required?: boolean;
  scope?: SettingScope;
  section?: string;
  order?: number;
  keywords?: string;
  enabledWhen?: SettingEnabledWhen;
}
export type PluginAssistantToolEffect = 'read' | 'write' | 'external';
export interface PluginAssistantToolGroupDefinition {
  id: string;
  label?: string;
  description: string;
}
export interface PluginAssistantToolDefinition {
  name: string;
  label: string;
  description: string;
  effect: PluginAssistantToolEffect;
  parameters: Record<string, unknown>;
  /** Optional sub-group ID under `plugin:<pluginId>/<group>` for fine-grained progressive loading. */
  group?: string;
  /** Optional hint requesting eager availability in the assistant's base tool surface (subject to host quota). */
  eager?: boolean;
}
export const pluginAssistantContextMaxBytes = 16_000;
export interface PluginAssistantContextProviderDefinition {
  id: string;
  label: string;
  description: string;
  maxBytes?: number;
}
export interface PluginAssistantSkillDefinition {
  name: string;
  description: string;
  content: string;
  requiresTools?: string[];
  references?: Record<string, string>;
}
export interface PluginMemoryProviderDefinition {
  id: string;
  label: string;
  description: string;
  architecture?: string;
  tiers?: string[];
  supportsTrace?: boolean;
}
export interface PluginAiCompleteRequest {
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
}
export interface PluginAiStructuredRequest extends PluginAiCompleteRequest {
  schema: Record<string, unknown>;
}
export interface PluginAiCompleteResult {
  text: string;
  model: string;
  usage?: { input: number; output: number };
}
export interface PluginAiStructuredResult<T = unknown> {
  data: T;
  rawText: string;
  model: string;
  usage?: { input: number; output: number };
}
export interface PluginServiceDefinition {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  returns?: Record<string, unknown>;
}
export interface PluginServiceDependency {
  pluginId: string;
  service: string;
  optional?: boolean;
}
export type PluginActivationEvent =
  | 'onStartup'
  | `onCommand:${string}`
  | `onView:${string}`
  | `onFile:${string}`
  | `onCodeBlock:${string}`
  | `onSlashCommand:${string}`
  | `onAssistantTool:${string}`
  | `onAssistantContext:${string}`
  | `onService:${string}`;
export interface PluginAutomationDefinition { id: string; label: string }
export interface ExecutablePluginManifest extends Omit<ObjectPluginManifest, 'manifestVersion'> {
  manifestVersion: 2;
  apiVersion: 1;
  permissions: PluginPermission[];
  networkOrigins: string[];
  nativeCommands: string[];
  commands: PluginCommandDefinition[];
  /** Optional editor `/` slash menu entries routing to declared commands. */
  slashCommands?: PluginSlashCommandDefinition[];
  /** Optional declarative editor input mapping rules executed synchronously by the editor. */
  inputRules?: PluginInputRuleDefinition[];
  views: PluginViewDefinition[];
  /** Optional fenced code block languages rendered via isolated sandboxed UI views. */
  codeBlockRenderers?: PluginCodeBlockRendererDefinition[];
  /** Optional file open handlers for attachments (preview) or compound-suffix Markdown (editor). */
  fileHandlers?: PluginFileHandlerDefinition[];
  /** Optional logical sub-groups for organizing large plugin toolsets in progressive loading. */
  assistantToolGroups?: PluginAssistantToolGroupDefinition[];
  /** Optional tools contributed to Tano Assistant (write/external tools require proposal confirmation). */
  assistantTools?: PluginAssistantToolDefinition[];
  /** Optional `@mention` domain context providers for Tano Assistant. */
  assistantContextProviders?: PluginAssistantContextProviderDefinition[];
  /** Optional Agent Skills (`SKILL.md` style workflows) bundled by the plugin. */
  assistantSkills?: PluginAssistantSkillDefinition[];
  /** Optional pluggable long-term memory provider (e.g. 4-layer L0-L3 memory architecture). */
  memoryProvider?: PluginMemoryProviderDefinition;
  /** Optional stateless RPC services exposed to other plugins via the host message bus. */
  services?: PluginServiceDefinition[];
  /** Optional declarations of services consumed from other plugins. */
  usesServices?: PluginServiceDependency[];
  /** Optional declarative settings form schema; host renders controls and merges defaults. */
  settingsSchema?: PluginSettingField[];
  /** Optional named sections within the plugin's settings page. */
  settingsSections?: PluginSettingsSectionDefinition[];
  /** Optional lazy activation triggers; omitting activates on workspace startup. */
  activationEvents?: PluginActivationEvent[];
  activationHints?: DistroActivationHints;
  /** Server entry points require separate workspace authorization; installation never schedules them. */
  automations?: PluginAutomationDefinition[];
}
export type PluginManifest = ObjectPluginManifest | ExecutablePluginManifest;
export type PluginJson = null | boolean | number | string | PluginJson[] | { [key: string]: PluginJson };
export interface PluginUiBundle { html: string; css: string; source: string }
export interface PluginPackageAssets { icons?: FileIconTheme[] }
export interface PluginPackage { packageVersion: 1; manifest: PluginManifest; source?: string; ui?: Record<string, PluginUiBundle>; automationSource?: string; assets?: PluginPackageAssets }
export interface WorkspacePluginRule {
  manifest: PluginManifest;
  mode: PluginMode;
  /** SHA-256 of the canonical package. Executable code is stored outside the workspace. */
  integrity?: string;
  sourceUrl?: string;
  settings: Record<string, unknown>;
  /** Optional directory prefix allowlist restricting document/attachment access (each ends with '/'). */
  pathScopes?: string[];
  history?: PluginVersionReference[];
}
export interface PluginVersionReference { manifest: PluginManifest; integrity?: string; sourceUrl?: string; recordedAt: string }
export interface WorkspacePluginPolicy {
  version: 1;
  /** Team workspace policy controlling user-scoped executable (v2) plugins accessing this workspace. */
  personalCodePlugins?: WorkspacePersonalPluginPolicy;
  plugins: WorkspacePluginRule[];
}

