import React, { useState, useRef, useMemo } from 'react'
import { useStore } from '../../app/store'
import { useMessaging } from '../../app/hooks/useMessaging'
import { useSession } from '../../app/hooks/useSession'
import { exportToHtml, parseHtmlBookmarks } from '../../core/data/html-codec'
import { rpcCall, HEAVY_RPC_TIMEOUT_MS } from '../../core/messaging/rpc'
import {
  MessageType,
  VaultExportResult,
  VaultImportResult,
  VaultImportHtmlRequest,
} from '../../core/messaging/protocol'
import { errorText, isRpcTimeout } from '../../app/utils/rpcErrors'
import { liveVaultData } from '../../app/utils/liveVault'

/** A problem with the pasted or selected HTML itself; its message is shown as is. */
class HtmlParseError extends Error {}
import {
  Download,
  Upload,
  FileText,
  FileCode,
  ShieldCheck,
  AlertTriangle,
  Copy,
  Check,
  Eye,
  EyeOff,
} from 'lucide-react'

export function ImportExportSection() {
  const status = useStore((state) => state.status)
  const vault = useStore((state) => state.vault)
  const addToast = useStore((state) => state.addToast)
  const { port } = useMessaging()

  // Import HTML state
  const [htmlImportText, setHtmlImportText] = useState('')
  const htmlFileInputRef = useRef<HTMLInputElement>(null)
  const [htmlLoading, setHtmlLoading] = useState(false)
  const [htmlError, setHtmlError] = useState<string | null>(null)
  const [htmlSuccess, setHtmlSuccess] = useState<string | null>(null)

  // Encrypted Backup state
  const [backupLoading, setBackupLoading] = useState(false)
  const [backupError, setBackupError] = useState<string | null>(null)
  const [backupSuccess, setBackupSuccess] = useState<string | null>(null)
  const [backupBlobText, setBackupBlobText] = useState('')
  const [showBackupBlob, setShowBackupBlob] = useState(false)
  const [copiedBlob, setCopiedBlob] = useState(false)

  // Restore state
  const [restoreData, setRestoreData] = useState('')
  const restoreFileInputRef = useRef<HTMLInputElement>(null)
  const [restoreLoading, setRestoreLoading] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [restoreSuccess, setRestoreSuccess] = useState<string | null>(null)
  const [restorePassword, setRestorePassword] = useState('')
  const { restoreFromFile } = useSession()

  // Plaintext views never show deleted items (tombstones or implicitly deleted descendants).
  const liveVault = useMemo(() => (vault ? liveVaultData(vault) : null), [vault])

  // Plaintext Export state
  const [showPlainJson, setShowPlainJson] = useState(false)
  const [showPlainHtml, setShowPlainHtml] = useState(false)

  if (status === 'locked') {
    return (
      <div className="rounded-lg bg-amber-50 border border-amber-200 p-6">
        <div className="flex items-start">
          <AlertTriangle className="w-6 h-6 text-amber-600 mr-3 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-base font-semibold text-amber-900">Vault is Locked</h3>
            <p className="mt-1 text-sm text-amber-700">
              You must unlock your vault in the popup or sidebar before you can import bookmarks or
              export data.
            </p>
          </div>
        </div>
      </div>
    )
  }

  // --- HTML Import Handler ---
  const handleImportHtml = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!port) return
    setHtmlError(null)
    setHtmlSuccess(null)

    let htmlContent = htmlImportText.trim()
    const file = htmlFileInputRef.current?.files?.[0]

    if (file) {
      setHtmlLoading(true)
      try {
        htmlContent = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as string)
          reader.onerror = () => reject(new Error('Failed to read selected file'))
          reader.readAsText(file)
        })
      } catch {
        setHtmlError('The selected file could not be read.')
        setHtmlLoading(false)
        return
      }
    }

    if (!htmlContent) {
      setHtmlError('Please select an HTML file or paste bookmark HTML content.')
      return
    }

    setHtmlLoading(true)
    try {
      const parsedTree = parseHtmlBookmarks(htmlContent)
      if (parsedTree.length === 0) {
        throw new HtmlParseError('No valid bookmarks or folders found in the HTML.')
      }

      const result = await rpcCall<VaultImportHtmlRequest, VaultImportResult>(
        port,
        MessageType.VAULT_IMPORT_HTML,
        { tree: parsedTree },
        HEAVY_RPC_TIMEOUT_MS,
      )

      if (result.success) {
        const skipped = result.skipped ?? 0
        const skippedText =
          skipped > 0
            ? ` ${skipped} entr${skipped === 1 ? 'y was' : 'ies were'} skipped (duplicates or links that are not http or https).`
            : ''
        addToast(`Bookmarks imported.${skipped > 0 ? ` ${skipped} skipped.` : ''}`, 'success')
        setHtmlSuccess(`Bookmarks successfully imported and merged into your vault!${skippedText}`)
        setHtmlImportText('')
        if (htmlFileInputRef.current) htmlFileInputRef.current.value = ''
      } else {
        setHtmlError('The bookmarks could not be imported. Try again.')
      }
    } catch (err) {
      setHtmlError(
        err instanceof HtmlParseError
          ? err.message
          : isRpcTimeout(err)
            ? 'The import did not finish in time. Check the vault before importing again, to avoid duplicates.'
            : 'The bookmarks could not be imported. Try again.',
      )
    } finally {
      setHtmlLoading(false)
    }
  }

  // --- Encrypted Backup Handlers ---
  const handleDownloadBackup = async () => {
    if (!port) return
    setBackupLoading(true)
    setBackupError(null)
    setBackupSuccess(null)
    try {
      const result = await rpcCall<null, VaultExportResult>(port, MessageType.VAULT_EXPORT, null)
      const file = new Blob([result.blob], { type: 'application/json' })
      const url = URL.createObjectURL(file)
      const a = document.createElement('a')
      a.href = url
      a.download = `url-vault-backup-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      setBackupSuccess('Encrypted backup downloaded. It is protected by your master password.')
      addToast('Encrypted backup downloaded', 'success')
    } catch {
      setBackupError('The backup could not be created. Try again.')
    } finally {
      setBackupLoading(false)
    }
  }

  const handleGenerateBackupBlob = async () => {
    if (!port) return
    setBackupLoading(true)
    setBackupError(null)
    setBackupSuccess(null)
    try {
      const result = await rpcCall<null, VaultExportResult>(port, MessageType.VAULT_EXPORT, null)
      setBackupBlobText(result.blob)
      setShowBackupBlob(true)
    } catch {
      setBackupError('The backup could not be created. Try again.')
    } finally {
      setBackupLoading(false)
    }
  }

  const handleCopyBlob = async () => {
    if (!backupBlobText) return
    await navigator.clipboard.writeText(backupBlobText)
    setCopiedBlob(true)
    addToast('Encrypted blob copied to clipboard', 'info')
    setTimeout(() => setCopiedBlob(false), 2500)
  }

  // --- Restore Backup Handlers ---
  const handleRestoreFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const content = await file.text()
      setRestoreData(content.trim())
    } catch {
      setRestoreError('The selected file could not be read.')
    }
  }

  const handleRestore = async () => {
    if (!restoreData.trim() || !restorePassword) return
    if (
      !window.confirm(
        'Restoring REPLACES every bookmark and folder in this vault with the backup. Anything not in the backup is lost. Continue?',
      )
    ) {
      return
    }

    setRestoreLoading(true)
    setRestoreError(null)
    setRestoreSuccess(null)
    try {
      // VAULT_RESTORE_FILE decrypts with the backup's password before it
      // writes anything: a wrong password or a corrupt file changes nothing.
      const result = await restoreFromFile(restoreData.trim(), restorePassword)
      if (result.success) {
        setRestoreSuccess(
          'Vault restored from the backup. From now on, unlock with the backup’s password.',
        )
        addToast('Vault restored from backup', 'success')
        setRestoreData('')
        setRestorePassword('')
        if (restoreFileInputRef.current) restoreFileInputRef.current.value = ''
      } else if (result.error === 'PASSWORD_MISMATCH') {
        setRestoreError('Wrong password for this backup. Nothing was changed.')
      } else if (result.error === 'INVALID_FORMAT') {
        setRestoreError('This is not a valid URL Vault backup. Nothing was changed.')
      } else if (result.error === 'TIMEOUT') {
        setRestoreError('The restore did not finish in time. Reload this page to check the vault.')
      } else {
        setRestoreError(errorText(result.error, 'Restore failed. Try again.'))
      }
    } finally {
      setRestoreLoading(false)
    }
  }

  // --- Plaintext Export Handlers ---
  const handleDownloadPlainHtml = () => {
    if (!liveVault) return
    const htmlString = exportToHtml(liveVault)
    const blob = new Blob([htmlString], { type: 'text/html' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `bookmarks-export-${new Date().toISOString().split('T')[0]}.html`
    a.click()
    URL.revokeObjectURL(url)
    addToast('HTML bookmarks export downloaded', 'success')
  }

  const handleDownloadPlainJson = () => {
    if (!liveVault) return
    const blob = new Blob([JSON.stringify(liveVault, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `url-vault-raw-${new Date().toISOString().split('T')[0]}.json`
    a.click()
    URL.revokeObjectURL(url)
    addToast('Raw JSON export downloaded', 'success')
  }

  return (
    <div className="space-y-10">
      <div>
        <h2 className="text-xl font-bold text-gray-900">Import & Export</h2>
        <p className="mt-1 text-sm text-gray-500">
          Import bookmarks from other browsers, manage encrypted backup snapshots, or export your
          data in standard formats.
        </p>
      </div>

      {/* SECTION 1: IMPORT BOOKMARKS */}
      <section className="bg-white border border-gray-200 rounded-xl p-6 shadow-xs space-y-5">
        <div className="flex items-center gap-3 border-b border-gray-100 pb-4">
          <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
            <Upload className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-gray-900">Import Bookmarks</h3>
            <p className="text-xs text-gray-500">
              Import from Chrome, Firefox, Safari, Edge, Brave, or Raindrop HTML export files.
            </p>
          </div>
        </div>

        <form onSubmit={handleImportHtml} className="space-y-4">
          <div>
            <label
              htmlFor="html_import_file"
              className="block text-xs font-semibold uppercase tracking-wider text-gray-600 mb-1"
            >
              Select HTML Bookmark File
            </label>
            <input
              id="html_import_file"
              type="file"
              ref={htmlFileInputRef}
              accept=".html,.htm"
              className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 cursor-pointer"
            />
          </div>

          <div className="relative flex py-1 items-center">
            <div className="grow border-t border-gray-200" />
            <span className="shrink mx-4 text-xs font-semibold uppercase text-gray-400">
              Or paste HTML
            </span>
            <div className="grow border-t border-gray-200" />
          </div>

          <div>
            <textarea
              rows={4}
              value={htmlImportText}
              onChange={(e) => setHtmlImportText(e.target.value)}
              placeholder="<!DOCTYPE NETSCAPE-Bookmark-file-1>..."
              className="shadow-xs focus:ring-indigo-500 focus:border-indigo-500 block w-full sm:text-xs font-mono border-gray-300 rounded-lg p-3"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <p className="text-xs text-gray-500">
              Importing merges bookmarks and subfolders without overwriting existing items.
            </p>
            <button
              type="submit"
              disabled={htmlLoading}
              className="inline-flex items-center gap-2 px-4 py-2 border border-transparent shadow-xs text-sm font-medium rounded-lg text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50 transition-colors"
            >
              <Upload className="w-4 h-4" />
              {htmlLoading ? 'Importing...' : 'Import Bookmarks'}
            </button>
          </div>
        </form>

        {htmlError && (
          <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-700">
            {htmlError}
          </div>
        )}

        {htmlSuccess && (
          <div className="rounded-lg bg-green-50 border border-green-200 p-3 text-xs text-green-700">
            {htmlSuccess}
          </div>
        )}
      </section>

      {/* SECTION 2: ENCRYPTED BACKUP & RESTORE */}
      <section className="bg-white border border-gray-200 rounded-xl p-6 shadow-xs space-y-6">
        <div className="flex items-center gap-3 border-b border-gray-100 pb-4">
          <div className="p-2 bg-emerald-50 text-emerald-600 rounded-lg">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-gray-900">Encrypted Backup & Restore</h3>
            <p className="text-xs text-gray-500">
              Safe password-protected snapshots for disaster recovery, migrations, or local backups.
            </p>
          </div>
        </div>

        {/* Backup Download */}
        <div className="space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-600">
            Create Encrypted Backup
          </h4>
          <p className="text-xs text-gray-500">
            Contains encrypted ciphertext only. You can safely store it on cloud drives, USB keys,
            or email it to yourself. Requires your master password to decrypt.
          </p>

          <div className="flex flex-wrap gap-3">
            <button
              onClick={handleDownloadBackup}
              disabled={backupLoading}
              className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 shadow-xs text-sm font-medium rounded-lg text-gray-700 bg-white hover:bg-gray-50 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
            >
              <Download className="w-4 h-4 text-gray-500" />
              Download Backup File (.json)
            </button>
            <button
              onClick={handleGenerateBackupBlob}
              disabled={backupLoading}
              className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 shadow-xs text-sm font-medium rounded-lg text-gray-700 bg-white hover:bg-gray-50 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
            >
              <FileCode className="w-4 h-4 text-gray-500" />
              {showBackupBlob ? 'Refresh Text Blob' : 'View / Copy Text Blob'}
            </button>
          </div>

          {showBackupBlob && backupBlobText && (
            <div className="mt-3 space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-xs font-mono text-gray-500">Encrypted Snapshot Blob</span>
                <button
                  onClick={handleCopyBlob}
                  className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800 font-medium"
                >
                  {copiedBlob ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedBlob ? 'Copied!' : 'Copy to Clipboard'}
                </button>
              </div>
              <textarea
                readOnly
                rows={6}
                value={backupBlobText}
                className="block w-full text-xs font-mono border-gray-300 rounded-lg p-3 bg-gray-50 shadow-inner"
                onClick={(e) => (e.target as HTMLTextAreaElement).select()}
              />
            </div>
          )}

          {backupError && (
            <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-700">
              {backupError}
            </div>
          )}

          {backupSuccess && (
            <div className="rounded-lg bg-green-50 border border-green-200 p-3 text-xs text-green-700">
              {backupSuccess}
            </div>
          )}
        </div>

        <div className="border-t border-gray-100 pt-5" />

        {/* Restore Section */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-600">
              Restore From Encrypted Backup
            </h4>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-red-600 bg-red-50 px-2 py-0.5 rounded-sm">
              <AlertTriangle className="w-3 h-3" /> Overwrites local vault
            </span>
          </div>

          <p className="text-xs text-gray-500">
            Select a backup file or paste an encrypted blob, and enter the password the backup was
            made with. The restore replaces every bookmark and folder in this vault with the
            backup’s contents, and the backup’s password becomes the vault password. A wrong
            password or a damaged file changes nothing.
          </p>

          <div className="space-y-3">
            <div>
              <input
                type="file"
                ref={restoreFileInputRef}
                accept=".json,.txt"
                onChange={handleRestoreFileSelected}
                className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-gray-100 file:text-gray-700 hover:file:bg-gray-200 cursor-pointer"
              />
            </div>

            <div>
              <textarea
                rows={4}
                value={restoreData}
                onChange={(e) => setRestoreData(e.target.value)}
                placeholder="Or paste encrypted backup JSON/blob here..."
                aria-label="Encrypted backup"
                className="shadow-xs focus:ring-indigo-500 focus:border-indigo-500 block w-full sm:text-xs font-mono border-gray-300 rounded-lg p-3"
              />
            </div>

            <div>
              <label
                htmlFor="restore_password"
                className="block text-xs font-semibold uppercase tracking-wider text-gray-600 mb-1"
              >
                Backup password
              </label>
              <input
                type="password"
                id="restore_password"
                autoComplete="off"
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
                className="shadow-xs focus:ring-indigo-500 focus:border-indigo-500 block w-full max-w-sm sm:text-sm border-gray-300 rounded-lg"
              />
            </div>

            <div>
              <button
                type="button"
                onClick={handleRestore}
                disabled={restoreLoading || !restoreData.trim() || !restorePassword}
                className="inline-flex items-center gap-2 px-4 py-2 border border-transparent shadow-xs text-sm font-medium rounded-lg text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                {restoreLoading ? 'Restoring...' : 'Restore Vault'}
              </button>
            </div>
          </div>

          {restoreError && (
            <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-700">
              {restoreError}
            </div>
          )}

          {restoreSuccess && (
            <div className="rounded-lg bg-green-50 border border-green-200 p-3 text-xs text-green-700">
              {restoreSuccess}
            </div>
          )}
        </div>
      </section>

      {/* SECTION 3: PLAINTEXT EXPORT */}
      <section className="bg-white border border-gray-200 rounded-xl p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-3 border-b border-gray-100 pb-4">
          <div className="p-2 bg-blue-50 text-blue-600 rounded-lg">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-gray-900">
              Plaintext Export (HTML / JSON)
            </h3>
            <p className="text-xs text-gray-500">
              Export your bookmarks into open formats to view or import into other tools.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            <strong>Warning:</strong> Plaintext exports contain unencrypted URLs and titles. Keep
            these files secure and do not share them publicly.
          </span>
        </div>

        <div className="flex flex-wrap gap-3 pt-2">
          <button
            onClick={handleDownloadPlainHtml}
            className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 shadow-xs text-sm font-medium rounded-lg text-gray-700 bg-white hover:bg-gray-50 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
          >
            <Download className="w-4 h-4 text-gray-500" />
            Download HTML Bookmarks (.html)
          </button>
          <button
            onClick={handleDownloadPlainJson}
            className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 shadow-xs text-sm font-medium rounded-lg text-gray-700 bg-white hover:bg-gray-50 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
          >
            <Download className="w-4 h-4 text-gray-500" />
            Download Raw JSON (.json)
          </button>
          <button
            onClick={() => setShowPlainHtml(!showPlainHtml)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg text-gray-600 hover:bg-gray-100"
          >
            {showPlainHtml ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            {showPlainHtml ? 'Hide HTML Preview' : 'Preview HTML'}
          </button>
          <button
            onClick={() => setShowPlainJson(!showPlainJson)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg text-gray-600 hover:bg-gray-100"
          >
            {showPlainJson ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            {showPlainJson ? 'Hide JSON Preview' : 'Preview JSON'}
          </button>
        </div>

        {showPlainHtml && liveVault && (
          <div className="mt-3 space-y-1">
            <label htmlFor="plain_html_preview" className="block text-xs font-mono text-gray-500">
              HTML Output Preview
            </label>
            <textarea
              id="plain_html_preview"
              readOnly
              rows={8}
              value={exportToHtml(liveVault)}
              className="block w-full text-xs font-mono border-gray-300 rounded-lg p-3 bg-gray-50 shadow-inner"
              onClick={(e) => (e.target as HTMLTextAreaElement).select()}
            />
          </div>
        )}

        {showPlainJson && liveVault && (
          <div className="mt-3 space-y-1">
            <label htmlFor="plain_json_preview" className="block text-xs font-mono text-gray-500">
              JSON Output Preview
            </label>
            <textarea
              id="plain_json_preview"
              readOnly
              rows={8}
              value={JSON.stringify(liveVault, null, 2)}
              className="block w-full text-xs font-mono border-gray-300 rounded-lg p-3 bg-gray-50 shadow-inner"
              onClick={(e) => (e.target as HTMLTextAreaElement).select()}
            />
          </div>
        )}
      </section>
    </div>
  )
}
