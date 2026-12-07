import { ADMIN_ONLY, type AdminOnlySetting } from "@crane/contracts";

/** Why a control is missing or turned off for this operator, in the same words the API refuses with. */
export function AdminOnlyNote({ setting, className = "muted admin-only-note" }: { setting: AdminOnlySetting; className?: string }) {
  return <span className={className} role="note">{ADMIN_ONLY[setting]}</span>;
}
