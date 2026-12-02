import { normalizeUsername, type AfterMergeEditor, type AfterMergeView, type EventActor } from "@crane/contracts";
import type { Store } from "@crane/storage";
import { AccessError } from "./access-errors.js";
import { iso, requireAdmin, type AccessDeps } from "./access-rules.js";

/**
 * Who may change a repo's after-merge steps. The steps run merged code with
 * the factory's credentials after every merge, so changing them is limited to
 * the host, admins, and operators an admin grants for that repo. Every check
 * reads the operator's current role and grants, so a removal or demotion takes
 * effect on the next request.
 */

export const NOT_AN_EDITOR = "Only admins and this repo's after-merge editors can change its after-merge steps";
export const ONLY_ADMINS_CHOOSE_EDITORS = "Only admins can choose after-merge editors";
const RECENT_CHANGES = 20;

export function canChangeAfterMerge(store: Store, actor: EventActor | null, repoId: string): boolean {
  if (!actor) return false;
  if (actor.kind === "host") return true;
  if (actor.kind !== "operator") return false;
  const operator = store.access.operatorById(actor.id);
  if (!operator) return false;
  return operator.role === "admin" || store.afterMerge.isEditor(repoId, operator.id);
}

export function requireAfterMergeEditor(store: Store, actor: EventActor | null, repoId: string): void {
  if (!canChangeAfterMerge(store, actor, repoId)) throw new AccessError(403, NOT_AN_EDITOR);
}

/** The host counts as an admin, as in requireAdmin. */
function canManageEditors(store: Store, actor: EventActor | null): boolean {
  if (!actor) return false;
  try {
    requireAdmin(store, actor);
    return true;
  } catch {
    return false;
  }
}

/** Only who acted, so a later rename or removal doesn't change the record. */
export function snapshot(by: EventActor): EventActor {
  return by.kind === "operator" ? { kind: "operator", id: by.id, name: by.name } : { kind: "host", name: by.name };
}

function needRepoId(store: Store, repoId: string): string {
  const repo = typeof repoId === "string" ? store.getRepo(repoId) : null;
  if (!repo) throw new Error(`No repo ${String(repoId)}`);
  return repo.id;
}

function needOperatorNamed(store: Store, username: unknown) {
  const operator = typeof username === "string" ? store.access.operatorByUsername(normalizeUsername(username)) : null;
  if (!operator) throw new Error(`No operator ${String(username)}`);
  return operator;
}

type EditorChange = "granted" | "revoked";

/** Checks `by` is an admin and applies the change in one immediate transaction, then logs it. */
function changeEditor(deps: AccessDeps, by: EventActor, input: { repoId: string; username: unknown }, action: EditorChange): AfterMergeEditor[] {
  const { store } = deps;
  return store.transaction(() => {
    requireAdmin(store, by, ONLY_ADMINS_CHOOSE_EDITORS);
    const repoId = needRepoId(store, input.repoId);
    const operator = needOperatorNamed(store, input.username);
    const actor = snapshot(by);
    const at = iso(deps.now());
    if (action === "granted") {
      if (operator.role === "admin") throw new Error(`${operator.username} is an admin and can already change after-merge steps`);
      if (!store.afterMerge.grant(repoId, operator.id, actor, at)) return store.afterMerge.editors(repoId);
    } else if (!store.afterMerge.revoke(repoId, operator.id)) {
      throw new Error(`${operator.username} isn't an after-merge editor for this repo`);
    }
    store.afterMerge.recordChange(repoId, actor, action, `${action === "granted" ? "Granted" : "Revoked"} ${operator.username}`, at);
    return store.afterMerge.editors(repoId);
  }, { immediate: true });
}

/** Admins only. Granting someone who is already an editor changes nothing and logs nothing. */
export function grantEditor(deps: AccessDeps, by: EventActor, repoId: string, username: unknown): AfterMergeEditor[] {
  return changeEditor(deps, by, { repoId, username }, "granted");
}

/** Admins only. Takes effect on the operator's next request. */
export function revokeEditor(deps: AccessDeps, by: EventActor, repoId: string, username: unknown): AfterMergeEditor[] {
  return changeEditor(deps, by, { repoId, username }, "revoked");
}

/** Everything the after-merge sheet shows, with what this actor may do. */
export function afterMergeView(store: Store, actor: EventActor | null, repoId: string): AfterMergeView {
  const id = needRepoId(store, repoId);
  return {
    config: store.afterMerge.config(id),
    proposal: store.afterMerge.latestForRepo(id),
    editors: store.afterMerge.editors(id),
    canChange: canChangeAfterMerge(store, actor, id),
    canManageEditors: canManageEditors(store, actor),
    recentChanges: store.afterMerge.changes(id, RECENT_CHANGES),
  };
}
