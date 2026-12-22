import { type ReactNode, useEffect, useRef, useState } from "react";
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, Mail, User } from "lucide-react";
import { ApiError, api, setStoredToken } from "../lib/api";
import { BrandLogo } from "./BrandLogo";
import { Turnstile, type TurnstileHandle, useTurnstileSiteKey } from "./Turnstile";

interface AuthViewProps {
  onAuthenticated: () => void;
  initialMode?: "login" | "register";
  prefillEmail?: string;
  headerBanner?: ReactNode;
  onBackToLanding?: () => void;
}

type Step = "login" | "register" | "code";

const RESEND_COOLDOWN_S = 30;
const inputClass =
  "w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-3 pl-9 text-sm text-white outline-none focus:border-indigo-500";

export function AuthView({
  onAuthenticated,
  initialMode = "login",
  prefillEmail = "",
  headerBanner,
  onBackToLanding,
}: AuthViewProps) {
  const [step, setStep] = useState<Step>(initialMode);
  const [usePassword, setUsePassword] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(prefillEmail);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codeIsSignup, setCodeIsSignup] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [oauthProviders, setOauthProviders] = useState<{ github: boolean; google: boolean }>({
    github: false,
    google: false,
  });
  const magicLinkTried = useRef(false);
  // Cloudflare Turnstile (MNX-039): off when the server publishes no site key.
  const turnstileSiteKey = useTurnstileSiteKey();
  const turnstileRef = useRef<TurnstileHandle>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const waitingForCheck = Boolean(turnstileSiteKey) && !turnstileToken;

  /** The current Turnstile token for one request; tokens are single use, so start a new check. */
  function takeTurnstileToken(): string | undefined {
    const token = turnstileToken ?? undefined;
    if (token) turnstileRef.current?.reset();
    return token;
  }

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  function finish(token: string) {
    setStoredToken(token);
    onAuthenticated();
  }

  function goToCode(forSignup: boolean) {
    setCodeIsSignup(forSignup);
    setCode("");
    setError(null);
    setCooldown(RESEND_COOLDOWN_S);
    setStep("code");
  }

  async function run(action: () => Promise<void>) {
    setError(null);
    setLoading(true);
    try {
      await action();
    } catch (err) {
      if (err instanceof ApiError && err.data.verificationRequired) {
        goToCode(true);
        return;
      }
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  }

  async function verify(addr: string, value: string) {
    const res = await api.verifyLoginCode(addr, value);
    // Drop the code from the address bar so it isn't left in history.
    if (window.location.search.includes("login_code")) {
      window.history.replaceState({}, "", window.location.pathname);
    }
    finish(res.token);
  }

  // Discover enabled OAuth providers (GitHub, etc.)
  useEffect(() => {
    let active = true;
    api
      .authProviders()
      .then((res) => {
        if (active) setOauthProviders(res);
      })
      .catch(() => {
        // Ignore discovery failure; email sign-in remains available.
      });
    return () => {
      active = false;
    };
  }, []);

  // Magic link (/login?login_email=…&login_code=…) and OAuth callback (?oauth_code=… / ?oauth_error=…)
  useEffect(() => {
    if (magicLinkTried.current) return;
    magicLinkTried.current = true;
    const params = new URLSearchParams(window.location.search);

    const oauthError = params.get("oauth_error");
    if (oauthError) {
      window.history.replaceState({}, "", window.location.pathname);
      setError(oauthError);
      return;
    }

    const oauthCode = params.get("oauth_code");
    if (oauthCode) {
      window.history.replaceState({}, "", window.location.pathname);
      void run(async () => {
        const res = await api.exchangeOAuthCode(oauthCode);
        finish(res.token);
      });
      return;
    }

    const linkEmail = params.get("login_email");
    const linkCode = params.get("login_code");
    if (linkEmail && linkCode) {
      setEmail(linkEmail);
      setCode(linkCode);
      setStep("code");
      void run(() => verify(linkEmail, linkCode));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function startOAuth(provider: "github" | "google") {
    const pathname = window.location.pathname;
    const nextPath =
      pathname.startsWith("/invite/") || pathname === "/admin" ? pathname : "/auth";
    window.location.assign(`/api/auth/oauth/${provider}/start?next=${encodeURIComponent(nextPath)}`);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (step === "register") {
      void run(async () => {
        await api.register(name, email, password, takeTurnstileToken());
        goToCode(true);
      });
    } else if (step === "code") {
      void run(() => verify(email, code));
    } else if (usePassword) {
      const token = takeTurnstileToken();
      void run(async () => finish((await api.login(email, password, token)).token));
    } else {
      const token = takeTurnstileToken();
      void run(async () => {
        await api.requestLoginCode(email, token);
        goToCode(false);
      });
    }
  }

  function resend() {
    const token = takeTurnstileToken();
    void run(async () => {
      await api.requestLoginCode(email, token);
      setCooldown(RESEND_COOLDOWN_S);
    });
  }

  // Verifying an emailed code needs no bot check; every other submit sends a Turnstile token.
  const submitBlocked = step !== "code" && waitingForCheck;
  const submitLabel = loading
    ? "Please wait..."
    : submitBlocked
      ? "Checking your browser..."
      : step === "register"
      ? "Create Account"
      : step === "code"
        ? codeIsSignup
          ? "Confirm email"
          : "Sign In"
        : usePassword
          ? "Sign In"
          : "Email me a code";

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 py-8">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 shadow-2xl">
        {onBackToLanding && (
          <button
            type="button"
            onClick={onBackToLanding}
            className="mb-5 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to overview
          </button>
        )}

        <div className="mb-6">
          <BrandLogo size="lg" subtitle="Harness-Agnostic Team Memory & Skills (MCP)" />
        </div>

        {headerBanner && <div className="mb-5">{headerBanner}</div>}

        {step !== "code" && (
          <div className="mb-6 grid grid-cols-2 rounded-lg bg-zinc-950 p-1 text-sm">
            {(["login", "register"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setStep(m);
                  setError(null);
                }}
                className={`rounded-md py-1.5 font-medium transition ${
                  step === m ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {m === "login" ? "Sign In" : "Create Account"}
              </button>
            ))}
          </div>
        )}

        {step !== "code" && (oauthProviders.google || oauthProviders.github) && (
          <div className="mb-5">
            <div className="space-y-2.5">
              {oauthProviders.google && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => startOAuth("google")}
                  className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-medium text-white transition hover:border-zinc-600 hover:bg-zinc-800/80 disabled:opacity-50"
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                    />
                    <path
                      fill="#34A853"
                      d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                    />
                  </svg>
                  Continue with Google
                </button>
              )}
              {oauthProviders.github && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => startOAuth("github")}
                  className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-medium text-white transition hover:border-zinc-600 hover:bg-zinc-800/80 disabled:opacity-50"
                >
                  <svg className="h-4 w-4 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fillRule="evenodd"
                      clipRule="evenodd"
                      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
                    />
                  </svg>
                  Continue with GitHub
                </button>
              )}
            </div>
            <div className="relative my-5 flex items-center">
              <div className="flex-grow border-t border-zinc-800" />
              <span className="mx-3 text-xs text-zinc-500">or continue with email</span>
              <div className="flex-grow border-t border-zinc-800" />
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {step === "code" ? (
            <>
              <p className="text-sm text-zinc-300">
                We sent a 6-digit code to <span className="font-medium text-white">{email}</span>. Enter
                it below, or click the link in the email.
              </p>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-400">Code</label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    required
                    autoFocus
                    value={code}
                    // No maxLength: text copied from the email often carries
                    // spaces/newlines, and maxLength would truncate the paste
                    // before the non-digits are stripped (6 digits -> 5).
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="123456"
                    className={`${inputClass} tracking-[0.4em]`}
                  />
                </div>
              </div>
            </>
          ) : (
            <>
              {step === "register" && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-400">Full Name</label>
                  <div className="relative">
                    <User className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
                    <input
                      type="text"
                      required
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Alex Rivera"
                      className={inputClass}
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-400">Email</label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>

              {(step === "register" || usePassword) && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-400">Password</label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
                    <input
                      type={showPassword ? "text" : "password"}
                      required
                      minLength={step === "register" ? 10 : undefined}
                      autoComplete={step === "register" ? "new-password" : "current-password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className={`${inputClass} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      title={showPassword ? "Hide password" : "Show password"}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-zinc-500 transition hover:text-zinc-200"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {step === "register" && (
                    <p className="mt-1.5 text-xs text-zinc-500">
                      At least 10 characters. A short phrase works well. After this you can sign in with
                      a code sent to your email.
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {turnstileSiteKey && (
            <Turnstile ref={turnstileRef} siteKey={turnstileSiteKey} onToken={setTurnstileToken} />
          )}

          <button
            type="submit"
            disabled={loading || submitBlocked}
            className="w-full rounded-lg bg-indigo-500 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
          >
            {submitLabel}
          </button>

          {step === "login" && (
            <button
              type="button"
              onClick={() => {
                setUsePassword((v) => !v);
                setError(null);
              }}
              className="w-full text-center text-xs font-medium text-zinc-400 transition hover:text-white"
            >
              {usePassword ? "Email me a code instead" : "Use password instead"}
            </button>
          )}

          {step === "code" && (
            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() => {
                  setStep(codeIsSignup ? "register" : "login");
                  setError(null);
                }}
                className="font-medium text-zinc-400 transition hover:text-white"
              >
                Use a different email
              </button>
              <button
                type="button"
                disabled={cooldown > 0 || loading || waitingForCheck}
                onClick={resend}
                className="font-medium text-indigo-400 transition hover:text-indigo-300 disabled:text-zinc-600"
              >
                {cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
