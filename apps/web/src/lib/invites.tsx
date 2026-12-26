import { useEffect, useSyncExternalStore } from "react";
import { useAuth } from "./auth.tsx";
import { teamApi, type MyOrgInvite } from "./team-api.tsx";

/* Kullanıcıya gelen, yanıt bekleyen organizasyon davetleri (menü rozeti ve davet kartı ortak kullanır). */

const NONE: MyOrgInvite[] = [];
/** userId ile tutulur: aynı sekmede hesap değişince öncekinin davetleri görünmez. */
let store: { userId: string; list: MyOrgInvite[]; at: number } | null = null;
const listeners = new Set<() => void>();

function set(userId: string, list: MyOrgInvite[]) {
  store = { userId, list, at: Date.now() };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Yanıtlanan daveti listeden düşürür. */
export function dropInvite(id: string) {
  if (store) set(store.userId, store.list.filter((i) => i.id !== id));
}

/** `refreshKey` değiştikçe (ör. sayfa geçişi) en fazla 15 saniyede bir yeniden okunur. */
export function useMyInvites(refreshKey?: string): MyOrgInvite[] {
  const { user } = useAuth();
  const userId = user?.id;
  const current = useSyncExternalStore(subscribe, () => store);
  useEffect(() => {
    if (!userId) return;
    if (store?.userId === userId && Date.now() - store.at < 15_000) return;
    store = { userId, list: store?.userId === userId ? store.list : NONE, at: Date.now() };
    teamApi
      .myInvites()
      .then((list) => store?.userId === userId && set(userId, list))
      .catch(() => {});
  }, [userId, refreshKey]);
  return current && current.userId === userId ? current.list : NONE;
}
