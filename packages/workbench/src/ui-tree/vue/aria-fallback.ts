// SPDX-License-Identifier: Apache-2.0
/**
 * Re-exports the framework-agnostic AUTP Level 0 DOM/ARIA compiler for Vue bindings.
 */
export {
  AUTP_ID_ATTR,
  AUTP_IGNORE_ATTR,
  AUTP_NODE_ATTR,
  AUTP_REDACT_ATTR,
  AUTP_RISK_ATTR,
  accessibleNameOf,
  countAriaFallbackControls,
  inferDefaultElementActions,
  isElementDisabled,
  isElementVisible,
  readAutpRiskAttribute,
  runCompiledActions as runUiNodeActionDefs,
  scanActivePortals,
  scanAriaFallbackControls,
  setNativeInputValue,
  type AriaScanResult,
  type DiscoveredPortal,
} from '../dom';
