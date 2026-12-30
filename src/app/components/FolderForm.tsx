import React, { useState, useId, useRef } from 'react'
import { Modal } from './Modal'

interface FolderFormProps {
  isOpen: boolean
  initialName?: string
  title: string
  onSave: (name: string) => void
  onCancel: () => void
}

/** Folder name dialog (new folder, new subfolder, rename) on the shared {@link Modal} shell. */
export function FolderForm({ isOpen, initialName = '', title, onSave, onCancel }: FolderFormProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <Modal isOpen={isOpen} onClose={onCancel} title={title} initialFocusRef={inputRef}>
      <FolderFormBody
        inputRef={inputRef}
        initialName={initialName}
        onSave={onSave}
        onCancel={onCancel}
      />
    </Modal>
  )
}

/** Mounted on every opening, so the field starts from `initialName` before it gets focus. */
function FolderFormBody({
  inputRef,
  initialName,
  onSave,
  onCancel,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  initialName: string
  onSave: (name: string) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initialName)
  const inputId = useId()

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    onSave(name)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor={inputId} className="block text-sm font-medium text-gray-700 mb-1">
          Folder Name
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          required
          className="w-full px-3 py-2 border rounded-md focus:ring-2 focus:ring-blue-500 outline-hidden"
          value={name}
          onChange={(e) => setName(e.target.value)}
          // Select the pre-filled suggestion so typing replaces it immediately.
          onFocus={(e) => e.target.select()}
        />
      </div>
      <div className="flex justify-end space-x-3 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 rounded-md transition-colors"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors"
        >
          Save
        </button>
      </div>
    </form>
  )
}
