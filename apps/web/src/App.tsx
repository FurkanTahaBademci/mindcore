import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AuthProvider, useAuth } from "./lib/auth.tsx";
import { ThemeProvider } from "./lib/theme.tsx";
import { AppShell, RequireAuth } from "./components/Layout.tsx";
import { ToastProvider } from "./components/ui.tsx";
import { InviteAccept, Landing, Login, NotFound } from "./pages/Public.tsx";
import { Register } from "./pages/Register.tsx";
import { Dashboard } from "./pages/Dashboard.tsx";
import { Memories, MemoryDetail } from "./pages/Memories.tsx";
import { Projects } from "./pages/Projects.tsx";
import { CodeGraph, CodeGraphHome, CodeGraphRedirect } from "./pages/CodeGraph.tsx";
import { Tasks } from "./pages/Tasks.tsx";
import { Team } from "./pages/Team.tsx";
import { Connect } from "./pages/Connect.tsx";
import { Consent } from "./pages/Consent.tsx";
import { Account } from "./pages/Account.tsx";
import { Admin } from "./pages/Admin.tsx";
import { Onboarding } from "./pages/Onboarding.tsx";

/** Yönetici olmayanlar için /admin yokmuş gibi davranır. */
function RequireAdmin({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (!user?.isAdmin) return <Navigate to="/404" replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/invite/:token" element={<InviteAccept />} />
              <Route path="/connect/:id" element={<Consent />} />
              <Route
                element={
                  <RequireAuth>
                    <AppShell />
                  </RequireAuth>
                }
              >
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/memories" element={<Memories />} />
                <Route path="/memories/:id" element={<MemoryDetail />} />
                <Route path="/projects" element={<Projects />} />
                <Route path="/projects/:id/graph" element={<CodeGraphRedirect />} />
                <Route path="/graph" element={<CodeGraphHome />} />
                <Route path="/graph/:id" element={<CodeGraph />} />
                <Route path="/tasks" element={<Tasks />} />
                <Route path="/team" element={<Team />} />
                <Route path="/connect" element={<Connect />} />
                <Route path="/keys" element={<Navigate to="/account" replace />} />
                <Route path="/account" element={<Account />} />
                <Route path="/welcome" element={<Onboarding />} />
                <Route
                  path="/admin"
                  element={
                    <RequireAdmin>
                      <Admin />
                    </RequireAdmin>
                  }
                />
              </Route>
              <Route path="*" element={<NotFound />} />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
