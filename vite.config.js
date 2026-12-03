import { defineConfig } from "vite";

const backend = "http://127.0.0.1:8787";

export default defineConfig({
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
