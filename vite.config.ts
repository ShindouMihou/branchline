import {defineConfig} from 'vite';

export default defineConfig({
  worker: {format: 'es'},
  build: {rollupOptions: {input: ['index.html', 'approval-alert.html']}},
});
