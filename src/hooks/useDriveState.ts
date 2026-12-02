import { useSyncExternalStore } from 'react'
import { getDriveState, subscribeDrive } from '../lib/googleDrive'

export function useDriveState() {
  return useSyncExternalStore(subscribeDrive, getDriveState, getDriveState)
}
