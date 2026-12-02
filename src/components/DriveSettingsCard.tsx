import { useState } from 'react'
import {
  CheckCircle2,
  FolderTree,
  HardDrive,
  Link2,
  LockKeyhole,
  Unlink,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useDriveState } from '../hooks/useDriveState'
import { DEMO_MODE } from '../lib/constants'
import { formatFileSize } from '../lib/format'
import {
  DRIVE_ROOT_FOLDER_NAME,
  connectDrive,
  disconnectDrive,
  driveErrorMessage,
  isDriveConfigured,
} from '../lib/googleDrive'

export function DriveSettingsCard({ driveBytes }: { driveBytes: number }) {
  const drive = useDriveState()
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)

  const connected = Boolean(drive.connectedEmail)
  const quotaPercent = drive.quota?.limit
    ? Math.min(100, Math.round((drive.quota.usage / drive.quota.limit) * 100))
    : null

  function handleConnect() {
    // بدون await قبل الاستدعاء حتى لا يمنع المتصفح نافذة قوقل.
    connectDrive()
      .then(() => toast.success('تم ربط قوقل درايف بنجاح'))
      .catch((error) => toast.error(driveErrorMessage(error)))
  }

  async function handleDisconnect() {
    if (!confirmingDisconnect) {
      setConfirmingDisconnect(true)
      return
    }
    setDisconnecting(true)
    try {
      await disconnectDrive()
      toast.success('تم فصل حساب قوقل درايف')
    } catch (error) {
      toast.error(driveErrorMessage(error))
    } finally {
      setDisconnecting(false)
      setConfirmingDisconnect(false)
    }
  }

  let statusTitle = 'متصل بقوقل درايف'
  let statusHint = drive.connectedEmail ?? ''
  if (!isDriveConfigured) {
    statusTitle = DEMO_MODE ? 'غير متاح في المعاينة التجريبية' : 'ربط الدرايف غير مُعد'
    statusHint = DEMO_MODE
      ? 'يعمل الربط في النسخة الفعلية فقط'
      : 'يلزم إضافة VITE_GOOGLE_CLIENT_ID في إعدادات الموقع'
  } else if (!connected && drive.boundEmail) {
    statusTitle = 'مربوط، ويتصل تلقائيًا عند الرفع أو التنزيل'
    statusHint = drive.boundEmail
  } else if (!connected) {
    statusTitle = 'لم يُربط حساب قوقل بعد'
    statusHint = 'اربط حساب المدرسة لتُحفظ الملفات في الدرايف الخاص بها'
  }

  return (
    <section className="settings-card drive-card">
      <header>
        <span><HardDrive size={21} /></span>
        <div>
          <h2>قوقل درايف</h2>
          <p>مكان حفظ الملفات الجديدة</p>
        </div>
      </header>

      <div className="settings-status-row">
        <span className={`connection-dot ${connected ? 'is-connected' : ''}`} />
        <div>
          <strong>{statusTitle}</strong>
          {statusHint && <small dir={statusHint.includes('@') ? 'ltr' : undefined}>{statusHint}</small>}
        </div>
      </div>

      {drive.quota && (
        <div className="drive-quota">
          <div className="drive-quota__head">
            <span>مساحة الدرايف</span>
            <strong>
              {formatFileSize(drive.quota.usage)}
              {drive.quota.limit ? ` من ${formatFileSize(drive.quota.limit)}` : ''}
            </strong>
          </div>
          {quotaPercent !== null && (
            <div className="drive-quota__track">
              <span style={{ width: `${Math.max(quotaPercent, 2)}%` }} />
            </div>
          )}
        </div>
      )}

      <ul className="settings-checks">
        <li><FolderTree size={16} /> مجلد «{DRIVE_ROOT_FOLDER_NAME}» مرتب حسب العام والفصل والتبويب</li>
        <li><LockKeyhole size={16} /> المنصة ترى الملفات التي رفعتها فقط، لا بقية ملفات الدرايف</li>
        <li><CheckCircle2 size={16} /> ملفات المنصة في الدرايف: {formatFileSize(driveBytes)}</li>
      </ul>

      {isDriveConfigured && (
        <div className="drive-card__actions">
          {!connected && (
            <button
              type="button"
              className="primary-button"
              onClick={handleConnect}
              disabled={drive.connecting}
            >
              <Link2 size={17} />
              {drive.connecting ? 'جاري الربط...' : drive.boundEmail ? 'الاتصال الآن' : 'ربط حساب قوقل درايف'}
            </button>
          )}
          {drive.boundEmail && (
            <button
              type="button"
              className="secondary-button"
              onClick={handleDisconnect}
              disabled={disconnecting}
            >
              <Unlink size={17} />
              {confirmingDisconnect ? 'تأكيد فصل الحساب' : 'فصل الحساب'}
            </button>
          )}
        </div>
      )}

      {confirmingDisconnect && (
        <p className="drive-card__warning">
          الملفات المرفوعة تبقى في الدرايف ولا تُحذف، لكن لن تُنزَّل من المنصة إلا بعد ربط الحساب نفسه مرة أخرى.
        </p>
      )}
    </section>
  )
}
