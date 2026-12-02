import type { User } from '@supabase/supabase-js'
import { DEMO_MODE } from './constants'
import { supabase } from './supabase'

// ---------------------------------------------------------------------------
// تخزين الملفات في قوقل درايف الخاص بالمدرسة
// ---------------------------------------------------------------------------
// - الربط يتم من المتصفح مباشرة عبر Google Identity Services (بدون خادم).
// - الصلاحية المطلوبة drive.file فقط: المنصة ترى الملفات التي أنشأتها هي فقط،
//   ولا تستطيع قراءة بقية ملفات الدرايف.
// - الملف المرفوع على الدرايف يُحفظ في documents.storage_path بالشكل
//   gdrive:{fileId}، أما الملفات القديمة فتبقى في Supabase Storage كما هي.

const GOOGLE_CLIENT_ID = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim()
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client'
const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const MULTIPART_LIMIT = 5 * 1024 * 1024
const TOKEN_REQUEST_TIMEOUT = 3 * 60 * 1000
const BOUND_EMAIL_KEY = 'drive_account_email'

export const isDriveConfigured = Boolean(GOOGLE_CLIENT_ID) && !DEMO_MODE
export const DRIVE_PATH_PREFIX = 'gdrive:'
export const DRIVE_ROOT_FOLDER_NAME = 'سحابة أعمال الاختبارات'
export const DEFAULT_DRIVE_QUOTA_BYTES = 15 * 1024 * 1024 * 1024

export function isDrivePath(storagePath: string): boolean {
  return storagePath.startsWith(DRIVE_PATH_PREFIX)
}

export function driveFileIdFromPath(storagePath: string): string {
  return storagePath.slice(DRIVE_PATH_PREFIX.length)
}

// ---------------------------------------------------------------------------
// الأخطاء
// ---------------------------------------------------------------------------

export type DriveErrorCode =
  | 'not_configured'
  | 'popup_closed'
  | 'popup_blocked'
  | 'access_denied'
  | 'wrong_account'
  | 'not_found'
  | 'quota'
  | 'expired'
  | 'network'
  | 'unknown'

export class DriveError extends Error {
  readonly code: DriveErrorCode

  constructor(code: DriveErrorCode, message: string = code) {
    super(message)
    this.name = 'DriveError'
    this.code = code
  }
}

export function driveErrorMessage(error: unknown): string {
  if (!(error instanceof DriveError)) return 'حدث خطأ غير متوقع في قوقل درايف'

  switch (error.code) {
    case 'not_configured':
      return 'ربط قوقل درايف غير مُعد بعد في إعدادات الموقع'
    case 'popup_closed':
      return 'أُغلقت نافذة قوقل قبل إكمال الربط'
    case 'popup_blocked':
      return 'المتصفح منع نافذة قوقل. اسمح بالنوافذ المنبثقة لهذا الموقع ثم أعد المحاولة'
    case 'access_denied':
      return 'لم تُمنح المنصة صلاحية الحفظ في قوقل درايف'
    case 'wrong_account':
      return `البوابة مربوطة بحساب ${state.boundEmail ?? 'آخر'}. اختر الحساب نفسه في نافذة قوقل`
    case 'not_found':
      return 'تعذر الوصول إلى الملف في قوقل درايف. ربما حُذف من الدرايف أو أنه محفوظ في حساب آخر'
    case 'quota':
      return 'مساحة قوقل درايف ممتلئة'
    case 'expired':
      return 'انتهت جلسة قوقل. أعد المحاولة'
    case 'network':
      return 'تعذر الاتصال بقوقل درايف. تحقق من الإنترنت'
    default:
      return 'حدث خطأ في قوقل درايف'
  }
}

// ---------------------------------------------------------------------------
// الحالة المشتركة (تُقرأ في الواجهة عبر useDriveState)
// ---------------------------------------------------------------------------

export interface DriveQuota {
  limit: number | null
  usage: number
}

export interface DriveState {
  /** الحساب المربوط بالبوابة (محفوظ في بيانات حساب المالك في Supabase) */
  boundEmail: string | null
  /** الحساب المتصل فعليًا في هذه الجلسة */
  connectedEmail: string | null
  displayName: string | null
  quota: DriveQuota | null
  connecting: boolean
}

let state: DriveState = {
  boundEmail: null,
  connectedEmail: null,
  displayName: null,
  quota: null,
  connecting: false,
}

const listeners = new Set<() => void>()

function setState(patch: Partial<DriveState>) {
  state = { ...state, ...patch }
  listeners.forEach((listener) => listener())
}

export function subscribeDrive(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getDriveState(): DriveState {
  return state
}

let initializedUserId: string | null = null
// بريد دخول البوابة يُقترح تلقائيًا في نافذة قوقل إذا لم يُربط حساب بعد.
let ownerEmailHint: string | null = null

/** يُستدعى عند فتح لوحة التحكم: يقرأ الحساب المربوط ويحمّل مكتبة قوقل مسبقًا. */
export function initDriveForUser(user: User) {
  if (!isDriveConfigured) return
  ownerEmailHint = user.email ? user.email.toLowerCase() : null
  if (initializedUserId !== user.id) {
    initializedUserId = user.id
    const bound = user.user_metadata?.[BOUND_EMAIL_KEY]
    setState({ boundEmail: typeof bound === 'string' && bound ? bound.toLowerCase() : null })
  }
  // تحميل المكتبة مبكرًا حتى تفتح نافذة قوقل مباشرة عند الضغط (لا تمنعها المتصفحات).
  void loadGoogleIdentity().then(ensureTokenClient).catch(() => undefined)
}

// ---------------------------------------------------------------------------
// Google Identity Services
// ---------------------------------------------------------------------------

interface TokenResponse {
  access_token?: string
  expires_in?: number | string
  scope?: string
  error?: string
  error_description?: string
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string; login_hint?: string }): void
}

interface GoogleOAuth2 {
  initTokenClient(config: {
    client_id: string
    scope: string
    callback: (response: TokenResponse) => void
    error_callback?: (error: { type?: string; message?: string }) => void
  }): TokenClient
  hasGrantedAllScopes(response: TokenResponse, firstScope: string, ...restScopes: string[]): boolean
  revoke(token: string, done?: () => void): void
}

declare global {
  interface Window {
    google?: { accounts?: { oauth2?: GoogleOAuth2 } }
  }
}

let gisPromise: Promise<GoogleOAuth2> | null = null
let tokenClient: TokenClient | null = null
let accessToken: string | null = null
let tokenExpiresAt = 0
let verifiedToken: string | null = null
let forceAccountChooser = false
let pendingRequest: {
  resolve: (token: string) => void
  reject: (error: DriveError) => void
  timer: number
} | null = null

function loadGoogleIdentity(): Promise<GoogleOAuth2> {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google.accounts.oauth2)
  if (gisPromise) return gisPromise

  gisPromise = new Promise<GoogleOAuth2>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = GIS_SCRIPT_SRC
    script.async = true
    script.defer = true
    script.onload = () => {
      const oauth2 = window.google?.accounts?.oauth2
      if (oauth2) resolve(oauth2)
      else reject(new DriveError('network', 'Google Identity Services did not load'))
    }
    script.onerror = () => {
      gisPromise = null
      script.remove()
      reject(new DriveError('network', 'Failed to load Google Identity Services'))
    }
    document.head.appendChild(script)
  })

  return gisPromise
}

function settlePending(result: { token?: string; error?: DriveError }) {
  const request = pendingRequest
  if (!request) return
  pendingRequest = null
  window.clearTimeout(request.timer)
  if (result.token) request.resolve(result.token)
  else request.reject(result.error ?? new DriveError('unknown'))
}

function ensureTokenClient(oauth2: GoogleOAuth2): TokenClient {
  if (tokenClient) return tokenClient

  tokenClient = oauth2.initTokenClient({
    client_id: GOOGLE_CLIENT_ID,
    scope: DRIVE_SCOPE,
    callback: (response) => {
      if (response.error || !response.access_token) {
        settlePending({ error: new DriveError('access_denied', response.error_description || response.error) })
        return
      }
      if (!oauth2.hasGrantedAllScopes(response, DRIVE_SCOPE)) {
        settlePending({ error: new DriveError('access_denied', 'drive.file scope not granted') })
        return
      }
      accessToken = response.access_token
      tokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000
      verifiedToken = null
      settlePending({ token: response.access_token })
    },
    error_callback: (error) => {
      const code: DriveErrorCode = error.type === 'popup_failed_to_open'
        ? 'popup_blocked'
        : error.type === 'popup_closed'
          ? 'popup_closed'
          : 'unknown'
      settlePending({ error: new DriveError(code, error.message) })
    },
  })

  return tokenClient
}

function requestToken(client: TokenClient, selectAccount: boolean): Promise<string> {
  // طلب واحد في كل مرة: أي طلب سابق معلق يُلغى.
  settlePending({ error: new DriveError('popup_closed', 'superseded') })

  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      settlePending({ error: new DriveError('popup_closed', 'timeout') })
    }, TOKEN_REQUEST_TIMEOUT)

    pendingRequest = { resolve, reject, timer }

    // يجب أن يُستدعى هذا مباشرة داخل حدث الضغط حتى لا تُمنع النافذة.
    client.requestAccessToken({
      prompt: selectAccount ? 'select_account' : '',
      login_hint: state.boundEmail ?? ownerEmailHint ?? undefined,
    })
  })
}

function hasValidToken(): boolean {
  return Boolean(accessToken) && Date.now() < tokenExpiresAt - 60_000
}

function clearToken() {
  accessToken = null
  tokenExpiresAt = 0
  verifiedToken = null
  setState({ connectedEmail: null })
}

function getAccessToken(selectAccount = false): Promise<string> {
  if (!isDriveConfigured) return Promise.reject(new DriveError('not_configured'))
  if (!selectAccount && hasValidToken() && accessToken) return Promise.resolve(accessToken)

  const wantChooser = selectAccount || forceAccountChooser
  if (tokenClient) return requestToken(tokenClient, wantChooser)

  return loadGoogleIdentity().then((oauth2) => requestToken(ensureTokenClient(oauth2), wantChooser))
}

// ---------------------------------------------------------------------------
// طلبات Drive API
// ---------------------------------------------------------------------------

async function toDriveError(response: Response): Promise<DriveError> {
  let reason = ''
  try {
    const body = await response.json()
    reason = body?.error?.errors?.[0]?.reason || body?.error?.status || ''
  } catch {
    // الاستجابة ليست JSON
  }

  if (response.status === 401) {
    clearToken()
    return new DriveError('expired', reason)
  }
  if (response.status === 404) return new DriveError('not_found', reason)
  if (reason === 'storageQuotaExceeded') return new DriveError('quota', reason)
  if (response.status === 403 && reason.toLowerCase().includes('permission')) {
    return new DriveError('not_found', reason)
  }
  return new DriveError('unknown', `${response.status} ${reason}`.trim())
}

async function driveFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${token}`,
      },
    })
  } catch {
    throw new DriveError('network')
  }
  if (!response.ok) throw await toDriveError(response)
  return response
}

interface AboutResponse {
  user?: { emailAddress?: string; displayName?: string }
  storageQuota?: { limit?: string; usage?: string }
}

async function fetchAbout(token: string) {
  const response = await driveFetch(
    `${DRIVE_API}/about?fields=user(emailAddress,displayName),storageQuota(limit,usage)`,
    token,
  )
  const about = (await response.json()) as AboutResponse
  const email = (about.user?.emailAddress || '').toLowerCase()
  const quota: DriveQuota | null = about.storageQuota
    ? {
        limit: about.storageQuota.limit ? Number(about.storageQuota.limit) : null,
        usage: Number(about.storageQuota.usage || 0),
      }
    : null
  return { email, displayName: about.user?.displayName || null, quota }
}

async function bindAccount(email: string) {
  setState({ boundEmail: email })
  const { error } = await supabase.auth.updateUser({ data: { [BOUND_EMAIL_KEY]: email } })
  if (error) console.error('Failed to save the bound Google Drive account', error)
}

async function verifyAccount(token: string): Promise<string> {
  if (verifiedToken === token && state.connectedEmail) return token

  const about = await fetchAbout(token)

  if (state.boundEmail && about.email && about.email !== state.boundEmail) {
    // حساب مختلف عن المربوط: نلغي هذا الإذن ونطلب اختيار الحساب في المرة القادمة.
    window.google?.accounts?.oauth2?.revoke(token)
    clearToken()
    forceAccountChooser = true
    throw new DriveError('wrong_account', about.email)
  }

  if (!state.boundEmail && about.email) await bindAccount(about.email)

  verifiedToken = token
  forceAccountChooser = false
  setState({
    connectedEmail: about.email || null,
    displayName: about.displayName,
    quota: about.quota,
  })
  return token
}

/**
 * يجهز اتصالًا صالحًا بالدرايف ويعيد رمز الوصول.
 * استدعِه مباشرة في بداية معالج الضغط (قبل أي await) حتى لا تُمنع نافذة قوقل.
 */
export function connectDrive(options: { selectAccount?: boolean } = {}): Promise<string> {
  const tokenPromise = getAccessToken(Boolean(options.selectAccount))
  setState({ connecting: true })
  return tokenPromise
    .then(verifyAccount)
    .finally(() => setState({ connecting: false }))
}

/** يفصل الدرايف عن البوابة. الملفات تبقى في الدرايف ولا تُحذف. */
export async function disconnectDrive() {
  const token = accessToken
  clearToken()
  setState({ boundEmail: null, displayName: null, quota: null })
  folderCache.clear()
  if (token) window.google?.accounts?.oauth2?.revoke(token)
  const { error } = await supabase.auth.updateUser({ data: { [BOUND_EMAIL_KEY]: null } })
  if (error) throw new DriveError('unknown', error.message)
}

export async function refreshDriveQuota() {
  if (!hasValidToken() || !accessToken) return
  try {
    const about = await fetchAbout(accessToken)
    setState({ quota: about.quota })
  } catch {
    // غير مهم: المؤشر يبقى على آخر قيمة
  }
}

// ---------------------------------------------------------------------------
// المجلدات
// ---------------------------------------------------------------------------

const folderCache = new Map<string, string>()

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

function cleanFolderName(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 120) || 'بدون اسم'
}

async function findOrCreateFolder(token: string, name: string, parentId: string): Promise<string> {
  const query = [
    `mimeType='${FOLDER_MIME}'`,
    'trashed=false',
    `name='${escapeQueryValue(name)}'`,
    `'${escapeQueryValue(parentId)}' in parents`,
  ].join(' and ')

  const listResponse = await driveFetch(
    `${DRIVE_API}/files?spaces=drive&pageSize=1&fields=files(id)&q=${encodeURIComponent(query)}`,
    token,
  )
  const list = (await listResponse.json()) as { files?: { id: string }[] }
  if (list.files?.[0]?.id) return list.files[0].id

  const createResponse = await driveFetch(`${DRIVE_API}/files?fields=id`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
  })
  const created = (await createResponse.json()) as { id: string }
  return created.id
}

/** ينشئ (أو يجد) مسار مجلدات داخل الدرايف ويعيد معرف آخر مجلد. */
async function ensureFolderPath(token: string, segments: string[]): Promise<string> {
  let parentId = 'root'
  const path: string[] = [state.connectedEmail ?? '']

  for (const segment of [DRIVE_ROOT_FOLDER_NAME, ...segments]) {
    const name = cleanFolderName(segment)
    path.push(name)
    const key = path.join('/')
    const cached = folderCache.get(key)
    if (cached) {
      parentId = cached
      continue
    }
    parentId = await findOrCreateFolder(token, name, parentId)
    folderCache.set(key, parentId)
  }

  return parentId
}

// ---------------------------------------------------------------------------
// الرفع والتنزيل والحذف
// ---------------------------------------------------------------------------

async function multipartUpload(token: string, file: File, metadata: object, mimeType: string) {
  const boundary = `exam-files-${crypto.randomUUID()}`
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    file,
    `\r\n--${boundary}--`,
  ])

  const response = await driveFetch(`${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id`, token, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
  return (await response.json()) as { id: string }
}

async function resumableUpload(token: string, file: File, metadata: object, mimeType: string) {
  const startResponse = await driveFetch(`${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id`, token, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(file.size),
    },
    body: JSON.stringify(metadata),
  })

  const sessionUrl = startResponse.headers.get('Location')
  if (!sessionUrl) return multipartUpload(token, file, metadata, mimeType)

  let response: Response
  try {
    response = await fetch(sessionUrl, {
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      body: file,
    })
  } catch {
    throw new DriveError('network')
  }
  if (!response.ok) throw await toDriveError(response)
  return (await response.json()) as { id: string }
}

/** يرفع ملفًا إلى الدرايف داخل مسار المجلدات المحدد ويعيد معرف الملف. */
export async function uploadFileToDrive(
  file: File,
  options: { name: string; mimeType: string; folderPath: string[] },
): Promise<string> {
  const token = await connectDrive()
  const folderId = await ensureFolderPath(token, options.folderPath)
  const metadata = {
    name: options.name,
    mimeType: options.mimeType,
    parents: [folderId],
    appProperties: { source: 'exam-files' },
  }

  const uploaded = file.size <= MULTIPART_LIMIT
    ? await multipartUpload(token, file, metadata, options.mimeType)
    : await resumableUpload(token, file, metadata, options.mimeType)

  return uploaded.id
}

export async function downloadFileFromDrive(fileId: string): Promise<Blob> {
  const token = await connectDrive()
  const response = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
    token,
  )
  return response.blob()
}

/** حذف نهائي للملف من الدرايف (يُستخدم فقط عند فشل حفظ بيانات الملف بعد رفعه). */
export async function deleteDriveFile(fileId: string) {
  if (!accessToken) return
  try {
    await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, accessToken, { method: 'DELETE' })
  } catch (error) {
    console.error('Failed to clean up Drive file', error)
  }
}
