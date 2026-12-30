import React, { useState, useEffect } from 'react'
import { MessagingProvider } from '../app/hooks/useMessaging'
import { useSessionEvents } from '../app/hooks/useSession'
import { useStore } from '../app/store'
import { PreferencesSection } from './sections/PreferencesSection'
import { ChangePasswordSection } from './sections/ChangePasswordSection'
import { ResetSection } from './sections/ResetSection'
import { ImportExportSection } from './sections/ImportExportSection'
import { SyncSection } from './sections/SyncSection'
import { ToastContainer } from '../app/components/ToastContainer'
import { Sliders, RefreshCw, ArrowDownUp, KeyRound, AlertOctagon } from 'lucide-react'

function OptionsContent() {
  const [activeTab, setActiveTab] = useState('preferences')
  const status = useStore((state) => state.status)

  // Wire the background's pushes (status, lock, vault, sync) into the store, once.
  useSessionEvents()

  // Navigate according to URL hash if requested (e.g. #sync, #data, #import, #export)
  useEffect(() => {
    const hash = window.location.hash.replace('#', '').toLowerCase()
    if (hash === 'sync') setActiveTab('sync')
    else if (hash === 'data' || hash === 'import' || hash === 'export') setActiveTab('data')
    else if (hash === 'password' || hash === 'security') setActiveTab('password')
    else if (hash === 'reset' || hash === 'danger') setActiveTab('reset')
    else if (hash === 'preferences') setActiveTab('preferences')
  }, [])

  const tabs = [
    { id: 'preferences', name: 'Preferences', icon: Sliders },
    { id: 'sync', name: 'Sync', icon: RefreshCw },
    { id: 'data', name: 'Import & Export', icon: ArrowDownUp },
    { id: 'password', name: 'Change Password', icon: KeyRound },
    { id: 'reset', name: 'Reset', icon: AlertOctagon },
  ]

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white shadow-xs border-b border-gray-200">
        <div className="max-w-7xl mx-auto py-4 px-4 sm:px-6 lg:px-8 flex justify-between items-center">
          <div className="flex items-center">
            <img src="/icons/icon-48.png" alt="URL Vault" className="w-8 h-8 mr-3" />
            <div>
              <h1 className="text-xl font-bold text-gray-900">URL Vault Options</h1>
              <p className="text-xs text-gray-500">Settings and data management</p>
            </div>
          </div>
          <div className="flex items-center">
            <span
              className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${
                status === 'unlocked'
                  ? 'bg-green-100 text-green-800'
                  : status === 'loading'
                    ? 'bg-blue-100 text-blue-800'
                    : 'bg-gray-100 text-gray-700'
              }`}
            >
              {status === 'unlocked'
                ? '● Unlocked'
                : status === 'loading'
                  ? 'Loading...'
                  : '○ Locked'}
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto py-8 sm:px-6 lg:px-8">
        <div className="lg:grid lg:grid-cols-12 lg:gap-x-6">
          <aside className="py-4 px-2 sm:px-6 lg:py-0 lg:px-0 lg:col-span-3">
            <nav className="space-y-1 bg-white p-3 rounded-xl border border-gray-200 shadow-xs">
              {tabs.map((tab) => {
                const Icon = tab.icon
                const isActive = activeTab === tab.id
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`${
                      isActive
                        ? 'bg-indigo-50 text-indigo-700 font-semibold'
                        : 'text-gray-700 hover:text-gray-900 hover:bg-gray-50'
                    } group rounded-lg px-3 py-2.5 flex items-center gap-3 text-sm font-medium w-full text-left transition-colors`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isActive ? 'text-indigo-600' : 'text-gray-400 group-hover:text-gray-600'
                      }`}
                    />
                    <span className="truncate">{tab.name}</span>
                  </button>
                )
              })}
            </nav>
          </aside>

          <div className="space-y-6 sm:px-6 lg:px-0 lg:col-span-9">
            <div className="bg-white shadow-xs border border-gray-200 rounded-xl p-6">
              {activeTab === 'preferences' && <PreferencesSection />}
              {activeTab === 'sync' && <SyncSection />}
              {(activeTab === 'data' || activeTab === 'export' || activeTab === 'import') && (
                <ImportExportSection />
              )}
              {activeTab === 'password' && <ChangePasswordSection />}
              {activeTab === 'reset' && <ResetSection />}
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}

export function Options() {
  return (
    <MessagingProvider>
      <OptionsContent />
      <ToastContainer />
    </MessagingProvider>
  )
}
