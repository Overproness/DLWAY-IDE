"use client";

// The row above a drive source: which account is being read, and switching, adding or disconnecting accounts.

import type { ReactNode } from "react";
import type { DriveAccount } from "@/lib/cloudDrive/types";
import { HubButton, Spacer, hubSelectClass } from "../ui/hub";

export function DriveAccountBar({
  accounts,
  activeId,
  onSelect,
  onAdd,
  addDisabled,
  actions,
}: {
  accounts: DriveAccount[];
  activeId: string;
  onSelect: (id: string) => void;
  onAdd: () => void;
  addDisabled?: boolean;
  /** Disconnect and the like, which differ between the drives. */
  actions: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Account" className={hubSelectClass} value={activeId} onChange={(e) => onSelect(e.target.value)}>
        {accounts.map((account) => (
          <option key={account.id} value={account.id}>
            {account.label}
            {account.remember ? "" : " (this tab only)"}
          </option>
        ))}
      </select>
      <HubButton variant="text" size="xs" onClick={onAdd} disabled={addDisabled}>
        Use another account
      </HubButton>
      <Spacer />
      {actions}
    </div>
  );
}
