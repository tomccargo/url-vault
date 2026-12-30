import React, { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/** Open modals, innermost last; only the top one handles keys and focus. */
const modalStack: HTMLElement[] = []

/** True while any modal dialog is open (the tree ignores keys then). */
export function isModalOpen(): boolean {
  return modalStack.length > 0
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && el.getAttribute('aria-hidden') !== 'true',
  )
}

interface ModalProps {
  isOpen: boolean
  /** Called on Escape (unless `preventClose`). */
  onClose: () => void
  /** Visible heading; also the dialog's accessible name. */
  title: React.ReactNode
  /** `alertdialog` for confirmations of destructive actions. */
  role?: 'dialog' | 'alertdialog'
  /** Element to focus when the dialog opens; default: the first focusable element. */
  initialFocusRef?: React.RefObject<HTMLElement | null>
  /** While true, Escape does not close (e.g. during a pending RPC). */
  preventClose?: boolean
  /** Extra classes for the panel (size). */
  panelClassName?: string
  /** Optional id of an element inside that describes the dialog (`aria-describedby`). */
  describedById?: string
  /** Optional header node placed beside the title (e.g. an icon or close button). */
  headerAddon?: React.ReactNode
  children: React.ReactNode
}

/**
 * The shared modal shell, following the WAI-ARIA APG modal dialog pattern
 * (https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/): `role="dialog"`
 * (or `alertdialog`) with `aria-modal="true"` and `aria-labelledby` on its
 * title; focus moves inside on open; Tab and Shift+Tab wrap inside; focus
 * that escapes is pulled back; Escape closes; on close focus returns to the
 * element that opened it (or to the tree when that element is gone).
 * Rendered in a portal on `document.body`, outside the tree's DOM.
 */
export function Modal(props: ModalProps) {
  if (!props.isOpen) return null
  return <OpenModal {...props} />
}

function OpenModal({
  onClose,
  title,
  role = 'dialog',
  initialFocusRef,
  preventClose,
  panelClassName = 'max-w-sm',
  describedById,
  headerAddon,
  children,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  const preventCloseRef = useRef(preventClose)
  onCloseRef.current = onClose
  preventCloseRef.current = preventClose

  // Register, focus inside, and restore focus on close.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const opener = document.activeElement as HTMLElement | null
    modalStack.push(panel)

    const target = initialFocusRef?.current ?? focusableIn(panel)[0] ?? panel
    target.focus({ preventScroll: true })

    return () => {
      const at = modalStack.indexOf(panel)
      if (at !== -1) modalStack.splice(at, 1)
      const fallback = document.querySelector<HTMLElement>('[role="tree"]')
      const back = opener && opener.isConnected && opener !== document.body ? opener : fallback
      back?.focus({ preventScroll: true })
    }
    // Run once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keep focus inside the top-most dialog.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const panel = panelRef.current
      if (!panel || modalStack[modalStack.length - 1] !== panel) return
      if (e.target instanceof Node && !panel.contains(e.target)) {
        ;(focusableIn(panel)[0] ?? panel).focus({ preventScroll: true })
      }
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const panel = panelRef.current
    if (!panel || modalStack[modalStack.length - 1] !== panel) return
    // Keys typed in a dialog never reach handlers behind it (the tree).
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (!preventCloseRef.current) onCloseRef.current()
      return
    }
    if (e.key === 'Tab') {
      const items = focusableIn(panel)
      if (items.length === 0) {
        e.preventDefault()
        panel.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedById}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={`bg-white rounded-lg shadow-xl w-full outline-hidden ${panelClassName}`}
      >
        <div className="flex items-center justify-between gap-2 px-6 pt-5">
          <h2 id={titleId} className="text-lg font-bold text-gray-900">
            {title}
          </h2>
          {headerAddon}
        </div>
        <div className="px-6 pb-6 pt-3">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
