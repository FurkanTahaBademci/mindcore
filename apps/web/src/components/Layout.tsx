import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { useAuth } from "../lib/auth.tsx";
import { useTheme } from "../lib/theme.tsx";
import { Button, Icon, Logo, type IconName } from "./ui.tsx";

export function Brand({ to = "/" }: { to?: string }) {
  return (
    <Link to={to} className="brand" aria-label="MINDCORE ana sayfa">
      <Logo />
      MINDCORE
    </Link>
  );
}

export function ThemeToggle() {
  const { resolved, toggle } = useTheme();
  const label = resolved === "dark" ? "Açık temaya geç" : "Koyu temaya geç";
  return <Button variant="ghost" icon={resolved === "dark" ? "sun" : "moon"} onClick={toggle} aria-label={label} title={label} />;
}

/** Kimlik gerektiren rotalar. Oturum yoksa dönüş yolu korunarak girişe yönlendirir. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { state, refresh } = useAuth();
  const location = useLocation();
  if (state.status === "loading") return <FullscreenLoader />;
  if (state.status === "error") {
    return (
      <div className="loader-screen">
        <div className="state state-center">
          <h3>Sunucuya bağlanılamadı</h3>
          <p>{state.message}</p>
          <Button onClick={() => void refresh()}>Tekrar dene</Button>
        </div>
      </div>
    );
  }
  if (state.status === "anonymous") {
    const from = location.pathname + location.search;
    return <Navigate to="/login" replace state={{ from, reason: state.reason }} />;
  }
  return <>{children}</>;
}

export function FullscreenLoader() {
  return (
    <div className="loader-screen" aria-busy="true">
      <span className="spinner" aria-hidden="true" />
      <span className="sr-only">Yükleniyor…</span>
    </div>
  );
}

const NAV: { to: string; label: string; icon: IconName; end?: boolean }[] = [
  { to: "/dashboard", label: "Genel bakış", icon: "home" },
  { to: "/memories", label: "Hafıza", icon: "memory" },
  { to: "/projects", label: "Projeler", icon: "folder" },
  { to: "/keys", label: "API anahtarları", icon: "key" },
];

function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toLocaleUpperCase("tr-TR") || "?";
}

function UserMenu() {
  const { user, logout } = useAuth();
  const { resolved, toggle } = useTheme();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;
  return (
    <div className="sidebar-foot" ref={wrap}>
      {open && (
        <div className="menu" role="menu" aria-label="Kullanıcı menüsü">
          <Link role="menuitem" className="menu-item" to="/account" onClick={() => setOpen(false)}>
            Hesap
            <Icon name="user" size={16} />
          </Link>
          <Link role="menuitem" className="menu-item" to="/welcome" onClick={() => setOpen(false)}>
            Kurulum rehberi
            <Icon name="rocket" size={16} />
          </Link>
          <button role="menuitem" className="menu-item" onClick={toggle}>
            {resolved === "dark" ? "Açık tema" : "Koyu tema"}
            <Icon name={resolved === "dark" ? "sun" : "moon"} size={16} />
          </button>
          <div className="menu-sep" />
          <button
            role="menuitem"
            className="menu-item"
            onClick={async () => {
              await logout();
              navigate("/login", { replace: true });
            }}
          >
            Çıkış yap
            <Icon name="logout" size={16} />
          </button>
        </div>
      )}
      <button className="user-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">
          {initials(user.displayName || user.email)}
        </span>
        <span className="who">
          <strong>{user.displayName || user.email}</strong>
          <span>{user.email}</span>
        </span>
      </button>
    </div>
  );
}

export function AppShell() {
  const { user } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  // Sayfa değişince mobil menüyü kapat ve odağı içeriğe taşı (ekran okuyucular için).
  useEffect(() => {
    setNavOpen(false);
    mainRef.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setNavOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navOpen]);

  return (
    <div className="shell" data-nav={navOpen ? "open" : "closed"}>
      <a className="skip-link" href="#main">
        İçeriğe geç
      </a>
      <aside className="sidebar" id="sidebar" aria-label="Ana menü">
        <Brand to="/dashboard" />
        <nav className="nav">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}>
              <Icon name={n.icon} />
              {n.label}
            </NavLink>
          ))}
          {user?.isAdmin && (
            <>
              <div className="nav-sep" />
              <NavLink to="/admin">
                <Icon name="shield" />
                Yönetim
              </NavLink>
            </>
          )}
        </nav>
        <UserMenu />
      </aside>
      {navOpen && <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />}
      <div style={{ minWidth: 0 }}>
        <header className="topbar">
          <Button
            variant="ghost"
            icon={navOpen ? "close" : "menu"}
            aria-label={navOpen ? "Menüyü kapat" : "Menüyü aç"}
            aria-expanded={navOpen}
            aria-controls="sidebar"
            onClick={() => setNavOpen((o) => !o)}
          />
          <Brand to="/dashboard" />
          <span className="grow" />
          <ThemeToggle />
        </header>
        <main className="main" id="main" ref={mainRef} tabIndex={-1} style={{ outline: "none" }}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function PageHead({ title, lede, actions }: { title: string; lede?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {lede && <p>{lede}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}
