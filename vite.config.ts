import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const base = mode === 'capacitor' ? '/' : mode === 'pages' ? '/grisard-led/' : './';
  return {
    base,
    plugins: [react(), tailwindcss()],
  };
});
