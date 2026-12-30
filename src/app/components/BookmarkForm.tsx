import React, { useState, useId, useRef } from 'react'
import { Bookmark } from '../../core/data/types'
import { isAllowedBookmarkUrl } from '../../core/data/url-policy'
import { Modal } from './Modal'

interface BookmarkFormProps {
  isOpen: boolean
  initialData?: Partial<Bookmark>
  title: string
  onSave: (data: Partial<Bookmark>) => void
  onCancel: () => void
}

/** Bookmark edit dialog on the shared {@link Modal} shell. */
export function BookmarkForm({ isOpen, initialData, title, onSave, onCancel }: BookmarkFormProps) {
  const urlRef = useRef<HTMLInputElement>(null)
  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      title={title}
      initialFocusRef={urlRef}
      panelClassName="max-w-md"
    >
      <BookmarkFormBody
        urlRef={urlRef}
        initialData={initialData}
        onSave={onSave}
        onCancel={onCancel}
      />
    </Modal>
  )
}

/** Mounted on every opening, so the fields start from `initialData`. */
function BookmarkFormBody({
  urlRef,
  initialData,
  onSave,
  onCancel,
}: {
  urlRef: React.RefObject<HTMLInputElement | null>
  initialData?: Partial<Bookmark>
  onSave: (data: Partial<Bookmark>) => void
  onCancel: () => void
}) {
  const [url, setUrl] = useState(initialData?.url ?? '')
  const [bookmarkTitle, setBookmarkTitle] = useState(initialData?.title ?? '')
  const [tags, setTags] = useState(initialData?.tags?.join(', ') ?? '')
  const [notes, setNotes] = useState(initialData?.notes ?? '')
  const [urlError, setUrlError] = useState<string | null>(null)
  const ids = { url: useId(), title: useId(), tags: useId(), notes: useId(), urlError: useId() }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!isAllowedBookmarkUrl(url.trim())) {
      setUrlError('Only http and https links can be bookmarked.')
      urlRef.current?.focus()
      return
    }
    onSave({
      url: url.trim(),
      title: bookmarkTitle,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t !== ''),
      notes,
    })
  }

  const inputClass =
    'w-full px-3 py-2 border rounded-md focus:ring-2 focus:ring-blue-500 outline-hidden'

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor={ids.url} className="block text-sm font-medium text-gray-700 mb-1">
          URL
        </label>
        <input
          ref={urlRef}
          id={ids.url}
          type="url"
          required
          className={inputClass}
          value={url}
          aria-invalid={urlError ? true : undefined}
          aria-describedby={urlError ? ids.urlError : undefined}
          onChange={(e) => {
            setUrl(e.target.value)
            setUrlError(null)
          }}
        />
        {urlError && (
          <p id={ids.urlError} className="mt-1 text-xs text-red-600">
            {urlError}
          </p>
        )}
      </div>
      <div>
        <label htmlFor={ids.title} className="block text-sm font-medium text-gray-700 mb-1">
          Title
        </label>
        <input
          id={ids.title}
          type="text"
          required
          className={inputClass}
          value={bookmarkTitle}
          onChange={(e) => setBookmarkTitle(e.target.value)}
        />
      </div>
      <div>
        <label htmlFor={ids.tags} className="block text-sm font-medium text-gray-700 mb-1">
          Tags (comma separated)
        </label>
        <input
          id={ids.tags}
          type="text"
          className={inputClass}
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder="work, personal, reference"
        />
      </div>
      <div>
        <label htmlFor={ids.notes} className="block text-sm font-medium text-gray-700 mb-1">
          Notes
        </label>
        <textarea
          id={ids.notes}
          className={`${inputClass} h-24 resize-none`}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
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
