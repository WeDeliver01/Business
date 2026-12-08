"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import Link from "next/link";
import { ForgeMark } from "@/components/icons";
import { api, errorText } from "@/lib/api";

function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post("/auth/sign-in", { email, password });
      const next = params.get("next");
      router.push(next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="signin-box">
      <ForgeMark size={64} color="#1d1d1f" />
      <h1>Sign in to FORGE</h1>
      <p className="lead">Your engineering workforce, and every decision it needs from you.</p>
      <form onSubmit={(e) => void submit(e)}>
        {error && (
          <div className="banner error" role="alert" style={{ margin: 0 }}>
            {error}
          </div>
        )}
        <input
          type="email"
          aria-label="Email"
          placeholder="Email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoFocus
        />
        <input
          type="password"
          aria-label="Password"
          placeholder="Password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? "Signing in..." : "Sign in"}
        </button>
      </form>
      <p className="faint" style={{ marginTop: 28 }}>
        New to FORGE? <Link href="/welcome">See what it does</Link>
      </p>
    </div>
  );
}

export default function SignInPage() {
  return (
    <div className="signin">
      <header className="signin-top">
        <Link href="/welcome" className="gnav-brand">
          <ForgeMark size={20} color="#1d1d1f" />
          <span>FORGE</span>
        </Link>
      </header>
      <main className="signin-main">
        <Suspense>
          <SignInForm />
        </Suspense>
      </main>
      <footer className="signin-foot">
        Sessions use HttpOnly, same-site cookies. Revoke any of yours from Settings.
      </footer>
    </div>
  );
}
