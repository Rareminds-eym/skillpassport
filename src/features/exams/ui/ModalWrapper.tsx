import React from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import * as Dialog from '@radix-ui/react-dialog';

interface ModalWrapperProps {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  isOpen: boolean;
  onClose: () => void;
  size?: "lg" | "2xl" | "4xl" | "5xl" | "full";
}

const ModalWrapper: React.FC<ModalWrapperProps> = ({ title, subtitle, children, footer, isOpen, onClose, size = "2xl" }) => {
  if (!isOpen) return null;

  const sizeClasses: Record<string, string> = {
    lg: "max-w-lg",
    "2xl": "max-w-2xl",
    "4xl": "max-w-4xl",
    "5xl": "max-w-5xl",
    full: "max-w-[95vw]",
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-gray-900/60 backdrop-blur-sm" />
        <Dialog.Content aria-describedby={subtitle ? "exam-dialog-description" : undefined} className={`fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 ${sizeClasses[size]} overflow-hidden rounded-2xl bg-white shadow-2xl max-h-[calc(100dvh-2rem)] flex flex-col`}>
          <div className="flex items-start justify-between border-b border-gray-100 px-4 py-4 sm:px-6 sm:py-5 flex-shrink-0">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="break-words text-xl font-semibold text-gray-900">{title}</Dialog.Title>
              {subtitle && <Dialog.Description id="exam-dialog-description" className="mt-1 text-sm text-gray-500">{subtitle}</Dialog.Description>}
            </div>
            <Dialog.Close aria-label="Close dialog" className="ml-4 rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
              <XMarkIcon className="h-5 w-5" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="p-4 sm:p-6">{children}</div>
          </div>
          {footer && <div className="shrink-0 border-t border-gray-200 bg-white px-4 py-4 sm:px-6">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default ModalWrapper;
