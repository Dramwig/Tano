// SPDX-License-Identifier: Apache-2.0
/**
 * Trusted minimal approval host (ADR 0007 S4).
 *
 * Unifies all host-owned approval, authorization, and factory-restore dialogs
 * through the single `presentTrustedDecision` primitive.
 */
import type { ModuleApproval } from '@tano.page/kernel';
import { createApprovalPresenter } from '../kernel/approval';
import { confirmProfileChange } from '../../composition/approval';
import type { ProfileTicket } from '../../composition/profiles';
import {
  presentTrustedDecision,
  type TrustedDecisionCollapsible,
  type TrustedDecisionKind,
  type TrustedDecisionList,
  type TrustedDecisionOptions,
  type TrustedDecisionRequest,
} from './decision-dialog';

export {
  presentTrustedDecision,
  type TrustedDecisionCollapsible,
  type TrustedDecisionKind,
  type TrustedDecisionList,
  type TrustedDecisionOptions,
  type TrustedDecisionRequest,
};

export interface TrustedApprovalHost {
  presentModuleApproval(request: ModuleApproval, signal?: AbortSignal): Promise<boolean>;
  presentProfileApproval(ticket: ProfileTicket, reason: string, agent: boolean): Promise<boolean>;
  presentDecision(request: TrustedDecisionRequest, signal?: AbortSignal): Promise<boolean>;
}

export function createTrustedApprovalHost(
  doc: Document = document,
  options?: TrustedDecisionOptions,
): TrustedApprovalHost {
  const presentModule = createApprovalPresenter(doc, options);
  return {
    presentModuleApproval: (request, signal) => presentModule(request, signal),
    presentProfileApproval: (ticket, reason, agent) =>
      confirmProfileChange(ticket, reason, agent, doc, options),
    presentDecision: (request, signal) => presentTrustedDecision(doc, request, signal, options),
  };
}
