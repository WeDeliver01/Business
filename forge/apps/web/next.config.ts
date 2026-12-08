import type { NextConfig } from "next";

const api = process.env.FORGE_API_URL ?? "http://localhost:4000";

/**
 * The console and the API share an origin through this rewrite, so the session cookie stays
 * HttpOnly and SameSite=Strict and the browser never talks to the API host directly.
 */
const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${api}/api/v1/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default config;
