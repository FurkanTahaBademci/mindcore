import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, setUnauthorizedHandler, type Me, type User } from "./api.tsx";

type AuthState =
  | { status: "loading" }
  | { status: "anonymous"; reason?: "expired" | "suspended" }
  | { status: "authenticated"; me: Me }
  | { status: "error"; message: string };

interface AuthValue {
  state: AuthState;
  me: Me | null;
  user: User | null;
  /** /v1/me'yi yeniden yükler (giriş, davet kabulü sonrası). */
  refresh: () => Promise<Me | null>;
  /** Sunucudan dönen güncel hesabı yerleştirir (ad değişikliği sonrası; menü ve sayfalar hemen yenilenir). */
  setMe: (me: Me) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const refresh = useCallback(async () => {
    try {
      const me = await api.me();
      setState({ status: "authenticated", me });
      return me;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setState({ status: "anonymous", reason: err.code === "account_suspended" ? "suspended" : undefined });
        return null;
      }
      setState({ status: "error", message: (err as Error).message });
      return null;
    }
  }, []);

  // Bu arada oturum kapandıysa yeniden açılmış gibi gösterme.
  const setMe = useCallback((me: Me) => {
    setState((s) => (s.status === "authenticated" ? { status: "authenticated", me } : s));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    setUnauthorizedHandler((reason) => setState({ status: "anonymous", reason }));
    return () => setUnauthorizedHandler(null);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setState({ status: "anonymous" });
    }
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      state,
      me: state.status === "authenticated" ? state.me : null,
      user: state.status === "authenticated" ? state.me.user : null,
      refresh,
      setMe,
      logout,
    }),
    [state, refresh, setMe, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth, AuthProvider içinde kullanılmalı");
  return ctx;
}

/** Oturum açık sayfalarda kullanılır; korumalı rota bunu garanti eder. */
export function useMe(): Me {
  const { me } = useAuth();
  if (!me) throw new Error("Oturum yok");
  return me;
}
