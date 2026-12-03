// SPDX-License-Identifier: MIT
export function createPackagePackets(limits: { messageBytes: number; sourceBytes: number }, privileged: boolean): {
  encode(value: unknown, packageTransfer?: boolean): unknown[];
  decode(packet: unknown): { value: unknown; transferred: boolean } | undefined;
  maxBytes: number;
};
