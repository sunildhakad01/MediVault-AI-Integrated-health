import * as React from 'react';
import dynamic from 'next/dynamic';

// The dialog (Radix) is downloaded the first time a confirmation is asked, not with the page
// (Phase 8.10 budget).
const ConfirmDialog = dynamic(() => import('./overlay').then((m) => m.ConfirmDialog), { ssr: false });

export interface ConfirmRequest {
  title: React.ReactNode;
  description: React.ReactNode;
  /** Names the subject: "Revoke Dr. Rao's access", "Deactivate Asha Verma's account". */
  confirmLabel: string;
  destructive?: boolean;
  /** Runs inside the dialog: it stays open (busy) until this resolves and shows its error if it throws. */
  action: () => Promise<void> | void;
}

/**
 * In-app confirmation for destructive or irreversible actions (brief §6 Phase 8.9; replaces
 * window.confirm). Usage: `const [ask, dialog] = useConfirmAction();` render `dialog`, then
 * `ask({ title, description, confirmLabel, action })`.
 */
export function useConfirmAction(): [(req: ConfirmRequest) => void, React.ReactElement | null] {
  const [req, setReq] = React.useState<ConfirmRequest | null>(null);
  const element = req ? (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && setReq(null)}
      title={req.title}
      description={req.description}
      confirmLabel={req.confirmLabel}
      destructive={req.destructive ?? true}
      onConfirm={async () => {
        await req.action();
      }}
    />
  ) : null;
  return [setReq, element];
}
