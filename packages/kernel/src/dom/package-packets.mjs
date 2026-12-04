// SPDX-License-Identifier: Apache-2.0
// This codec also runs in the Worker prelude, before any module code.
export function createPackagePackets(limits, privileged) {
  const encoder = new TextEncoder();
  const chunkChars = Math.floor(limits.messageBytes / 8);
  const maxBytes = limits.sourceBytes + limits.messageBytes;
  const maxChunks = Math.ceil(maxBytes / chunkChars) + 1;
  const chunks = [];
  let receivedBytes = 0;

  function encode(value, packageTransfer = false) {
    const text = JSON.stringify(value);
    const size = encoder.encode(text).length;
    if (size <= limits.messageBytes) return [JSON.parse(text)];
    if (!packageTransfer || !privileged || size > maxBytes) {
      throw new Error('Kernel message exceeds size limit');
    }
    const packets = [];
    for (let start = 0; start < text.length; start += chunkChars) {
      const end = start + chunkChars;
      packets.push({ type: 'package-part', index: packets.length, last: end >= text.length, text: text.slice(start, end) });
    }
    return packets;
  }

  function decode(packet) {
    if (packet?.type !== 'package-part') {
      if (chunks.length) throw new Error('Interrupted module package transfer');
      return { value: packet, transferred: false };
    }
    if (!privileged || packet.index !== chunks.length || chunks.length >= maxChunks ||
      typeof packet.text !== 'string' || packet.text.length === 0 || packet.text.length > chunkChars ||
      typeof packet.last !== 'boolean') {
      throw new Error('Invalid module package transfer');
    }
    receivedBytes += encoder.encode(packet.text).length;
    if (receivedBytes > maxBytes) throw new Error('Module package transfer exceeds size limit');
    chunks.push(packet.text);
    if (!packet.last) return undefined;
    const value = JSON.parse(chunks.join(''));
    chunks.length = 0;
    receivedBytes = 0;
    return { value, transferred: true };
  }

  return { encode, decode, maxBytes };
}
