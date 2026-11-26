import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useReturnFocus } from "../../hooks/useReturnFocus";

// On Radix (as components/ui/overlay.tsx): focus moves in and is trapped, Escape and a click
// outside close it, focus returns to the opener, and the page behind is inert.
export const Modal = ({ isOpen, onClose, title, children, size = "medium" }) => {
  const returnFocus = useReturnFocus();
  const sizeClasses = {
    small: "max-w-md",
    medium: "max-w-lg",
    large: "max-w-4xl",
    xl: "max-w-6xl",
  };

  return (
    <DialogPrimitive.Root open={!!isOpen} onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 overflow-y-auto bg-gray-900/60 backdrop-blur-sm">
          <div className="flex min-h-full items-center justify-center px-4 py-8">
            <DialogPrimitive.Content
              {...returnFocus}
              aria-describedby={undefined}
              className={`w-full ${sizeClasses[size]} bg-white rounded-2xl px-4 pt-6 pb-4 text-left shadow-2xl sm:p-8 focus-visible:outline-none`}
            >
              {title ? (
                <div className="mb-5 pb-4 border-b border-gray-100">
                  <DialogPrimitive.Title className="text-xl font-bold text-gray-900">{title}</DialogPrimitive.Title>
                </div>
              ) : (
                <DialogPrimitive.Title className="sr-only">Dialog</DialogPrimitive.Title>
              )}
              {children}
            </DialogPrimitive.Content>
          </div>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

// The same Radix behaviour for dialogs that draw their own panel: the panel's classes come in
// `className`, and its heading is a `ModalTitle` (named for screen readers).
export const ModalShell = ({ isOpen, onClose, className, children }) => {
  const returnFocus = useReturnFocus();
  return (
    <DialogPrimitive.Root open={!!isOpen} onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 overflow-y-auto bg-gray-900/60 backdrop-blur-sm">
          <div className="flex min-h-full items-center justify-center px-4 py-8">
            <DialogPrimitive.Content {...returnFocus} aria-describedby={undefined} className={className}>
              {children}
            </DialogPrimitive.Content>
          </div>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

export const ModalTitle = DialogPrimitive.Title;
