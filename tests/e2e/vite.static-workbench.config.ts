import { defineConfig, mergeConfig } from 'vite';
import client from '../../apps/client/vite.config';

export default defineConfig(mergeConfig(client, {
  plugins: [{
    name: 'e2e-static-workbench',
    enforce: 'pre',
    transform(source: string, id: string) {
      if (!id.replaceAll('\\', '/').endsWith('/packages/workbench/src/features.ts')) return;
      // Keep Vue's dev introspection and the other feature gates available to
      // browser fixtures while running the client's real static startup path.
      const gate = 'export const isFeatureEnabled = createFeatureGate(features, featureChannel).isEnabled;';
      if (!source.includes(gate)) throw new Error('The static workbench fixture needs to match the feature gate');
      return source.replace(gate, `
        const standardGate = createFeatureGate(features, featureChannel);
        const stableGate = createFeatureGate(features, 'stable');
        export const isFeatureEnabled: typeof standardGate.isEnabled = id =>
          (id === 'agentKernel' ? stableGate : standardGate).isEnabled(id);
      `);
    },
  }],
}));
