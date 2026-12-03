import { defineConfig } from "vite";
import { edgeApi } from "./site-config.mjs";

const backend = "http://127.0.0.1:8787";
const hosted = process.env.VITE_EXAMSCORE_PUBLIC_PORTAL === "1";

function hostedSecurityHeaders() {
  const origin = new URL(edgeApi);
  return {
    name: "pages-security-headers",
    transformIndexHtml: {
      order: "pre",
      handler() {
        return [
          { tag: "meta", attrs: { name: "referrer", content: "no-referrer" }, injectTo: "head-prepend" },
          { tag: "meta", attrs: {
            "http-equiv": "Content-Security-Policy",
            content: "default-src 'self'; connect-src " + origin.origin + "; object-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data:; worker-src 'self' blob:",
          }, injectTo: "head-prepend" },
        ];
      },
    },
  };
}

export default defineConfig({
  plugins: hosted ? [hostedSecurityHeaders()] : [],
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (request, incoming) => {
            const expected = "http://" + incoming.headers.host;
            if (incoming.headers.origin === expected) request.setHeader("Origin", backend);
          });
        },
      },
    },
  },
});
