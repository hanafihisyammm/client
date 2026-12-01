import { useState, useEffect, useRef } from 'react'
import { Head, usePage, router, Link } from '@inertiajs/react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ArrowLeft, FileImage, FileVideo, Calendar, MessageCircle, CheckCircle2, File, ExternalLink, Plus, RotateCcw, AlertCircle, Send, X, AlertTriangle, ArrowUpRight, Info, Paperclip, Link2, Timer, Tag, Bug, Sparkles, Play, ChevronLeft, ChevronRight, Download, Upload, Loader2, ImagePlus, Pencil, FileSpreadsheet, Trash2 } from 'lucide-react'
import { DatePicker } from '@/components/ui/date-picker'
import { PageUrlFields, checkPageUrls } from '@/components/page-url-fields'
import AppLayout from '@/layouts/app-layout'
import { getCsrfToken } from '@/lib/csrf'
import { flashError, flashSuccess } from '@/lib/flash'
import { goBack } from '@/lib/navigation'
import { ATTACHMENT_ACCEPT, SPREADSHEET_TYPES, isSpreadsheetAttachment, isSpreadsheetFile, isVideoAttachment } from '@/lib/attachments'
import { isIssueOverdue, labelStyle } from '@/lib/utils'

interface ReportLabel {
  id: number
  name: string
  color: string
}

interface TimeEntry {
  id: number
  hours: number
  description: string | null
  logged_date: string
  user: { id: number; name: string; email: string }
}

interface ReportLink {
  id: number
  link_type: string
  target_report?: { id: number; uuid: string; title: string; status: string; priority: string }
  source_report?: { id: number; uuid: string; title: string; status: string; priority: string }
}

interface Report {
  id: number
  uuid: string
  issue_key?: string
  title: string
  description: string
  page_urls?: string[] | null
  project: string | { id: number; name: string; prefix?: string; uuid?: string }
  project_id?: number
  status: 'open' | 'in_progress' | 'resolved' | 'closed' | 'reopened'
  reporter: { id: number; name: string; email: string; role: string }
  due_date?: string | null
  priority: 'low' | 'medium' | 'high' | 'urgent'
  type?: 'bug' | 'feature'
  severity?: 'critical' | 'major' | 'minor' | 'trivial' | null
  estimated_hours?: number | null
  total_time_spent?: number
  labels?: ReportLabel[]
  time_entries?: TimeEntry[]
  outgoing_links?: ReportLink[]
  incoming_links?: ReportLink[]
  attachments: Attachment[]
  comments?: Array<{
    id: number
    comment: string
    user: { id: number; name: string; email: string; role: string }
    created_at: string
    updated_at?: string
    // Images posted with the comment
    attachments?: Attachment[]
  }>
  activityLogs?: ActivityLog[]
  resolution_summary?: string
  resolved_by?: number | null
  resolved_at?: string | null
  created_at: string
  updated_at: string
}

interface Attachment {
  id: number
  filename: string
  original_filename: string
  storage_path: string
  mime_type?: string
  file_size?: number
}

// What a comment may carry: the same limits the server checks
const COMMENT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
const COMMENT_FILE_ACCEPT = [...COMMENT_IMAGE_TYPES, ...SPREADSHEET_TYPES, '.xlsx', '.xls', '.csv'].join(',')
const MAX_COMMENT_FILES = 5
const MAX_COMMENT_FILE_BYTES = 5 * 1024 * 1024

const isImageAttachment = (attachment: Attachment) =>
  attachment.mime_type ? attachment.mime_type.startsWith('image/') : /\.(jpg|jpeg|png|gif|webp)$/i.test(attachment.original_filename)

interface ActivityLog {
  id: number
  action: string
  old_values?: Record<string, unknown> | null
  new_values?: Record<string, unknown> | null
  // None when the app did it itself, such as closing an issue nobody reviewed
  user: { id: number; name: string; email: string; role?: string } | null
  created_at: string
}

interface TimelineEntry {
  key: string
  user: { name: string; role?: string } | null
  created_at: string
  summary: string
  details: string[]
  quote?: string
}

const FIELD_LABELS: Record<string, string> = {
  title: 'Title',
  description: 'Description',
  page_urls: 'Page URLs',
  due_date: 'Due date',
  priority: 'Priority',
  type: 'Type',
  severity: 'Severity',
  estimated_hours: 'Estimated hours',
  status: 'Status'
}

const STATUS_SUMMARIES: Record<string, string> = {
  open: 'Moved the issue back to Open',
  in_progress: 'Started work on the issue',
  resolved: 'Resolved the issue',
  closed: 'Closed the issue',
  reopened: 'Reopened the issue'
}

const humanize = (value: unknown) =>
  value === null || value === undefined || value === ''
    ? 'none'
    : String(value).replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())

const shorten = (text: string, length = 120) => (text.length > length ? `${text.slice(0, length)}…` : text)

// Dates are stored either as "2026-01-03" or as a full timestamp; compare and show the day only
const formatFieldValue = (field: string, value: unknown) => {
  if (field === 'due_date') {
    return value ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString() : 'none'
  }
  if (field === 'title') return value ? `"${shorten(String(value), 60)}"` : 'none'
  if (field === 'page_urls') return Array.isArray(value) && value.length > 0 ? shorten(value.join(', '), 120) : 'none'
  return humanize(value)
}

// Turn one activity record into a sentence, the changes it made, and any note left with it
// Matches Report::AUTO_CLOSE_AFTER_DAYS on the server
const AUTO_CLOSE_AFTER_DAYS = 7

const describeLog = (log: ActivityLog): Pick<TimelineEntry, 'summary' | 'details' | 'quote'> => {
  const oldValues = log.old_values ?? {}
  const newValues = log.new_values ?? {}
  const transition = oldValues.status && newValues.status && oldValues.status !== newValues.status
    ? [`Status: ${humanize(oldValues.status)} → ${humanize(newValues.status)}`]
    : []

  switch (log.action) {
    case 'status_changed':
      if (newValues.auto_closed) {
        return { summary: `Closed automatically: nobody reviewed the fix within ${AUTO_CLOSE_AFTER_DAYS} days`, details: transition }
      }
      return {
        summary: STATUS_SUMMARIES[String(newValues.status)] ?? 'Changed the status',
        details: transition,
        quote: newValues.reason
          ? String(newValues.reason)
          : newValues.resolution_summary ? String(newValues.resolution_summary) : undefined
      }
    case 'closed':
      return { summary: 'Closed the issue', details: transition }
    case 'assigned':
      return {
        summary: `Assigned the issue to ${newValues.assignee_name ?? 'a team member'}`,
        details: oldValues.assignee_name ? [`Previously: ${oldValues.assignee_name}`] : []
      }
    case 'unassigned':
      return {
        summary: 'Removed the assignee',
        details: oldValues.assignee_name ? [`Previously: ${oldValues.assignee_name}`] : []
      }
    case 'added_attachments':
      return { summary: 'Added attachments', details: [] }
    case 'linked_report':
      return {
        summary: 'Linked another issue',
        details: [`${humanize(newValues.link_type)}: ${newValues.linked_report_title ?? 'issue'}`]
      }
    case 'unlinked_report':
      return {
        summary: 'Removed a link to another issue',
        details: [`${humanize(oldValues.link_type)}: ${oldValues.linked_report_title ?? 'issue'}`]
      }
    case 'logged_time':
      return {
        summary: `Logged ${newValues.hours ?? 0}h of work`,
        details: [],
        quote: newValues.description ? String(newValues.description) : undefined
      }
    case 'updated_time':
      return {
        summary: 'Updated a time entry',
        details: [`Hours: ${oldValues.hours ?? 'none'} → ${newValues.hours ?? 'none'}`]
      }
    case 'deleted_time':
      return { summary: `Deleted a time entry (${oldValues.hours ?? 0}h)`, details: [] }
    case 'updated': {
      const details: string[] = []
      Object.keys(FIELD_LABELS).forEach(field => {
        if (!(field in newValues)) return
        const before = field === 'due_date' ? String(oldValues[field] ?? '').slice(0, 10) : oldValues[field] ?? ''
        const after = field === 'due_date' ? String(newValues[field] ?? '').slice(0, 10) : newValues[field] ?? ''
        if (String(before) === String(after)) return

        details.push(
          field === 'description'
            ? `Description changed to: ${shorten(String(after))}`
            : `${FIELD_LABELS[field]}: ${formatFieldValue(field, before)} → ${formatFieldValue(field, after)}`
        )
      })
      return {
        summary: details.length > 0 ? 'Edited the issue' : 'Saved the issue without changes',
        details
      }
    }
    default:
      return { summary: humanize(log.action), details: transition }
  }
}

interface PageProps extends Record<string, unknown> {
  report: Report
  userRole: 'admin' | 'super_admin' | 'manager' | 'staff'
  userId: number
  abilities: Abilities
}

/** What the server says this user may do with the issue right now. */
type Abilities = Record<
  'view' | 'start_progress' | 'resolve' | 'reopen_work' | 'confirm' | 'close' | 'reopen' | 'edit' | 'comment' | 'manage_comments' | 'delete',
  boolean
>

const statusConfig = {
  open: { label: 'Open', bg: 'bg-blue-100', text: 'text-blue-700', dot: 'bg-blue-500', iconBg: 'bg-blue-50', iconColor: 'text-blue-600' },
  in_progress: { label: 'In Progress', bg: 'bg-amber-100', text: 'text-amber-700', dot: 'bg-amber-500', iconBg: 'bg-amber-50', iconColor: 'text-amber-600' },
  resolved: { label: 'Resolved', bg: 'bg-purple-100', text: 'text-purple-700', dot: 'bg-purple-500', iconBg: 'bg-purple-50', iconColor: 'text-purple-600' },
  closed: { label: 'Closed', bg: 'bg-green-100', text: 'text-green-700', dot: 'bg-green-500', iconBg: 'bg-green-50', iconColor: 'text-green-600' },
  reopened: { label: 'Reopened', bg: 'bg-red-100', text: 'text-red-700', dot: 'bg-red-500', iconBg: 'bg-red-50', iconColor: 'text-red-600' },
}

const priorityConfig = {
  urgent: { label: 'Urgent', icon: AlertTriangle, color: 'text-red-600', bg: 'bg-red-50', badgeBg: 'bg-red-100', badgeText: 'text-red-700' },
  high: { label: 'High', icon: ArrowUpRight, color: 'text-orange-600', bg: 'bg-orange-50', badgeBg: 'bg-orange-100', badgeText: 'text-orange-700' },
  medium: { label: 'Medium', icon: AlertCircle, color: 'text-yellow-600', bg: 'bg-yellow-50', badgeBg: 'bg-yellow-100', badgeText: 'text-yellow-700' },
  low: { label: 'Low', icon: Info, color: 'text-blue-600', bg: 'bg-blue-50', badgeBg: 'bg-blue-100', badgeText: 'text-blue-700' },
}

const severityConfig = {
  critical: { label: 'Critical', bg: 'bg-red-600', text: 'text-white' },
  major: { label: 'Major', bg: 'bg-orange-500', text: 'text-black' },
  minor: { label: 'Minor', bg: 'bg-yellow-500', text: 'text-black' },
  trivial: { label: 'Trivial', bg: 'bg-gray-500', text: 'text-white' },
}

// The Edit Issue form's starting values for an issue
const editDataFor = (report: Report) => ({
  title: report.title,
  description: report.description,
  // Always at least one row to type into
  page_urls: report.page_urls?.length ? [...report.page_urls] : [''],
  priority: report.priority,
  type: (report.type || 'bug') as 'bug' | 'feature',
  // Empty for a feature: the server then restores the severity it had as a bug, or uses Minor
  severity: (report.severity || '') as string,
  // Dates arrive as a full timestamp; the form works with the day only
  due_date: report.due_date ? String(report.due_date).slice(0, 10) : '',
})

// What the Edit Issue form sends: severity only for bugs, and only when one is chosen
const editPayload = ({ severity, ...data }: ReturnType<typeof editDataFor>) => ({
  ...data,
  page_urls: data.page_urls.map(url => url.trim()).filter(Boolean),
  due_date: data.due_date || null,
  ...(data.type === 'bug' && severity ? { severity } : {}),
})

const roleColors: Record<string, string> = {
  super_admin: 'bg-gradient-to-br from-red-500 to-rose-600',
  admin: 'bg-gradient-to-br from-blue-500 to-indigo-600',
  manager: 'bg-gradient-to-br from-purple-500 to-violet-600',
  staff: 'bg-gradient-to-br from-emerald-500 to-teal-600',
}

const roleBadgeColors: Record<string, string> = {
  super_admin: 'bg-red-100 text-red-700',
  admin: 'bg-blue-100 text-blue-700',
  manager: 'bg-purple-100 text-purple-700',
  staff: 'bg-emerald-100 text-emerald-700',
}

export default function ReportShow() {
  const { report: initialReport, userRole, userId, abilities: initialAbilities } = usePage<PageProps>().props
  // Permissions come from the server and are refreshed after every action, because they depend on the status
  const [abilities, setAbilities] = useState<Abilities>(initialAbilities)
  const [report, setReport] = useState<Report>(initialReport)
  const [loading, setLoading] = useState(false)
  const [newComment, setNewComment] = useState('')
  // The comment an admin is editing, and the one waiting for confirmation to delete
  const [editingComment, setEditingComment] = useState<{ id: number; text: string } | null>(null)
  const [commentToDelete, setCommentToDelete] = useState<number | null>(null)
  // Images waiting to be posted with the comment, each with a preview URL
  // Images get a preview URL; spreadsheets have none
  const [commentImages, setCommentImages] = useState<Array<{ file: File; preview: string | null }>>([])
  // Opened from an edit link elsewhere (?edit=1): start in edit mode
  const [isEditing, setIsEditing] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('edit') === '1'
  )
  const [showResolveModal, setShowResolveModal] = useState(false)
  const [showReopenModal, setShowReopenModal] = useState(false)
  const [resolutionSummary, setResolutionSummary] = useState('')
  const [reopenReason, setReopenReason] = useState('')
  const [editData, setEditData] = useState(() => editDataFor(report))
  const [editErrors, setEditErrors] = useState<Record<string, string[]>>({})
  // Once an issue names a page it cannot be left with none; older issues may have none
  const hasPageUrls = (report.page_urls?.length ?? 0) > 0
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState(0)
  // The images the lightbox steps through: the issue's own, or those of one comment
  const [lightboxImages, setLightboxImages] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const commentImageInputRef = useRef<HTMLInputElement>(null)

  // Get image attachments for lightbox
  const imageAttachments = report.attachments.filter(a => /\.(jpg|jpeg|png|gif|webp)$/i.test(a.original_filename))
  const videoAttachments = report.attachments.filter(isVideoAttachment)
  const fileAttachments = report.attachments.filter(a => !imageAttachments.includes(a) && !videoAttachments.includes(a))

  const openLightbox = (images: Attachment[], index: number) => {
    setLightboxImages(images)
    setLightboxIndex(index)
    setLightboxOpen(true)
  }

  // Keyboard navigation for lightbox
  useEffect(() => {
    if (!lightboxOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        setLightboxIndex((prev) => (prev === 0 ? lightboxImages.length - 1 : prev - 1))
      } else if (e.key === 'ArrowRight') {
        setLightboxIndex((prev) => (prev === lightboxImages.length - 1 ? 0 : prev + 1))
      } else if (e.key === 'Escape') {
        setLightboxOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [lightboxOpen, lightboxImages.length])

  const projectName = typeof report.project === 'object' ? report.project?.name : report.project
  const projectUuid = typeof report.project === 'object' ? report.project?.uuid : null
  const projectPrefix = typeof report.project === 'object' ? report.project?.prefix : null
  const status = statusConfig[report.status] || statusConfig.open
  const priority = priorityConfig[report.priority] || priorityConfig.medium
  // Only bugs have a severity; a feature request shows its type instead
  const isFeature = report.type === 'feature'
  const severity = severityConfig[report.severity || 'minor']
  const PriorityIcon = priority.icon

  // Permissions
  const canStartProgress = abilities.start_progress
  const canResolve = abilities.resolve
  // Resolved means "waiting for review": the reporter or the manager confirms the fix or rejects it.
  // Whoever resolved the issue cannot confirm their own fix.
  const awaitingReview = report.status === 'resolved'
  const canConfirmFix = abilities.confirm
  // When a resolved issue closes by itself if nobody reviews it (the server checks hourly)
  const autoCloseOn = awaitingReview
    ? new Date(new Date(report.resolved_at ?? report.updated_at).getTime() + AUTO_CLOSE_AFTER_DAYS * 86400000).toISOString()
    : null
  const resolvedByMe = awaitingReview && Number(report.resolved_by) === Number(userId)
  const canClose = abilities.close
  // On a resolved issue "Not Fixed" sits in the review banner; show the plain button otherwise
  const canReopen = abilities.reopen && !(awaitingReview && canConfirmFix)
  const canEdit = abilities.edit
  const canComment = abilities.comment
  const canManageComments = abilities.manage_comments

  // Check the page URLs here first; blank rows are dropped so the rows match any server errors
  const saveEdit = () => {
    const { urls, errors } = checkPageUrls(editData.page_urls, hasPageUrls)
    setEditData(prev => ({ ...prev, page_urls: urls.length > 0 ? urls : [''] }))
    setEditErrors(errors)
    if (Object.keys(errors).length > 0) {
      flashError(Object.values(errors)[0][0])
      return
    }
    handleAction('update_report', editPayload({ ...editData, page_urls: urls }))
  }

  const handleAction = async (action: string, data?: Record<string, any>) => {
    setLoading(true)
    try {
      const tokenResponse = await fetch('/api/csrf-token', { credentials: 'same-origin' })
      let csrfToken = ''
      if (tokenResponse.ok) {
        const tokenData = await tokenResponse.json()
        csrfToken = tokenData.token
      } else {
        csrfToken = getCsrfToken() || ''
      }

      const response = await fetch(`/api/reports/${report.uuid}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-TOKEN': csrfToken,
          'Accept': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        credentials: 'same-origin',
        body: JSON.stringify({ action, ...data })
      })

      const result = await response.json()
      if (response.ok) {
        flashSuccess(result.message, 'Issue updated successfully.')
        setReport(result.report)
        if (result.abilities) setAbilities(result.abilities)
        setIsEditing(false)
        setShowResolveModal(false)
        setShowReopenModal(false)
        setResolutionSummary('')
        setReopenReason('')
        setEditData(editDataFor(result.report))
        setEditErrors({})
        setEditingComment(null)
        setCommentToDelete(null)
      } else {
        if (action === 'update_report' && result.errors) setEditErrors(result.errors)
        flashError(result.message || 'Action failed')
      }
    } catch (error) {
      flashError('Network error. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  // Add picked, pasted or dropped files to the comment, refusing what the server would refuse
  const addCommentImages = (files: File[]) => {
    const accepted: File[] = []
    for (const file of files) {
      if (!COMMENT_IMAGE_TYPES.includes(file.type) && !isSpreadsheetFile(file)) {
        flashError(`"${file.name}" is not a JPEG, PNG, GIF or WebP image, or an Excel or CSV file.`)
      } else if (file.size > MAX_COMMENT_FILE_BYTES) {
        flashError(`"${file.name}" is larger than 5 MB.`)
      } else {
        accepted.push(file)
      }
    }

    const room = MAX_COMMENT_FILES - commentImages.length
    if (accepted.length > room) {
      flashError(`A comment can have up to ${MAX_COMMENT_FILES} files.`)
    }

    const added = accepted.slice(0, Math.max(room, 0)).map(file => ({
      file,
      preview: COMMENT_IMAGE_TYPES.includes(file.type) ? URL.createObjectURL(file) : null
    }))
    if (added.length > 0) setCommentImages(prev => [...prev, ...added])
  }

  const removeCommentImage = (index: number) => {
    setCommentImages(prev => {
      const { preview } = prev[index]
      if (preview) URL.revokeObjectURL(preview)
      return prev.filter((_, i) => i !== index)
    })
  }

  // A screenshot pasted into the comment box is attached to the comment
  const handleCommentPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files).filter(file => file.type.startsWith('image/'))
    if (files.length === 0) return
    e.preventDefault()
    addCommentImages(files)
  }

  const handleAddComment = async () => {
    if (!newComment.trim() && commentImages.length === 0) return

    // Text only: the plain JSON request
    if (commentImages.length === 0) {
      await handleAction('add_comment', { comment: newComment })
      setNewComment('')
      return
    }

    setLoading(true)
    try {
      const tokenResponse = await fetch('/api/csrf-token', { credentials: 'same-origin' })
      let csrfToken = ''
      if (tokenResponse.ok) {
        const tokenData = await tokenResponse.json()
        csrfToken = tokenData.token
      } else {
        csrfToken = getCsrfToken() || ''
      }

      const formData = new FormData()
      formData.append('action', 'add_comment')
      formData.append('comment', newComment)
      commentImages.forEach(({ file }) => formData.append('images[]', file))

      const response = await fetch(`/api/reports/${report.uuid}`, {
        method: 'POST',
        headers: {
          'X-CSRF-TOKEN': csrfToken,
          'Accept': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-HTTP-Method-Override': 'PATCH'
        },
        credentials: 'same-origin',
        body: formData
      })

      const result = await response.json()
      if (response.ok) {
        flashSuccess(result.message, 'Comment added successfully.')
        setReport(result.report)
        if (result.abilities) setAbilities(result.abilities)
        setNewComment('')
        commentImages.forEach(({ preview }) => preview && URL.revokeObjectURL(preview))
        setCommentImages([])
      } else {
        // Validation errors name the file that could not be used
        const firstError = result.errors ? Object.values(result.errors).flat()[0] : null
        flashError((firstError as string) || result.message || 'Failed to add comment')
      }
    } catch (error) {
      flashError('Network error. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const handleUploadAttachments = async (files: FileList | null) => {
    if (!files || files.length === 0) return

    setUploading(true)
    try {
      const tokenResponse = await fetch('/api/csrf-token', { credentials: 'same-origin' })
      let csrfToken = ''
      if (tokenResponse.ok) {
        const tokenData = await tokenResponse.json()
        csrfToken = tokenData.token
      } else {
        csrfToken = getCsrfToken() || ''
      }

      const formData = new FormData()
      formData.append('action', 'add_attachments')
      Array.from(files).forEach((file) => {
        formData.append('attachments[]', file)
      })

      const response = await fetch(`/api/reports/${report.uuid}`, {
        method: 'POST',
        headers: {
          'X-CSRF-TOKEN': csrfToken,
          'Accept': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-HTTP-Method-Override': 'PATCH'
        },
        credentials: 'same-origin',
        body: formData
      })

      const result = await response.json()
      if (response.ok) {
        flashSuccess(result.message, 'Attachments uploaded successfully.')
        setReport(result.report)
        if (result.abilities) setAbilities(result.abilities)
      } else {
        flashError(result.message || 'Failed to upload attachments')
      }
    } catch (error) {
      flashError('Network error. Please try again.')
    } finally {
      setUploading(false)
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    }
  }

  const formatDate = (date: string) => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  const timeAgo = (date: string) => {
    const seconds = Math.floor((new Date().getTime() - new Date(date).getTime()) / 1000)
    if (seconds < 60) return 'just now'
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h ago`
    const days = Math.floor(hours / 24)
    if (days < 7) return `${days}d ago`
    return formatDate(date)
  }

  const isOverdue = isIssueOverdue(report.due_date, report.status)

  // Everything that happened to this issue, newest first: creation, status changes, edits and comments
  const activityLogs = report.activityLogs ?? []
  const quotedReasons = new Set(
    activityLogs.filter(log => log.new_values?.reason).map(log => String(log.new_values?.reason))
  )
  const timeline: TimelineEntry[] = [
    ...activityLogs.map(log => ({
      key: `log-${log.id}`,
      user: log.user,
      created_at: log.created_at,
      ...describeLog(log)
    })),
    // A reopen reason is also saved as a comment; it is already shown on the reopen itself
    ...(report.comments ?? [])
      .filter(item => !quotedReasons.has(item.comment))
      .map(item => ({
        key: `comment-${item.id}`,
        user: item.user,
        created_at: item.created_at,
        summary: 'Added a comment',
        details: item.attachments?.length
          ? [`${item.attachments.length} ${item.attachments.every(isImageAttachment) ? 'image' : 'file'}${item.attachments.length === 1 ? '' : 's'}`]
          : [],
        quote: item.comment || undefined
      })),
    {
      key: 'created',
      user: report.reporter,
      created_at: report.created_at,
      summary: 'Created the issue',
      details: typeof report.project === 'object' && report.project?.name ? [`Project: ${report.project.name}`] : []
    }
  ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())

  // Every time the issue was resolved, newest first. The issue only stores the latest
  // summary, so the earlier ones come from the activity log.
  const resolutions = activityLogs
    .filter(log => log.action === 'status_changed' && log.new_values?.status === 'resolved' && log.new_values?.resolution_summary)
    .map(log => ({ id: log.id, summary: String(log.new_values?.resolution_summary), user: log.user as ActivityLog['user'] | null, created_at: log.created_at }))
    // Logs from the same second fall back to the order they were written in
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime() || b.id - a.id)
  // Issues resolved before resolutions were logged still show their summary
  if (resolutions.length === 0 && report.resolution_summary) {
    resolutions.push({ id: 0, summary: report.resolution_summary, user: null, created_at: '' })
  }

  return (
    <AppLayout>
      <Head title={report.issue_key ? `${report.issue_key} - ${report.title}` : report.title} />

      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <Button variant="outline" size="sm" onClick={() => goBack('/dashboard')}>
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back
            </Button>
            <div>
              <div className="flex items-center gap-3">
                {isEditing ? (
                  <Input
                    value={editData.title}
                    onChange={(e) => setEditData(prev => ({ ...prev, title: e.target.value }))}
                    className="text-2xl font-semibold h-auto py-1 px-2 -ml-2 w-[400px]"
                  />
                ) : (
                  <h1 className="text-2xl font-semibold tracking-tight">{report.title}</h1>
                )}
                <span className="text-sm font-mono text-gray-400 bg-gray-100 px-2 py-0.5 rounded">
                  {report.issue_key || `#${report.id}`}
                </span>
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${status.bg} ${status.text}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${status.dot} ${report.status === 'in_progress' ? 'animate-pulse' : ''}`} />
                  {status.label}
                </span>
                {/* Labels as tags */}
                {report.labels && report.labels.length > 0 && report.labels.map((label) => (
                  <span
                    key={label.id}
                    className="px-2.5 py-1 rounded-full text-xs font-medium"
                    style={labelStyle(label.color)}
                  >
                    {label.name}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2 mt-1 text-sm text-muted-foreground">
                {projectUuid ? (
                  <Link href={`/projects/view/${projectUuid}`} className="hover:text-blue-600 hover:underline">
                    {projectName}
                  </Link>
                ) : (
                  <span>{projectName}</span>
                )}
                <span>•</span>
                <span>Created {formatDate(report.created_at)}</span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {canStartProgress && (
              <Button onClick={() => handleAction('start_progress')} disabled={loading}>
                <Play className="w-4 h-4 mr-2" />
                Start Progress
              </Button>
            )}
            {canResolve && (
              <Button onClick={() => setShowResolveModal(true)} disabled={loading}>
                <CheckCircle2 className="w-4 h-4 mr-2" />
                Resolve
              </Button>
            )}
            {canClose && (
              <Button onClick={() => handleAction('close')} disabled={loading} variant="outline" className="bg-card">
                <CheckCircle2 className="w-4 h-4 mr-2" />
                Close
              </Button>
            )}
            {canReopen && (
              <Button onClick={() => setShowReopenModal(true)} disabled={loading} variant="outline" className="border-red-200 bg-card text-red-700 hover:bg-red-50 hover:text-red-800">
                <RotateCcw className="w-4 h-4 mr-2" />
                Reopen
              </Button>
            )}
            {canEdit && (
              <Button variant="outline" onClick={() => setIsEditing(!isEditing)}>
                {isEditing ? <X className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
              </Button>
            )}
          </div>
        </div>

        {/* Review step: a resolved issue is not closed until the client confirms the fix */}
        {canConfirmFix && (
          <div className="rounded-xl border border-purple-200 bg-purple-50 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-purple-900">This issue has been resolved</h2>
                <p className="mt-1 text-sm text-purple-800">
                  Please review and confirm whether the issue is fixed.
                  {autoCloseOn && ` If nobody does, it will close automatically on ${formatDate(autoCloseOn)}.`}
                </p>
                {report.resolution_summary && (
                  <p className="mt-2 text-sm text-purple-900">
                    <span className="font-medium">Resolution:</span> {report.resolution_summary}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 gap-2">
                <Button onClick={() => handleAction('close')} disabled={loading} className="bg-purple-600 text-white hover:bg-purple-700">
                  <CheckCircle2 className="w-4 h-4 mr-2" />
                  Confirm Fixed
                </Button>
                {abilities.reopen && (
                  <Button onClick={() => setShowReopenModal(true)} disabled={loading} variant="outline" className="border-purple-300 bg-card text-purple-800 hover:bg-purple-100 hover:text-purple-900">
                    <RotateCcw className="w-4 h-4 mr-2" />
                    Not Fixed
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
        {awaitingReview && !canConfirmFix && (
          <div className="rounded-xl border border-purple-200 bg-purple-50 px-5 py-3 text-sm text-purple-800">
            {resolvedByMe
              ? 'You resolved this issue, so someone else has to confirm the fix: the person who reported it, or the manager.'
              : 'Resolved and waiting for review. It will be closed once the reporter or the manager confirms the fix.'}
            {autoCloseOn && ` If nobody reviews it, it will close automatically on ${formatDate(autoCloseOn)}.`}
          </div>
        )}

        {/* Stats */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="bg-card border rounded-xl p-4">
            <div className="flex items-center gap-3">
              <div className={`p-2.5 rounded-lg ${priority.bg}`}>
                <PriorityIcon className={`w-5 h-5 ${priority.color}`} />
              </div>
              <div>
                <p className="text-sm text-gray-500">Priority</p>
                <p className="text-lg font-semibold text-gray-900">{priority.label}</p>
              </div>
            </div>
          </div>
          <div className="bg-card border rounded-xl p-4">
            <div className="flex items-center gap-3">
              {isFeature ? (
                <>
                  <div className="p-2.5 rounded-lg bg-purple-50">
                    <Sparkles className="w-5 h-5 text-purple-600" />
                  </div>
                  <div>
                    <p className="text-sm text-gray-500">Type</p>
                    <p className="text-lg font-semibold text-gray-900">Feature</p>
                  </div>
                </>
              ) : (
                <>
                  <div className={`p-2.5 rounded-lg ${severity.bg}`}>
                    <AlertTriangle className={`w-5 h-5 ${severity.text}`} />
                  </div>
                  <div>
                    <p className="text-sm text-gray-500">Severity</p>
                    <p className="text-lg font-semibold text-gray-900">{severity.label}</p>
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="bg-card border rounded-xl p-4">
            <div className="flex items-center gap-3">
              <div className={`p-2.5 rounded-lg ${isOverdue ? 'bg-red-50' : 'bg-gray-50'}`}>
                <Calendar className={`w-5 h-5 ${isOverdue ? 'text-red-600' : 'text-gray-600'}`} />
              </div>
              <div>
                <p className="text-sm text-gray-500">Due Date</p>
                <p className={`text-lg font-semibold ${isOverdue ? 'text-red-600' : 'text-gray-900'}`}>
                  {report.due_date ? formatDate(report.due_date) : 'Not set'}
                </p>
              </div>
            </div>
          </div>
          <div className="bg-card border rounded-xl p-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-indigo-50">
                <Timer className="w-5 h-5 text-indigo-600" />
              </div>
              <div>
                <p className="text-sm text-gray-500">Time Tracked</p>
                <p className="text-lg font-semibold text-gray-900">
                  {report.total_time_spent || 0}h
                  {report.estimated_hours && <span className="text-sm font-normal text-gray-400"> / {report.estimated_hours}h</span>}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Main Content */}
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Left Column - Main Content */}
          <div className="lg:col-span-3 space-y-6">
            {/* Description */}
            <div className="bg-card border rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b flex items-center justify-between">
                <h2 className="font-medium text-gray-900">Description</h2>
                {isEditing && (
                  <span className="text-xs text-amber-700 bg-amber-50 px-2 py-1 rounded">Editing</span>
                )}
              </div>
              <div className="p-5">
                {isEditing ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="space-y-2">
                        <Label htmlFor="edit-issue-type">Type</Label>
                        <Select value={editData.type} onValueChange={(type: 'bug' | 'feature') => setEditData(prev => ({ ...prev, type }))}>
                          <SelectTrigger id="edit-issue-type">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="bug">Bug</SelectItem>
                            <SelectItem value="feature">Feature</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="edit-issue-priority">Priority</Label>
                        <Select value={editData.priority} onValueChange={(priority: Report['priority']) => setEditData(prev => ({ ...prev, priority }))}>
                          <SelectTrigger id="edit-issue-priority">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(['low', 'medium', 'high', 'urgent'] as const).map(value => (
                              <SelectItem key={value} value={value}>{priorityConfig[value].label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {/* Severity describes how badly something is broken, so only bugs have one */}
                      {editData.type === 'bug' && (
                        <div className="space-y-2">
                          <Label htmlFor="edit-issue-severity">Severity</Label>
                          <Select value={editData.severity || undefined} onValueChange={(severity) => setEditData(prev => ({ ...prev, severity }))}>
                            <SelectTrigger id="edit-issue-severity">
                              <SelectValue placeholder="Previous severity, or Minor" />
                            </SelectTrigger>
                            <SelectContent>
                              {(['trivial', 'minor', 'major', 'critical'] as const).map(value => (
                                <SelectItem key={value} value={value}>{severityConfig[value].label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      <div className="space-y-2">
                        <Label htmlFor="edit-issue-due-date">Due Date</Label>
                        <div className="flex items-center gap-2">
                          <DatePicker
                            id="edit-issue-due-date"
                            value={editData.due_date}
                            onChange={(due_date) => setEditData(prev => ({ ...prev, due_date }))}
                            placeholder="Not set"
                            displayFormat="d MMM yyyy"
                            className="min-w-0 flex-1"
                          />
                          {editData.due_date && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label="Clear due date"
                              onClick={() => setEditData(prev => ({ ...prev, due_date: '' }))}
                              className="h-9 px-2 text-gray-500 hover:text-gray-700"
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                    {editData.type !== (report.type || 'bug') && (
                      <p className="text-xs text-gray-500">
                        {editData.type === 'feature'
                          ? 'Features have no severity. The current severity is kept in case this becomes a bug again.'
                          : 'Leave Severity unchosen to restore the one it had as a bug, or Minor if it never had one.'}
                      </p>
                    )}
                    <div className="space-y-2">
                      <Label htmlFor="edit-issue-page-url">
                        Page URL{hasPageUrls && <span className="text-red-600"> *</span>}
                      </Label>
                      <PageUrlFields
                        idPrefix="edit-issue-page-url"
                        urls={editData.page_urls}
                        onChange={(page_urls) => setEditData(prev => ({ ...prev, page_urls }))}
                        errors={editErrors}
                        required={hasPageUrls}
                      />
                    </div>
                    <Textarea
                      value={editData.description}
                      onChange={(e) => setEditData(prev => ({ ...prev, description: e.target.value }))}
                      rows={8}
                      className="font-mono text-sm"
                    />
                    <div className="flex gap-2">
                      <Button onClick={saveEdit} disabled={loading}>
                        {loading ? 'Saving...' : 'Save Changes'}
                      </Button>
                      <Button variant="outline" onClick={() => {
                        setIsEditing(false)
                        setEditData(editDataFor(report))
                        setEditErrors({})
                      }}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {hasPageUrls && (
                      <div className="flex items-start gap-2 rounded-lg border bg-gray-50 px-3 py-2 text-sm">
                        <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                        <span className="shrink-0 text-gray-500">{report.page_urls!.length > 1 ? 'Page URLs' : 'Page URL'}</span>
                        <ul className="min-w-0 space-y-1">
                          {report.page_urls!.map(url => (
                            <li key={url} className="flex items-start gap-1.5">
                              <a
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="min-w-0 break-all text-blue-600 hover:underline"
                              >
                                {url}
                              </a>
                              <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="prose prose-sm max-w-none">
                      <p className="whitespace-pre-wrap text-gray-700 leading-relaxed">{report.description}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Resolution Summary: the latest first, then any earlier ones from before a reopen */}
            {resolutions.length > 0 && (
              <div className="bg-green-50 border border-green-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-green-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-green-600" />
                  <h2 className="font-medium text-green-800">{resolutions.length > 1 ? 'Resolutions' : 'Resolution'}</h2>
                  {resolutions.length > 1 && (
                    <span className="text-xs text-green-700 ml-1">{resolutions.length}</span>
                  )}
                </div>
                <div className="divide-y divide-green-200">
                  {resolutions.map((resolution, index) => (
                    <div key={resolution.id} className="p-5">
                      {(resolution.user || resolutions.length > 1) && (
                        <p className="mb-1.5 text-xs text-green-700">
                          {index === 0 ? (resolutions.length > 1 ? 'Latest' : 'Resolved') : 'Earlier'}
                          {resolution.user && <> by <span className="font-medium">{resolution.user.name}</span></>}
                          {resolution.created_at && <> · {formatDate(resolution.created_at)}</>}
                        </p>
                      )}
                      <p className="text-sm text-green-900 whitespace-pre-wrap">{resolution.summary}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Attachments */}
            <div className="bg-card border rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Paperclip className="w-4 h-4 text-gray-400" />
                  <h2 className="font-medium text-gray-900">Attachments</h2>
                  {report.attachments.length > 0 && (
                    <span className="text-xs text-gray-400 ml-1">{report.attachments.length}</span>
                  )}
                </div>
                {canEdit && (
                  <>
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={(e) => handleUploadAttachments(e.target.files)}
                      accept={ATTACHMENT_ACCEPT}
                      multiple
                      className="hidden"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading}
                      className="h-8"
                    >
                      {uploading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                          Uploading...
                        </>
                      ) : (
                        <>
                          <Upload className="w-3.5 h-3.5 mr-1.5" />
                          Add Files
                        </>
                      )}
                    </Button>
                  </>
                )}
              </div>
              <div className="p-5">
                {report.attachments.length === 0 ? (
                  <div className="text-center py-6">
                    <Paperclip className="w-8 h-8 text-gray-200 mx-auto mb-2" />
                    <p className="text-sm text-gray-400">No attachments yet</p>
                    {canEdit && (
                      <p className="text-xs text-gray-400 mt-1">Click "Add Files" to upload</p>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Image attachments - horizontal scroll with previews */}
                    {imageAttachments.length > 0 && (
                      <div className="mb-4">
                        <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-thin scrollbar-thumb-gray-300">
                          {imageAttachments.map((attachment, index) => (
                            <button
                              key={attachment.id}
                              onClick={() => openLightbox(imageAttachments, index)}
                              className="flex-shrink-0 group relative rounded-lg overflow-hidden border-2 border-transparent hover:border-blue-500 transition-all focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
                            >
                              <img
                                src={`/storage/${attachment.storage_path}`}
                                alt={attachment.original_filename}
                                className="w-32 h-24 object-cover"
                              />
                              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                                <div className="opacity-0 group-hover:opacity-100 transition-opacity bg-white/90 rounded-full p-2">
                                  <ExternalLink className="w-4 h-4 text-gray-700" />
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Video attachments - played in place */}
                    {videoAttachments.length > 0 && (
                      <div className="grid gap-3 sm:grid-cols-2 mb-4">
                        {videoAttachments.map((attachment) => (
                          <figure key={attachment.id} className="rounded-lg border overflow-hidden bg-black">
                            <video
                              src={`/storage/${attachment.storage_path}`}
                              controls
                              preload="metadata"
                              playsInline
                              className="w-full max-h-72"
                            />
                            <figcaption className="flex items-center gap-2 px-3 py-2 bg-gray-50 border-t">
                              <FileVideo className="w-4 h-4 text-purple-500 flex-shrink-0" />
                              <span className="text-xs text-gray-700 truncate flex-1">{attachment.original_filename}</span>
                              <a
                                href={`/storage/${attachment.storage_path}`}
                                download={attachment.original_filename}
                                className="text-gray-400 hover:text-gray-600"
                                title="Download"
                              >
                                <Download className="w-4 h-4" />
                              </a>
                            </figcaption>
                          </figure>
                        ))}
                      </div>
                    )}

                    {/* Other attachments */}
                    {fileAttachments.length > 0 && (
                      <div className="space-y-2">
                        {fileAttachments
                          .map((attachment) => (
                            <a
                              key={attachment.id}
                              href={`/storage/${attachment.storage_path}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border hover:bg-gray-100 hover:border-gray-300 transition-all group"
                            >
                              {isSpreadsheetAttachment(attachment)
                                ? <FileSpreadsheet className="w-5 h-5 text-green-600" />
                                : <File className="w-5 h-5 text-red-500" />}
                              <span className="text-sm text-gray-700 truncate flex-1 group-hover:text-blue-600">
                                {attachment.original_filename}
                              </span>
                              <Download className="w-4 h-4 text-gray-400 group-hover:text-gray-600" />
                            </a>
                          ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Comments */}
            <div className="bg-card border rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b flex items-center gap-2">
                <MessageCircle className="w-4 h-4 text-gray-400" />
                <h2 className="font-medium text-gray-900">Comments</h2>
                <span className="text-xs text-gray-400 ml-1">{report.comments?.length || 0}</span>
              </div>
              <div className="p-5">
                {report.comments && report.comments.length > 0 && (
                  <div className="space-y-4 mb-6">
                    {report.comments.map((comment) => (
                      <div key={comment.id} className="flex gap-3">
                        <div className={`w-8 h-8 rounded-full ${roleColors[comment.user.role] || roleColors.staff} flex items-center justify-center text-white text-xs font-medium flex-shrink-0`}>
                          {comment.user.name.charAt(0)}
                        </div>
                        <div className="flex-1 bg-gray-50 rounded-lg p-3">
                          <div className="flex items-center gap-2 mb-1">
                            <span className="font-medium text-sm text-gray-900">{comment.user.name}</span>
                            <span className="text-xs text-gray-400">{timeAgo(comment.created_at)}</span>
                            {comment.updated_at && comment.updated_at !== comment.created_at && (
                              <span className="text-xs text-gray-400">(edited)</span>
                            )}
                            {canManageComments && editingComment?.id !== comment.id && (
                              <div className="ml-auto flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setEditingComment({ id: comment.id, text: comment.comment })}
                                  className="p-1 rounded text-gray-400 hover:text-blue-600 hover:bg-white transition-colors"
                                  title="Edit comment"
                                  aria-label="Edit comment"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCommentToDelete(comment.id)}
                                  className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-white transition-colors"
                                  title="Delete comment"
                                  aria-label="Delete comment"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                          {editingComment?.id === comment.id ? (
                            <div className="space-y-2">
                              <Textarea
                                value={editingComment.text}
                                onChange={(e) => setEditingComment({ id: comment.id, text: e.target.value })}
                                rows={3}
                                maxLength={50000}
                                autoFocus
                              />
                              <div className="flex gap-2 justify-end">
                                <Button size="sm" variant="outline" onClick={() => setEditingComment(null)} disabled={loading}>Cancel</Button>
                                <Button
                                  size="sm"
                                  onClick={() => handleAction('edit_comment', { comment_id: comment.id, comment: editingComment.text })}
                                  disabled={loading || (!editingComment.text.trim() && !comment.attachments?.length)}
                                >
                                  {loading ? 'Saving...' : 'Save'}
                                </Button>
                              </div>
                            </div>
                          ) : comment.comment && (
                            <p className="text-sm text-gray-700 whitespace-pre-wrap">{comment.comment}</p>
                          )}
                          {comment.attachments && comment.attachments.some(isImageAttachment) && (
                            <div className="flex flex-wrap gap-2 mt-2">
                              {comment.attachments.filter(isImageAttachment).map((attachment, index, images) => (
                                <button
                                  key={attachment.id}
                                  type="button"
                                  onClick={() => openLightbox(images, index)}
                                  className="rounded-md overflow-hidden border hover:border-blue-500 transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500"
                                  title={attachment.original_filename}
                                >
                                  <img
                                    src={`/storage/${attachment.storage_path}`}
                                    alt={attachment.original_filename}
                                    loading="lazy"
                                    className="w-28 h-20 object-cover"
                                  />
                                </button>
                              ))}
                            </div>
                          )}
                          {comment.attachments && comment.attachments.some(a => !isImageAttachment(a)) && (
                            <div className="flex flex-col gap-1.5 mt-2">
                              {comment.attachments.filter(a => !isImageAttachment(a)).map(attachment => (
                                <a
                                  key={attachment.id}
                                  href={`/storage/${attachment.storage_path}`}
                                  download={attachment.original_filename}
                                  className="flex items-center gap-2 px-2.5 py-1.5 bg-white rounded-md border hover:border-blue-500 transition-colors group max-w-sm"
                                >
                                  <FileSpreadsheet className="w-4 h-4 text-green-600 flex-shrink-0" />
                                  <span className="text-sm text-gray-700 truncate flex-1 group-hover:text-blue-600">{attachment.original_filename}</span>
                                  <Download className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {canComment && (
                  <div className="flex gap-3">
                    <div className={`w-8 h-8 rounded-full ${roleColors[userRole] || roleColors.staff} flex items-center justify-center text-white text-xs font-medium flex-shrink-0`}>
                      {userRole.charAt(0).toUpperCase()}
                    </div>
                    <div className="flex-1">
                      <Textarea
                        value={newComment}
                        onChange={(e) => setNewComment(e.target.value)}
                        onPaste={handleCommentPaste}
                        placeholder="Add a comment... (paste a screenshot to attach it)"
                        rows={2}
                        className="resize-none mb-2"
                      />
                      {commentImages.length > 0 && (
                        <div className="flex flex-wrap gap-2 mb-2">
                          {commentImages.map(({ file, preview }, index) => (
                            <div key={preview ?? `${file.name}-${index}`} className="relative">
                              {preview ? (
                                <img src={preview} alt={file.name} title={file.name} className="w-20 h-16 object-cover rounded-md border" />
                              ) : (
                                <div title={file.name} className="w-20 h-16 rounded-md border bg-gray-50 flex flex-col items-center justify-center gap-1 px-1">
                                  <FileSpreadsheet className="w-5 h-5 text-green-600" />
                                  <span className="text-[10px] text-gray-600 truncate w-full text-center">{file.name}</span>
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={() => removeCommentImage(index)}
                                className="absolute -top-1.5 -right-1.5 rounded-full bg-gray-900/80 p-0.5 text-white hover:bg-gray-900"
                                aria-label={`Remove ${file.name}`}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between">
                        <input
                          ref={commentImageInputRef}
                          type="file"
                          accept={COMMENT_FILE_ACCEPT}
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            addCommentImages(Array.from(e.target.files ?? []))
                            e.target.value = ''
                          }}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => commentImageInputRef.current?.click()}
                          disabled={loading || commentImages.length >= MAX_COMMENT_FILES}
                        >
                          <ImagePlus className="w-4 h-4 mr-1" />
                          Add file
                        </Button>
                        <Button size="sm" onClick={handleAddComment} disabled={loading || (!newComment.trim() && commentImages.length === 0)}>
                          <Send className="w-4 h-4 mr-1" />
                          Comment
                        </Button>
                      </div>
                    </div>
                  </div>
                )}

                {!canComment && (!report.comments || report.comments.length === 0) && (
                  <div className="text-center py-8 text-gray-400">
                    <MessageCircle className="w-8 h-8 mx-auto mb-2 opacity-50" />
                    <p className="text-sm">No comments yet</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* People */}
            <div className="bg-card border rounded-xl p-5">
              <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wider mb-4">People</h3>
              <div className="space-y-4">
                <div>
                  <p className="text-xs text-gray-400 mb-2">Reporter</p>
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-full ${roleColors[report.reporter.role] || roleColors.staff} flex items-center justify-center text-white text-xs font-medium`}>
                      {report.reporter.name.charAt(0)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{report.reporter.name}</p>
                      <p className="text-xs text-gray-400 truncate">{report.reporter.email}</p>
                    </div>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${roleBadgeColors[report.reporter.role] || roleBadgeColors.client}`}>
                      {(report.reporter.role || 'staff').replace('_', ' ')}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Linked Issues */}
            {((report.outgoing_links && report.outgoing_links.length > 0) || (report.incoming_links && report.incoming_links.length > 0)) && (
              <div className="bg-card border rounded-xl p-5">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wider">Linked Issues</h3>
                </div>
                <div className="space-y-2">
                  {report.outgoing_links?.map((link) => (
                    <a
                      key={link.id}
                      href={`/reports/${link.target_report?.uuid}`}
                      className="block p-2 bg-gray-50 rounded-lg hover:bg-gray-100 transition-colors"
                    >
                      <p className="text-[10px] text-gray-400 uppercase">{link.link_type}</p>
                      <p className="text-sm text-gray-900 truncate">{link.target_report?.title}</p>
                    </a>
                  ))}
                  {report.incoming_links?.map((link) => (
                    <a
                      key={link.id}
                      href={`/reports/${link.source_report?.uuid}`}
                      className="block p-2 bg-gray-50 rounded-lg hover:bg-gray-100 transition-colors"
                    >
                      <p className="text-[10px] text-gray-400 uppercase">{link.link_type} (from)</p>
                      <p className="text-sm text-gray-900 truncate">{link.source_report?.title}</p>
                    </a>
                  ))}
                </div>
              </div>
            )}

            {/* Activity */}
            <div className="bg-card border rounded-xl p-5">
              <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wider mb-4">Activity</h3>
              <ol className="max-h-[32rem] overflow-y-auto pr-1">
                {timeline.map((entry, index) => (
                  <li key={entry.key} className="relative flex items-start gap-2 pb-4 text-xs last:pb-0">
                    {index < timeline.length - 1 && (
                      <span className="absolute left-2.5 top-6 bottom-0 w-px bg-border" aria-hidden="true" />
                    )}
                    <div className={`relative z-10 w-5 h-5 rounded-full ${roleColors[entry.user?.role || 'staff'] || roleColors.staff} flex items-center justify-center text-white text-[8px] font-medium flex-shrink-0 mt-0.5`}>
                      {(entry.user?.name ?? '?').charAt(0)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-gray-900">
                        <span className="font-medium">{entry.user?.name ?? 'System'}</span>
                      </p>
                      <p className="mt-0.5 font-medium text-gray-700">{entry.summary}</p>
                      {entry.details.length > 0 && (
                        <ul className="mt-1 space-y-0.5 text-gray-500">
                          {entry.details.map(detail => (
                            <li key={detail} className="break-words">{detail}</li>
                          ))}
                        </ul>
                      )}
                      {entry.quote && (
                        <p className="mt-1.5 rounded-md border-l-2 border-brand-gold bg-brand-paper px-2.5 py-1.5 text-gray-700 break-words whitespace-pre-wrap">
                          {shorten(entry.quote, 240)}
                        </p>
                      )}
                      <p className="mt-1 text-gray-400" title={new Date(entry.created_at).toLocaleString()}>
                        {timeAgo(entry.created_at)} · {new Date(entry.created_at).toLocaleString()}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      </div>

      {/* Resolve Modal */}
      {showResolveModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-xl p-6 w-full max-w-md">
            <h3 className="text-lg font-semibold mb-4">Resolve Issue</h3>
            <div className="space-y-4">
              <div>
                <Label>Resolution Summary</Label>
                <Textarea
                  value={resolutionSummary}
                  onChange={(e) => setResolutionSummary(e.target.value)}
                  placeholder="Describe how this issue was resolved..."
                  rows={4}
                />
              </div>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setShowResolveModal(false)}>Cancel</Button>
                <Button onClick={() => handleAction('resolve', { resolution_summary: resolutionSummary })} disabled={loading}>
                  {loading ? 'Resolving...' : 'Resolve Issue'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reopen Modal */}
      {showReopenModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-xl p-6 w-full max-w-md">
            <h3 className="text-lg font-semibold mb-4">Reopen Issue</h3>
            <div className="space-y-4">
              <div>
                <Label>Reason (Optional)</Label>
                <Textarea
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="Why does this issue need to be reopened?"
                  rows={4}
                />
              </div>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setShowReopenModal(false)}>Cancel</Button>
                <Button onClick={() => handleAction('reopen', { comment: reopenReason })} disabled={loading} variant="destructive">
                  {loading ? 'Reopening...' : 'Reopen Issue'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Comment Modal */}
      {commentToDelete !== null && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-xl p-6 w-full max-w-md">
            <h3 className="text-lg font-semibold mb-2">Delete Comment</h3>
            <p className="text-sm text-gray-600 mb-4">This comment and any files posted with it will be removed. This cannot be undone.</p>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={() => setCommentToDelete(null)} disabled={loading}>Cancel</Button>
              <Button onClick={() => handleAction('delete_comment', { comment_id: commentToDelete })} disabled={loading} variant="destructive">
                {loading ? 'Deleting...' : 'Delete Comment'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Image Lightbox/Carousel */}
      {lightboxOpen && lightboxImages.length > 0 && (
        <div
          className="fixed inset-0 bg-black/90 flex items-center justify-center z-50"
          onClick={() => setLightboxOpen(false)}
        >
          {/* Close button */}
          <button
            onClick={() => setLightboxOpen(false)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
          >
            <X className="w-6 h-6" />
          </button>

          {/* Download button */}
          <a
            href={`/storage/${lightboxImages[lightboxIndex].storage_path}`}
            download={lightboxImages[lightboxIndex].original_filename}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-4 right-16 p-2 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
          >
            <Download className="w-6 h-6" />
          </a>

          {/* Image counter */}
          <div className="absolute top-4 left-4 text-white/80 text-sm font-medium bg-black/30 px-3 py-1.5 rounded-full">
            {lightboxIndex + 1} / {lightboxImages.length}
          </div>

          {/* Previous button */}
          {lightboxImages.length > 1 && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setLightboxIndex((prev) => (prev === 0 ? lightboxImages.length - 1 : prev - 1))
              }}
              className="absolute left-4 p-3 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
            >
              <ChevronLeft className="w-8 h-8" />
            </button>
          )}

          {/* Main image */}
          <div
            className="max-w-[90vw] max-h-[85vh] flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={`/storage/${lightboxImages[lightboxIndex].storage_path}`}
              alt={lightboxImages[lightboxIndex].original_filename}
              className="max-w-full max-h-[85vh] object-contain rounded-lg shadow-2xl"
            />
          </div>

          {/* Next button */}
          {lightboxImages.length > 1 && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setLightboxIndex((prev) => (prev === lightboxImages.length - 1 ? 0 : prev + 1))
              }}
              className="absolute right-4 p-3 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
            >
              <ChevronRight className="w-8 h-8" />
            </button>
          )}

          {/* Filename */}
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/80 text-sm bg-black/30 px-4 py-2 rounded-full max-w-md truncate">
            {lightboxImages[lightboxIndex].original_filename}
          </div>

          {/* Thumbnail strip */}
          {lightboxImages.length > 1 && (
            <div className="absolute bottom-16 left-1/2 -translate-x-1/2 flex gap-2 p-2 bg-black/30 rounded-lg">
              {lightboxImages.map((attachment, index) => (
                <button
                  key={attachment.id}
                  onClick={(e) => {
                    e.stopPropagation()
                    setLightboxIndex(index)
                  }}
                  className={`w-12 h-12 rounded overflow-hidden border-2 transition-all ${
                    index === lightboxIndex ? 'border-white scale-110' : 'border-transparent opacity-60 hover:opacity-100'
                  }`}
                >
                  <img
                    src={`/storage/${attachment.storage_path}`}
                    alt={attachment.original_filename}
                    className="w-full h-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </AppLayout>
  )
}
