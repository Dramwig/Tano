// SPDX-License-Identifier: Apache-2.0
import {
  SETTING_PLATFORMS,
  SETTING_SCOPES,
  SETTING_TYPES,
  type SettingDefinition,
  type SettingOption,
  type SettingPlatform,
  type SettingScope,
  type SettingType,
  type SettingValidationResult,
} from './types';

export const SETTING_KEY_PATTERN = /^[a-z][a-zA-Z0-9._-]{0,119}$/;
export const SETTING_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
export const SETTING_STRING_LIST_MAX_ITEMS = 50;
export const SETTING_STRING_LIST_ITEM_MAX_LENGTH = 500;
export const SETTING_STRING_MAX_LENGTH = 4000;
export const SETTING_TEXT_MAX_LENGTH = 20000;

const scopeSet = new Set<string>(SETTING_SCOPES);
const typeSet = new Set<string>(SETTING_TYPES);
const platformSet = new Set<string>(SETTING_PLATFORMS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isSettingScope(value: unknown): value is SettingScope {
  return typeof value === 'string' && scopeSet.has(value);
}

export function isSettingType(value: unknown): value is SettingType {
  return typeof value === 'string' && typeSet.has(value);
}

export function isSettingPlatform(value: unknown): value is SettingPlatform {
  return typeof value === 'string' && platformSet.has(value);
}

export type SettingValueSchema = Pick<
  SettingDefinition,
  'key' | 'type' | 'options' | 'min' | 'max' | 'step' | 'required'
>;

export function validateSettingValue(
  definition: SettingValueSchema,
  value: unknown,
): SettingValidationResult {
  const prefix = `Setting "${definition.key}"`;

  switch (definition.type) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        return { ok: false, error: `${prefix} must be a boolean.` };
      }
      return { ok: true, value };

    case 'string': {
      if (typeof value !== 'string') {
        return { ok: false, error: `${prefix} must be a string.` };
      }
      if (value.length > SETTING_STRING_MAX_LENGTH) {
        return {
          ok: false,
          error: `${prefix} exceeds maximum length of ${SETTING_STRING_MAX_LENGTH}.`,
        };
      }
      if (definition.required && value.trim().length === 0) {
        return { ok: false, error: `${prefix} is required.` };
      }
      return { ok: true, value };
    }

    case 'text': {
      if (typeof value !== 'string') {
        return { ok: false, error: `${prefix} must be a string.` };
      }
      if (value.length > SETTING_TEXT_MAX_LENGTH) {
        return {
          ok: false,
          error: `${prefix} exceeds maximum length of ${SETTING_TEXT_MAX_LENGTH}.`,
        };
      }
      if (definition.required && value.trim().length === 0) {
        return { ok: false, error: `${prefix} is required.` };
      }
      return { ok: true, value };
    }

    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, error: `${prefix} must be a finite number.` };
      }
      if (definition.min !== undefined && value < definition.min) {
        return { ok: false, error: `${prefix} must be >= ${definition.min}.` };
      }
      if (definition.max !== undefined && value > definition.max) {
        return { ok: false, error: `${prefix} must be <= ${definition.max}.` };
      }
      return { ok: true, value };
    }

    case 'select': {
      if (typeof value !== 'string') {
        return { ok: false, error: `${prefix} must be a string option value.` };
      }
      const options = definition.options ?? [];
      if (!options.some((option) => option.value === value)) {
        return { ok: false, error: `${prefix} must match one of the declared options.` };
      }
      return { ok: true, value };
    }

    case 'string-list': {
      if (!Array.isArray(value)) {
        return { ok: false, error: `${prefix} must be an array of strings.` };
      }
      if (value.length > SETTING_STRING_LIST_MAX_ITEMS) {
        return {
          ok: false,
          error: `${prefix} cannot contain more than ${SETTING_STRING_LIST_MAX_ITEMS} items.`,
        };
      }
      for (let index = 0; index < value.length; index += 1) {
        const item = value[index];
        if (typeof item !== 'string') {
          return { ok: false, error: `${prefix}[${index}] must be a string.` };
        }
        if (item.length > SETTING_STRING_LIST_ITEM_MAX_LENGTH) {
          return {
            ok: false,
            error: `${prefix}[${index}] exceeds maximum length of ${SETTING_STRING_LIST_ITEM_MAX_LENGTH}.`,
          };
        }
      }
      if (definition.required && value.length === 0) {
        return { ok: false, error: `${prefix} requires at least one item.` };
      }
      return { ok: true, value: [...value] };
    }

    case 'color': {
      if (typeof value !== 'string' || !SETTING_COLOR_PATTERN.test(value)) {
        return { ok: false, error: `${prefix} must be a #rrggbb hex color.` };
      }
      return { ok: true, value };
    }

    case 'custom': {
      if (definition.required && (value === undefined || value === null)) {
        return { ok: false, error: `${prefix} is required.` };
      }
      return { ok: true, value };
    }

    default:
      return { ok: false, error: `${prefix} has an unsupported setting type.` };
  }
}

export function validateSettingDefinition(
  input: unknown,
): SettingValidationResult<SettingDefinition> {
  if (!isRecord(input)) {
    return { ok: false, error: 'Setting definition must be an object.' };
  }

  const key = input.key;
  if (typeof key !== 'string' || !SETTING_KEY_PATTERN.test(key)) {
    return { ok: false, error: `Invalid setting key: ${String(key)}.` };
  }

  if (!isSettingType(input.type)) {
    return { ok: false, error: `Setting "${key}" has invalid type: ${String(input.type)}.` };
  }

  if (!isSettingScope(input.scope)) {
    return { ok: false, error: `Setting "${key}" has invalid scope: ${String(input.scope)}.` };
  }

  if (typeof input.section !== 'string' || input.section.trim().length === 0) {
    return { ok: false, error: `Setting "${key}" must specify a non-empty section.` };
  }

  if (typeof input.label !== 'string' || input.label.trim().length === 0) {
    return { ok: false, error: `Setting "${key}" must specify a non-empty label.` };
  }

  if (input.order !== undefined && (typeof input.order !== 'number' || !Number.isFinite(input.order))) {
    return { ok: false, error: `Setting "${key}" order must be a finite number.` };
  }

  if (input.description !== undefined && typeof input.description !== 'string') {
    return { ok: false, error: `Setting "${key}" description must be a string.` };
  }

  if (input.keywords !== undefined && typeof input.keywords !== 'string') {
    return { ok: false, error: `Setting "${key}" keywords must be a string.` };
  }

  if (input.placeholder !== undefined && typeof input.placeholder !== 'string') {
    return { ok: false, error: `Setting "${key}" placeholder must be a string.` };
  }

  if (input.required !== undefined && typeof input.required !== 'boolean') {
    return { ok: false, error: `Setting "${key}" required must be a boolean.` };
  }

  if (input.deprecated !== undefined && typeof input.deprecated !== 'boolean') {
    return { ok: false, error: `Setting "${key}" deprecated must be a boolean.` };
  }

  if (input.workspaceOverridable !== undefined) {
    if (typeof input.workspaceOverridable !== 'boolean') {
      return { ok: false, error: `Setting "${key}" workspaceOverridable must be a boolean.` };
    }
    if (input.workspaceOverridable && input.scope !== 'user') {
      return {
        ok: false,
        error: `Setting "${key}" workspaceOverridable is only allowed when scope is "user".`,
      };
    }
  }

  let platforms: SettingPlatform[] | undefined;
  if (input.platforms !== undefined) {
    if (!Array.isArray(input.platforms) || input.platforms.length === 0) {
      return { ok: false, error: `Setting "${key}" platforms must be a non-empty array.` };
    }
    platforms = [];
    for (const platform of input.platforms) {
      if (!isSettingPlatform(platform)) {
        return { ok: false, error: `Setting "${key}" has invalid platform: ${String(platform)}.` };
      }
      if (!platforms.includes(platform)) platforms.push(platform);
    }
  }

  let enabledWhen: SettingDefinition['enabledWhen'];
  if (input.enabledWhen !== undefined) {
    if (
      !isRecord(input.enabledWhen) ||
      typeof input.enabledWhen.key !== 'string' ||
      !SETTING_KEY_PATTERN.test(input.enabledWhen.key) ||
      !('equals' in input.enabledWhen)
    ) {
      return { ok: false, error: `Setting "${key}" has invalid enabledWhen condition.` };
    }
    enabledWhen = { key: input.enabledWhen.key, equals: input.enabledWhen.equals };
  }

  let options: SettingOption[] | undefined;
  if (input.type === 'select') {
    if (!Array.isArray(input.options) || input.options.length === 0) {
      return { ok: false, error: `Setting "${key}" of type "select" must define non-empty options.` };
    }
    const seen = new Set<string>();
    options = [];
    for (const option of input.options) {
      if (
        !isRecord(option) ||
        typeof option.value !== 'string' ||
        typeof option.label !== 'string' ||
        option.label.trim().length === 0
      ) {
        return { ok: false, error: `Setting "${key}" contains an invalid select option.` };
      }
      if (seen.has(option.value)) {
        return { ok: false, error: `Setting "${key}" contains duplicate select option "${option.value}".` };
      }
      seen.add(option.value);
      options.push({ value: option.value, label: option.label });
    }
  } else if (input.options !== undefined) {
    return { ok: false, error: `Setting "${key}" options are only valid for type "select".` };
  }

  if (input.type === 'number') {
    if (input.min !== undefined && (typeof input.min !== 'number' || !Number.isFinite(input.min))) {
      return { ok: false, error: `Setting "${key}" min must be a finite number.` };
    }
    if (input.max !== undefined && (typeof input.max !== 'number' || !Number.isFinite(input.max))) {
      return { ok: false, error: `Setting "${key}" max must be a finite number.` };
    }
    if (input.min !== undefined && input.max !== undefined && input.min > input.max) {
      return { ok: false, error: `Setting "${key}" min cannot exceed max.` };
    }
    if (
      input.step !== undefined &&
      (typeof input.step !== 'number' || !Number.isFinite(input.step) || input.step <= 0)
    ) {
      return { ok: false, error: `Setting "${key}" step must be a positive finite number.` };
    }
  } else if (input.min !== undefined || input.max !== undefined || input.step !== undefined) {
    return { ok: false, error: `Setting "${key}" min/max/step are only valid for type "number".` };
  }

  const normalized: SettingDefinition = {
    key,
    type: input.type,
    scope: input.scope,
    section: input.section,
    label: input.label,
    ...(input.default !== undefined && { default: input.default }),
    ...(input.order !== undefined && { order: input.order }),
    ...(input.description !== undefined && { description: input.description }),
    ...(input.keywords !== undefined && { keywords: input.keywords }),
    ...(options && { options }),
    ...(input.min !== undefined && { min: input.min }),
    ...(input.max !== undefined && { max: input.max }),
    ...(input.step !== undefined && { step: input.step }),
    ...(input.placeholder !== undefined && { placeholder: input.placeholder }),
    ...(input.required !== undefined && { required: input.required }),
    ...(input.workspaceOverridable !== undefined && {
      workspaceOverridable: input.workspaceOverridable,
    }),
    ...(platforms && { platforms }),
    ...(enabledWhen && { enabledWhen }),
    ...(input.deprecated !== undefined && { deprecated: input.deprecated }),
  };

  if (normalized.default !== undefined) {
    const defaultResult = validateSettingValue(normalized, normalized.default);
    if (!defaultResult.ok) {
      return {
        ok: false,
        error: `Setting "${key}" default value is invalid: ${defaultResult.error}`,
      };
    }
  }

  return { ok: true, value: normalized };
}
