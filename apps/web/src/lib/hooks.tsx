import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "./api.tsx";

export type Async<T> =
  | { status: "loading"; data?: T }
  | { status: "error"; error: string; data?: T }
  | { status: "ready"; data: T };

/** Bir veri kaynağını yükler; `reload` ile yeniler, `setData` ile yerel güncelleme yapar. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<Async<T>>({ status: "loading" });
  const seq = useRef(0);

  const load = useCallback(async () => {
    const id = ++seq.current;
    setState((s) => ({ status: "loading", data: s.data }));
    try {
      const data = await fn();
      if (id === seq.current) setState({ status: "ready", data });
    } catch (err) {
      if (id === seq.current) setState((s) => ({ status: "error", error: errorMessage(err), data: s.data }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    void load();
  }, [load]);

  const setData = useCallback((update: (d: T) => T) => {
    setState((s) => (s.status === "ready" ? { status: "ready", data: update(s.data) } : s));
  }, []);

  return { state, reload: load, setData };
}

/** Sayfa başlığı. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · MINDCORE` : "MINDCORE";
  }, [title]);
}
