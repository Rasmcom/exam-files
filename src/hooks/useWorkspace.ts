import { useCallback, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { ACCEPTED_EXTENSIONS, DEMO_MODE, MAX_FILE_SIZE, STORAGE_BUCKET } from '../lib/constants'
import { demoWorkspace } from '../lib/demo'
import { getExtension, safeFileName } from '../lib/format'
import {
  DRIVE_PATH_PREFIX,
  DriveError,
  connectDrive,
  deleteDriveFile,
  downloadFileFromDrive,
  driveErrorMessage,
  driveFileIdFromPath,
  isDriveConfigured,
  isDrivePath,
  refreshDriveQuota,
  uploadFileToDrive,
} from '../lib/googleDrive'
import { supabase } from '../lib/supabase'
import type {
  AcademicYear,
  DocumentRecord,
  FolderRecord,
  Semester,
  WorkspaceSnapshot,
  WorkspaceTab,
} from '../types/database'
import { useAuth } from '../contexts/AuthContext'

const emptyWorkspace: WorkspaceSnapshot = {
  years: [],
  semesters: [],
  tabs: [],
  folders: [],
  documents: [],
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  txt: 'text/plain',
  csv: 'text/csv',
  zip: 'application/zip',
}

function resolveMimeType(file: File, extension: string): string {
  return MIME_BY_EXTENSION[extension] || file.type || 'application/octet-stream'
}

// أخطاء تعني أن بقية الملفات ستفشل أيضًا، فلا داعي لمواصلة الرفع.
const BLOCKING_DRIVE_ERRORS = new Set([
  'not_configured',
  'popup_closed',
  'popup_blocked',
  'access_denied',
  'wrong_account',
  'quota',
  'expired',
])

function triggerDownload(href: string, fileName: string) {
  const anchor = window.document.createElement('a')
  anchor.href = href
  anchor.download = fileName
  anchor.rel = 'noopener'
  anchor.click()
}

function storageUploadErrorMessage(message: string): string {
  const normalized = message.toLowerCase()

  if (normalized.includes('bucket') && normalized.includes('not found')) {
    return 'حاوية التخزين غير موجودة أو لم تُجهز بعد'
  }
  if (
    normalized.includes('row-level security')
    || normalized.includes('rls')
    || normalized.includes('unauthorized')
    || normalized.includes('forbidden')
  ) {
    return 'صلاحية الرفع في التخزين غير مفعلة للحساب الحالي'
  }
  if (normalized.includes('mime') || normalized.includes('content type')) {
    return 'نوع الملف غير مسموح به في إعدادات التخزين'
  }
  if (normalized.includes('too large') || normalized.includes('maximum') || normalized.includes('size')) {
    return 'حجم الملف يتجاوز الحد المسموح به'
  }
  if (normalized.includes('invalid') && normalized.includes('key')) {
    return 'اسم مسار الملف غير صالح في التخزين'
  }

  return 'حدث خطأ في خدمة التخزين'
}

export function useWorkspace() {
  const { user } = useAuth()
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot>(DEMO_MODE ? demoWorkspace : emptyWorkspace)
  const [loading, setLoading] = useState(!DEMO_MODE)
  const [error, setError] = useState<string | null>(null)

  const fetchWorkspace = useCallback(async () => {
    if (!user || DEMO_MODE) return
    setLoading(true)
    setError(null)

    const [
      yearsResult,
      semestersResult,
      tabsResult,
      foldersResult,
      documentsResult,
    ] = await Promise.all([
      supabase.from('academic_years').select('*').order('sort_order'),
      supabase.from('semesters').select('*').order('sort_order'),
      supabase.from('workspace_tabs').select('*').order('sort_order'),
      supabase.from('folders').select('*').order('sort_order'),
      supabase.from('documents').select('*').order('created_at', { ascending: false }),
    ])

    const failed = [yearsResult, semestersResult, tabsResult, foldersResult, documentsResult]
      .find((result) => result.error)

    if (failed?.error) {
      setError('تعذر تحميل مساحة العمل. تحقق من إعداد قاعدة البيانات.')
      setLoading(false)
      return
    }

    setWorkspace({
      years: (yearsResult.data ?? []) as AcademicYear[],
      semesters: (semestersResult.data ?? []) as Semester[],
      tabs: (tabsResult.data ?? []) as WorkspaceTab[],
      folders: (foldersResult.data ?? []) as FolderRecord[],
      documents: (documentsResult.data ?? []) as DocumentRecord[],
    })
    setLoading(false)
  }, [user])

  useEffect(() => {
    void fetchWorkspace()
  }, [fetchWorkspace])

  const createAcademicYear = useCallback(async (label: string) => {
    if (!user) return null
    const cleanLabel = label.trim()
    if (!cleanLabel) return null

    if (DEMO_MODE) {
      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const year: AcademicYear = {
        id,
        user_id: user.id,
        label: cleanLabel,
        sort_order: workspace.years.length + 1,
        is_archived: false,
        created_at: now,
        updated_at: now,
      }
      const semesters: Semester[] = ['الفصل الدراسي الأول', 'الفصل الدراسي الثاني'].map((name, index) => ({
        id: crypto.randomUUID(),
        user_id: user.id,
        academic_year_id: id,
        name,
        sort_order: index + 1,
        created_at: now,
        updated_at: now,
      }))
      setWorkspace((current) => ({
        ...current,
        years: [...current.years, year],
        semesters: [...current.semesters, ...semesters],
      }))
      toast.success('تم إنشاء العام الدراسي')
      return year
    }

    const { data, error: rpcError } = await supabase
      .rpc('create_academic_year_workspace', { p_label: cleanLabel })
      .single()

    if (rpcError) {
      toast.error(rpcError.code === '23505' ? 'هذا العام الدراسي موجود مسبقًا' : 'تعذر إنشاء العام الدراسي')
      return null
    }

    await fetchWorkspace()
    toast.success('تم إنشاء العام الدراسي')
    return data as AcademicYear
  }, [fetchWorkspace, user, workspace.years.length])

  const createTab = useCallback(async (
    semesterId: string,
    name: string,
    description: string,
    accent: string,
  ) => {
    if (!user) return null
    const cleanName = name.trim()
    if (!cleanName) return null

    const payload = {
      user_id: user.id,
      semester_id: semesterId,
      name: cleanName,
      description: description.trim() || null,
      icon: 'FolderKanban',
      accent,
      sort_order: workspace.tabs.filter((tab) => tab.semester_id === semesterId).length + 1,
    }

    if (DEMO_MODE) {
      const now = new Date().toISOString()
      const tab: WorkspaceTab = {
        ...payload,
        id: crypto.randomUUID(),
        is_archived: false,
        created_at: now,
        updated_at: now,
      }
      setWorkspace((current) => ({ ...current, tabs: [...current.tabs, tab] }))
      toast.success('تم إنشاء التبويب')
      return tab
    }

    const { data, error: insertError } = await supabase
      .from('workspace_tabs')
      .insert(payload)
      .select()
      .single()

    if (insertError) {
      toast.error('تعذر إنشاء التبويب')
      return null
    }

    setWorkspace((current) => ({ ...current, tabs: [...current.tabs, data as WorkspaceTab] }))
    toast.success('تم إنشاء التبويب')
    return data as WorkspaceTab
  }, [user, workspace.tabs])

  const createFolder = useCallback(async (tabId: string, name: string, parentId: string | null = null) => {
    if (!user) return null
    const cleanName = name.trim()
    if (!cleanName) return null

    const payload = {
      user_id: user.id,
      tab_id: tabId,
      parent_id: parentId,
      name: cleanName,
      sort_order: workspace.folders.filter((folder) => folder.tab_id === tabId).length + 1,
    }

    if (DEMO_MODE) {
      const now = new Date().toISOString()
      const folder: FolderRecord = {
        ...payload,
        id: crypto.randomUUID(),
        created_at: now,
        updated_at: now,
      }
      setWorkspace((current) => ({ ...current, folders: [...current.folders, folder] }))
      toast.success('تم إنشاء المجلد')
      return folder
    }

    const { data, error: insertError } = await supabase
      .from('folders')
      .insert(payload)
      .select()
      .single()

    if (insertError) {
      toast.error('تعذر إنشاء المجلد')
      return null
    }

    setWorkspace((current) => ({ ...current, folders: [...current.folders, data as FolderRecord] }))
    toast.success('تم إنشاء المجلد')
    return data as FolderRecord
  }, [user, workspace.folders])

  const driveFolderPath = useCallback((location: {
    academicYearId: string
    semesterId: string
    tabId: string
    folderId: string | null
  }): string[] => {
    const year = workspace.years.find((item) => item.id === location.academicYearId)
    const semester = workspace.semesters.find((item) => item.id === location.semesterId)
    const tab = workspace.tabs.find((item) => item.id === location.tabId)

    // المجلدات داخل المنصة قد تكون متداخلة، فنبني السلسلة من الأعلى إلى الأسفل.
    const folderChain: string[] = []
    const visited = new Set<string>()
    let folder = location.folderId
      ? workspace.folders.find((item) => item.id === location.folderId)
      : undefined
    while (folder && !visited.has(folder.id)) {
      visited.add(folder.id)
      folderChain.unshift(folder.name)
      const parentId = folder.parent_id
      folder = parentId ? workspace.folders.find((item) => item.id === parentId) : undefined
    }

    return [
      year?.label ?? 'عام دراسي',
      semester?.name ?? 'فصل دراسي',
      tab?.name ?? 'تبويب',
      ...folderChain,
    ]
  }, [workspace.folders, workspace.semesters, workspace.tabs, workspace.years])

  const uploadFiles = useCallback(async (
    files: File[],
    location: {
      academicYearId: string
      semesterId: string
      tabId: string
      folderId: string | null
    },
  ) => {
    if (!user || files.length === 0) return

    const useDrive = isDriveConfigured
    if (useDrive) {
      // يُستدعى مباشرة بعد ضغط زر الرفع حتى تفتح نافذة قوقل دون أن يمنعها المتصفح.
      try {
        await connectDrive()
      } catch (driveError) {
        console.error('Google Drive connection failed', driveError)
        toast.error(driveErrorMessage(driveError))
        return
      }
    }

    const folderPath = useDrive ? driveFolderPath(location) : []

    for (const file of files) {
      const extension = getExtension(file.name)
      if (!ACCEPTED_EXTENSIONS.includes(extension)) {
        toast.error(`صيغة الملف غير مسموحة: ${file.name}`)
        continue
      }
      if (file.size > MAX_FILE_SIZE) {
        toast.error(`يتجاوز الملف الحد الأقصى 50 م.ب: ${file.name}`)
        continue
      }

      const now = new Date().toISOString()
      const mimeType = resolveMimeType(file, extension)

      if (DEMO_MODE) {
        const record: DocumentRecord = {
          id: crypto.randomUUID(),
          user_id: user.id,
          academic_year_id: location.academicYearId,
          semester_id: location.semesterId,
          tab_id: location.tabId,
          folder_id: location.folderId,
          original_name: file.name,
          display_name: file.name,
          storage_path: `demo/${safeFileName(file.name)}`,
          mime_type: mimeType,
          extension,
          size_bytes: file.size,
          status: 'ready',
          description: null,
          tags: [],
          is_favorite: false,
          is_deleted: false,
          deleted_at: null,
          created_at: now,
          updated_at: now,
        }
        setWorkspace((current) => ({ ...current, documents: [record, ...current.documents] }))
        toast.success(`تم رفع ${file.name}`)
        continue
      }

      let storagePath: string
      let driveFileId: string | null = null

      if (useDrive) {
        try {
          driveFileId = await uploadFileToDrive(file, {
            name: file.name,
            mimeType,
            folderPath,
          })
        } catch (driveError) {
          console.error('Google Drive upload failed', driveError)
          toast.error(`تعذر رفع ${file.name}: ${driveErrorMessage(driveError)}`)
          if (driveError instanceof DriveError && BLOCKING_DRIVE_ERRORS.has(driveError.code)) break
          continue
        }
        storagePath = `${DRIVE_PATH_PREFIX}${driveFileId}`
      } else {
        // لا نستخدم الاسم العربي أو المسافات في مفتاح Storage إطلاقًا.
        // الاسم الأصلي يبقى محفوظًا في documents.original_name/display_name فقط.
        const storageObjectName = `${crypto.randomUUID()}.${extension}`
        storagePath = `${user.id}/${crypto.randomUUID()}/${storageObjectName}`
        const { error: storageError } = await supabase.storage
          .from(STORAGE_BUCKET)
          .upload(storagePath, file, {
            contentType: mimeType,
            upsert: false,
            cacheControl: '3600',
          })

        if (storageError) {
          console.error('Storage upload failed', storageError)
          toast.error(`تعذر رفع ${file.name}: ${storageUploadErrorMessage(storageError.message)}`)
          continue
        }
      }

      const { data, error: insertError } = await supabase
        .from('documents')
        .insert({
          user_id: user.id,
          academic_year_id: location.academicYearId,
          semester_id: location.semesterId,
          tab_id: location.tabId,
          folder_id: location.folderId,
          original_name: file.name,
          display_name: file.name,
          storage_path: storagePath,
          mime_type: mimeType,
          extension,
          size_bytes: file.size,
          status: 'ready',
        })
        .select()
        .single()

      if (insertError) {
        console.error('Document metadata insert failed', insertError)
        if (driveFileId) await deleteDriveFile(driveFileId)
        else await supabase.storage.from(STORAGE_BUCKET).remove([storagePath])
        toast.error(`تم رفع الملف إلى التخزين لكن تعذر حفظ بياناته: ${file.name}`)
        continue
      }

      setWorkspace((current) => ({
        ...current,
        documents: [data as DocumentRecord, ...current.documents],
      }))
      toast.success(`تم رفع ${file.name}`)
    }

    if (useDrive) void refreshDriveQuota()
  }, [driveFolderPath, user])

  const toggleFavorite = useCallback(async (documentId: string) => {
    const document = workspace.documents.find((item) => item.id === documentId)
    if (!document) return
    const nextValue = !document.is_favorite

    setWorkspace((current) => ({
      ...current,
      documents: current.documents.map((item) =>
        item.id === documentId ? { ...item, is_favorite: nextValue } : item,
      ),
    }))

    if (!DEMO_MODE) {
      const { error: updateError } = await supabase
        .from('documents')
        .update({ is_favorite: nextValue })
        .eq('id', documentId)
      if (updateError) {
        setWorkspace((current) => ({
          ...current,
          documents: current.documents.map((item) =>
            item.id === documentId ? { ...item, is_favorite: !nextValue } : item,
          ),
        }))
        toast.error('تعذر تحديث المفضلة')
      }
    }
  }, [workspace.documents])

  const softDeleteDocument = useCallback(async (documentId: string) => {
    const deletedAt = new Date().toISOString()
    setWorkspace((current) => ({
      ...current,
      documents: current.documents.map((item) =>
        item.id === documentId ? { ...item, is_deleted: true, deleted_at: deletedAt } : item,
      ),
    }))

    if (!DEMO_MODE) {
      const { error: updateError } = await supabase
        .from('documents')
        .update({ is_deleted: true, deleted_at: deletedAt })
        .eq('id', documentId)
      if (updateError) {
        await fetchWorkspace()
        toast.error('تعذر نقل الملف إلى سلة المحذوفات')
        return
      }
    }
    toast.success('تم نقل الملف إلى سلة المحذوفات')
  }, [fetchWorkspace])

  const restoreDocument = useCallback(async (documentId: string) => {
    setWorkspace((current) => ({
      ...current,
      documents: current.documents.map((item) =>
        item.id === documentId ? { ...item, is_deleted: false, deleted_at: null } : item,
      ),
    }))

    if (!DEMO_MODE) {
      const { error: updateError } = await supabase
        .from('documents')
        .update({ is_deleted: false, deleted_at: null })
        .eq('id', documentId)
      if (updateError) {
        await fetchWorkspace()
        toast.error('تعذر استعادة الملف')
        return
      }
    }
    toast.success('تمت استعادة الملف')
  }, [fetchWorkspace])

  const downloadDocument = useCallback(async (document: DocumentRecord) => {
    if (DEMO_MODE) {
      toast('المعاينة التجريبية لا تحتوي على ملف فعلي')
      return
    }

    if (isDrivePath(document.storage_path)) {
      if (!isDriveConfigured) {
        toast.error('هذا الملف محفوظ في قوقل درايف، وربط الدرايف غير مفعّل في إعدادات الموقع')
        return
      }

      // يبدأ طلب الوصول فورًا داخل حدث الضغط، ثم نعرض حالة التحميل.
      const download = downloadFileFromDrive(driveFileIdFromPath(document.storage_path))
      const toastId = toast.loading('جاري تجهيز الملف...')
      try {
        const blob = await download
        void supabase.rpc('log_document_download', { p_document_id: document.id })
        const url = URL.createObjectURL(blob)
        triggerDownload(url, document.display_name)
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
        toast.dismiss(toastId)
      } catch (driveError) {
        console.error('Google Drive download failed', driveError)
        toast.error(`تعذر تنزيل الملف: ${driveErrorMessage(driveError)}`, { id: toastId })
      }
      return
    }

    const { data, error: signedUrlError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .createSignedUrl(document.storage_path, 60)

    if (signedUrlError || !data?.signedUrl) {
      toast.error('تعذر إنشاء رابط التنزيل')
      return
    }

    void supabase.rpc('log_document_download', { p_document_id: document.id })
    triggerDownload(data.signedUrl, document.display_name)
  }, [])

  const stats = useMemo(() => {
    const activeDocuments = workspace.documents.filter((item) => !item.is_deleted)
    return {
      documents: activeDocuments.length,
      favorites: activeDocuments.filter((item) => item.is_favorite).length,
      storageBytes: activeDocuments.reduce((total, item) => total + item.size_bytes, 0),
      // ملفات سلة المحذوفات تبقى في التخزين، لذلك تُحسب في المساحة المستخدمة.
      supabaseBytes: workspace.documents
        .filter((item) => !isDrivePath(item.storage_path))
        .reduce((total, item) => total + item.size_bytes, 0),
      driveBytes: workspace.documents
        .filter((item) => isDrivePath(item.storage_path))
        .reduce((total, item) => total + item.size_bytes, 0),
      years: workspace.years.length,
      deleted: workspace.documents.filter((item) => item.is_deleted).length,
    }
  }, [workspace])

  return {
    workspace,
    loading,
    error,
    stats,
    fetchWorkspace,
    createAcademicYear,
    createTab,
    createFolder,
    uploadFiles,
    toggleFavorite,
    softDeleteDocument,
    restoreDocument,
    downloadDocument,
  }
}