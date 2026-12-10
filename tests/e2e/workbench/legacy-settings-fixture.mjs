// Keep the Vite development server and its test hooks while exercising the old settings panel.
export async function useLegacySettingsPanel(page) {
  await page.context().route(/\/packages\/workbench\/src\/features\.ts(?:\?|$)/, async route => {
    const response = await route.fetch();
    const source = await response.text();
    const gate = 'createFeatureGate(features, featureChannel).isEnabled';
    const body = source.replace(gate, `(id) => id !== 'settingsRegistry' && ${gate}(id)`);
    if (body === source) throw new Error('Legacy settings fixture could not disable settingsRegistry');
    await route.fulfill({ response, body });
  });
}
