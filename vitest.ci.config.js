import { defineConfig } from 'vitest/config';
import workspaceConfig from './vitest.config.js';

// CI exercises the same locked packages as the application build. Local source
// package aliases belong to the developer workspace, which CI does not clone.
export default defineConfig({
  ...workspaceConfig,
  envDir: false,
  resolve: {
    ...workspaceConfig.resolve,
    alias: Object.fromEntries(['@', 'jose'].map(name => [name, workspaceConfig.resolve.alias[name]])),
  },
});
