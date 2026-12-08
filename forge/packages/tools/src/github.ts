import { createSign } from "node:crypto";

export interface GitHubAppCredentials {
  appId: string;
  privateKeyPem: string;
  installationId: string;
}

export interface PullRequestRef {
  number: number;
  url: string;
  state: string;
  draft: boolean;
  created: boolean;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** RS256 JWT for authenticating as a GitHub App; valid for nine minutes. */
export function createAppJwt(
  appId: string,
  privateKeyPem: string,
  now = Math.floor(Date.now() / 1000),
): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${b64url(signer.sign(privateKeyPem))}`;
}

/**
 * Minimal GitHub REST client for the actions FORGE takes after human approval: a short-lived
 * installation token for one push, and an idempotent draft pull request.
 */
export class GitHubClient {
  private cachedToken: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly auth: { app: GitHubAppCredentials } | { token: string },
    private readonly apiBase = "https://api.github.com",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): GitHubClient | null {
    if (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_APP_INSTALLATION_ID) {
      return new GitHubClient(
        {
          app: {
            appId: env.GITHUB_APP_ID,
            privateKeyPem: env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, "\n"),
            installationId: env.GITHUB_APP_INSTALLATION_ID,
          },
        },
        env.GITHUB_API_URL,
      );
    }
    if (env.GITHUB_TOKEN) return new GitHubClient({ token: env.GITHUB_TOKEN }, env.GITHUB_API_URL);
    return null;
  }

  /** A token scoped to the installation, cached until five minutes before it expires. */
  async token(): Promise<string> {
    if ("token" in this.auth) return this.auth.token;
    if (this.cachedToken && this.cachedToken.expiresAt - Date.now() > 300_000) return this.cachedToken.token;
    const jwt = createAppJwt(this.auth.app.appId, this.auth.app.privateKeyPem);
    const res = await this.fetchImpl(
      `${this.apiBase}/app/installations/${this.auth.app.installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwt}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    if (!res.ok) throw new Error(`GitHub installation token request failed: HTTP ${res.status}`);
    const body = (await res.json()) as { token: string; expires_at: string };
    this.cachedToken = { token: body.token, expiresAt: new Date(body.expires_at).getTime() };
    return body.token;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await this.token()}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok)
      throw new Error(
        `GitHub ${method} ${path.split("?")[0]} failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`,
      );
    return (await res.json()) as T;
  }

  /** Returns the open PR for the branch if one exists, so a retried activity never opens a second. */
  async ensurePullRequest(input: {
    repo: string;
    head: string;
    base: string;
    title: string;
    body: string;
    draft?: boolean;
  }): Promise<PullRequestRef> {
    const [owner] = input.repo.split("/");
    const existing = await this.request<
      Array<{ number: number; html_url: string; state: string; draft: boolean }>
    >(
      "GET",
      `/repos/${input.repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${input.head}`)}&per_page=1`,
    );
    if (existing[0])
      return {
        number: existing[0].number,
        url: existing[0].html_url,
        state: existing[0].state,
        draft: existing[0].draft,
        created: false,
      };
    const pr = await this.request<{ number: number; html_url: string; state: string; draft: boolean }>(
      "POST",
      `/repos/${input.repo}/pulls`,
      {
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
        draft: input.draft ?? true,
      },
    );
    return { number: pr.number, url: pr.html_url, state: pr.state, draft: pr.draft, created: true };
  }
}
