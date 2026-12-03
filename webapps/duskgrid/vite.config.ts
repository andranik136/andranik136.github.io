import { defineConfig } from 'vite';

// Relative base so the production build works from any sub-folder
// (e.g. GitHub Pages under /webapps/duskgrid/dist/).
export default defineConfig({
  base: './',
  resolve: {
    alias: [{ find: /^three$/, replacement: 'three/webgpu' }],
  },
  server: { port: 5173, open: false },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2400,
  },
});
