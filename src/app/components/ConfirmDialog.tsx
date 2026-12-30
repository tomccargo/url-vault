import React, { useId, useRef } from 'react'
import { Modal } from './Modal'

interface ConfirmDialogProps {
  isOpen: boolean
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  isDestructive?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Confirmation dialog on the shared {@link Modal} shell. A destructive
 * confirmation is an `alertdialog` whose initial focus is the safe Cancel
 * button, so a stray Enter never deletes anything.
 */
export function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  isDestructive = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const messageId = useId()

  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      title={title}
      role={isDestructive ? 'alertdialog' : 'dialog'}
      describedById={messageId}
      initialFocusRef={isDestructive ? cancelRef : confirmRef}
    >
      <p id={messageId} className="text-gray-600 mb-6">
        {message}
      </p>
      <div className="flex justify-end space-x-3">
        <button
          ref={cancelRef}
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-md transition-colors"
        >
          {cancelLabel}
        </button>
        <button
          ref={confirmRef}
          type="button"
          onClick={onConfirm}
          className={`px-4 py-2 text-sm font-medium text-white rounded-md transition-colors ${
            isDestructive ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
          }`}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  )
}
