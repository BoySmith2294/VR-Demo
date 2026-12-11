import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// Production CSP (docs/security/SECURITY-REVIEW.md §CSP, tested by Security on the real build).
// - connect-src 'self' blocks MediaPipe 1.3.0 telemetry (POST odml.pa.googleapis.com/v1/log, S1)
//   without patching vendor code; wasm/model load from same origin still works.
// - 'wasm-unsafe-eval' lets the MediaPipe wasm compile; 'unsafe-eval' is NOT needed.
// - Never applied in dev: Vite HMR needs inline script + websocket.
const CSP_DIRECTIVES = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self'",
  "media-src 'self' blob: mediastream:",
  "font-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];
// frame-ancestors is ignored inside <meta>, so it only goes in the HTTP header.
const CSP_META = CSP_DIRECTIVES.join('; ');
const CSP_HEADER = [...CSP_DIRECTIVES, "frame-ancestors 'none'"].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP_HEADER,
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

/** Puts the CSP + referrer policy into dist/index.html for hosts that cannot set headers. */
function productionCsp() {
  return {
    name: 'hand-tracking:production-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP_META }, injectTo: 'head-prepend' },
        { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' },
      ],
    },
  };
}

// HTTPS is required for getUserMedia on a phone over LAN.
// basic-ssl makes a self-signed cert: the phone shows a warning once, accept it.
export default defineConfig({
  plugins: [basicSsl(), productionCsp()],
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 4173,
    headers: SECURITY_HEADERS,
  },
  build: {
    target: 'es2022',
    // three + tasks-vision are large; keep the warning meaningful, not noisy.
    chunkSizeWarningLimit: 1500,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
  },
});
