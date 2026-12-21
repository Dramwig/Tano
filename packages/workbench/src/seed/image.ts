// SPDX-License-Identifier: Apache-2.0
// Independent recovery pins. Never derive these from the active distro at runtime.
export const pins: ReadonlyMap<string, string> = new Map([
  ['agent.suite', '6d11a52cfe426c4bcd2bb8dd3a15b1d795894ea604e0bbd37d5680297203bcd2'],
  ['agent.chat', 'c8ef5c4743384649ae0ce15274601bec88397d14940b81bc0320cd5b46bfd167'],
]);
