// SPDX-License-Identifier: Apache-2.0
kernel.ui.onMessage(async action => {
  if (action !== 'refresh') return;
  try {
    const state = await kernel.capability('models.gateway.admin').status();
    kernel.ui.post({ state });
  } catch {
    kernel.ui.post({ unavailable: true });
  }
});
