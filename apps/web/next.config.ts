import type { NextConfig } from "next";

// The browser talks to the web origin only. /api/* is proxied to the Go API so the session
// cookies stay first-party, SameSite holds, and no CORS is needed.
const api = process.env.API_URL ?? "http://localhost:8080";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  reactStrictMode: true,
  // Finance moved under /finance when the Business workspace became the home screen. Old links
  // (bookmarks, emailed links, notifications) keep working.
  async redirects() {
    const moved: [string, string][] = [
      ["finances", "finance/accounting"], ["operations", "finance/costing"], ["transactions", "finance/transactions"],
      ["banking", "finance/banking"], ["invoices", "finance/invoices"], ["expenses", "finance/expenses"],
      ["forecasting", "finance/forecasting"], ["reports", "finance/reports"], ["readiness", "finance/readiness"],
      ["settings/documents", "documents"],
    ];
    return moved.flatMap(([from, to]) => [
      { source: `/b/:id/${from}`, destination: `/b/:id/${to}`, permanent: false },
      { source: `/b/:id/${from}/:rest*`, destination: `/b/:id/${to}/:rest*`, permanent: false },
    ]);
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${api}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default config;
