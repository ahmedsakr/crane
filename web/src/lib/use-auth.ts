import { useSyncExternalStore } from "react";
import { canAdminister } from "@crane/contracts";
import { api } from "./api";
import { createAuthStore, onSignInRequired } from "./auth";

/** The app's one session store. Any call the gate refuses marks it signed out. */
export const authStore = createAuthStore({ session: api.session, signOut: api.signOut });
onSignInRequired(() => authStore.refused());

/**
 * Who is signed in on this device, and whether sign-in is required at all. `status` is null until the first answer.
 * `admin` says whether they may change admin-only settings, which the API also enforces.
 */
export function useAuth() {
  // The server snapshot is the same unknown-until-answered state, so components that read it can render to HTML.
  const { status, error } = useSyncExternalStore(authStore.subscribe, authStore.get, authStore.get);
  return {
    status,
    error,
    operator: status?.operator ?? null,
    admin: canAdminister(status),
    refresh: authStore.refresh,
    signOut: authStore.signOut,
    setOperator: authStore.setOperator,
  };
}
