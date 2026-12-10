// SPDX-License-Identifier: Apache-2.0
export const helloDistroManifest = Object.freeze({
  manifestVersion: 1,
  id: 'hello.distro',
  name: 'Hello Kernel Distribution',
  version: '1',
  shell: ['hello'],
  modules: [
    {
      id: 'toolbar',
      order: 10,
      origin: 'factory',
      platforms: ['web', 'desktop', 'mobile'],
    },
  ],
});
