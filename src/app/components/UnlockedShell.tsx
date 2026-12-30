import React from 'react'
import { TopBar } from './TopBar'
import { TreeView } from './TreeView'
import { StatusFooter } from './StatusFooter'
import { KeyRecoveryModal } from './KeyRecoveryModal'

export function UnlockedShell() {
  return (
    <div className="flex flex-col h-screen bg-white overflow-hidden">
      <TopBar />
      <main className="flex-1 min-h-0 relative">
        <TreeView />
      </main>
      <StatusFooter />
      <KeyRecoveryModal />
    </div>
  )
}
