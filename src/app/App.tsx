import React, { useEffect, useState } from 'react'
import { useStore } from './store'
import { useSession, useSessionEvents } from './hooks/useSession'
import { LockScreen } from './components/LockScreen'
import { UnlockedShell } from './components/UnlockedShell'
import { ToastContainer } from './components/ToastContainer'
import { Loader2 } from 'lucide-react'

export function App() {
  const status = useStore((s) => s.status)
  useSessionEvents()
  const { unlock, restoreFromCloud, restoreFromFile, testCloudConnection } = useSession()

  // The spinner covers only the first connection; later 'loading' states
  // (unlocking) keep the lock screen with its own progress indicator.
  const [hasStatus, setHasStatus] = useState(false)
  useEffect(() => {
    if (status !== 'loading') setHasStatus(true)
  }, [status])

  if (status === 'loading' && !hasStatus) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center" aria-busy="true">
        <Loader2 className="w-10 h-10 text-blue-600 animate-spin" aria-label="Loading" />
      </div>
    )
  }

  return (
    <>
      {status === 'unlocked' ? (
        <UnlockedShell />
      ) : (
        <LockScreen
          onUnlock={unlock}
          onRestoreFromCloud={restoreFromCloud}
          onRestoreFromFile={restoreFromFile}
          onTestCloudConnection={testCloudConnection}
        />
      )}
      <ToastContainer />
    </>
  )
}
