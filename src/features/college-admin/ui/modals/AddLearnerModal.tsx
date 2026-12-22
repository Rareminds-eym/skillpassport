
import { ArrowDownTrayIcon, CheckCircleIcon, DocumentArrowUpIcon, ExclamationTriangleIcon, UserPlusIcon, XMarkIcon } from '@heroicons/react/24/outline'
import Papa from 'papaparse'
import React, { useEffect, useRef, useState } from 'react'
import { apiPost } from '@/shared/api/apiClient'
import { uploadFile } from '@/shared/api/storageApiService'
import userApiService from '@/entities/user/api/userApiService'
import { validateFileSize } from '@/shared/lib/utils/file-validation'
import { getFileSizeLimit } from '@/shared/config/fileSizeLimits'
import { getLogger } from '@/shared/config/logging'
import { useAuthStore } from '@/shared/model/authStore'
import { learnerAdmissionService, type BulkUploadError } from '@/features/college-admin/api/learnerAdmissionService';
import { matchSchoolClass, normalizeAcademicYear, placeLearnersInSchoolClasses, type SchoolClassSeats } from '@/shared/lib/schoolClassPlacement'


interface DocumentUploadProgress {
  file: string
  progress: number
  status: 'uploading' | 'completed' | 'error'
  error?: string
}

interface EnrollmentDocument { name: string; url: string; size: number; type: string }
interface PendingEnrollment {
  userId: string | null
  name: string
  actorEmail: string
  organizationId: string
  uploaded: Map<File, EnrollmentDocument>
  complete: boolean
}

interface CsvLearnerRow {
  name?: string;
  profilepicture?: string;
  [column: string]: string | null | undefined;
  schoolClassId?: string | null;
}

// Validated row interface for enhanced preview
interface ValidatedLearner {
  rowNumber: number
  data: CsvLearnerRow
  isValid: boolean
  errors: string[]
}

export interface SeatAvailability {
  limited: boolean
  used: number
  limit: number | null
  remaining: number | null
  message?: string
}

function getSeatLimitError(avail: SeatAvailability | null | undefined, count: number): string | null {
  if (!avail?.limited || avail.limit === null || avail.remaining === null || count <= avail.remaining) return null
  return avail.message || (
    avail.remaining <= 0
      ? `Seat limit reached (${avail.used}/${avail.limit} seats used). Please upgrade or purchase additional seats.`
      : `Seat limit reached (${avail.remaining} of ${avail.limit} seats remaining). Please upgrade or purchase additional seats.`
  )
}

interface Props {
  isOpen: boolean
  onClose: () => void
  // For CSV imports the page may return a promise that resolves once the imported learners are visible.
  // Resolving to false means they did not all appear in time, so the modal does not report success.
  onSuccess?: (result?: { bulk?: boolean; emails?: string[]; expected?: number; partial?: boolean }) => void | boolean | Promise<void | boolean>
  seatAvailability?: SeatAvailability | null
  /** School Admin only: show and require the learner's class, and offer a profile picture, in Manual Entry. */
  showSchoolClass?: boolean
}

interface LearnerFormData {
  name: string
  email: string
  contactNumber: string
  dateOfBirth: string
  gender: string
  enrollmentNumber: string
  rollNumber: string
  academicYear: string
  grade: string
  section: string
  category: string
  quota: string
  guardianName: string
  guardianPhone: string
  guardianEmail: string
  guardianRelation: string
  address: string
  city: string
  state: string
  country: string
  pincode: string
  bloodGroup: string
  district: string
  documents: File[]
}

const logger = getLogger('add-learner-modal')

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const classHasNoSeat = (cls: SchoolClassSeats) => cls.max_learners != null && (cls.current_learners ?? 0) >= cls.max_learners

const matchesClass = (classes: SchoolClassSeats[], chosen: { academicYear: string; grade: string; section: string }) =>
  classes.some(cls => normalizeAcademicYear(cls.academic_year) === chosen.academicYear &&
    sameText(cls.grade, chosen.grade) && sameText(cls.section ?? '', chosen.section))

/** Dropdown choices without duplicates. A choice is full only when every class behind it is full. */
function classOptions(classes: SchoolClassSeats[], field: 'grade' | 'section') {
  const options: { name: string; full: boolean }[] = []
  for (const cls of classes) {
    const name = (cls[field] ?? '').trim()
    const existing = options.find(option => sameText(option.name, name))
    if (existing) existing.full = existing.full && classHasNoSeat(cls)
    else options.push({ name, full: classHasNoSeat(cls) })
  }
  return options.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

const AddLearnerModal: React.FC<Props> = ({ isOpen, onClose, onSuccess, seatAvailability: initialSeatAvailability = null, showSchoolClass = false }) => {
  const [loading, setLoading] = useState(false)
  const [seatAvailability, setSeatAvailability] = useState<SeatAvailability | null>(initialSeatAvailability)
  useEffect(() => {
    setSeatAvailability(initialSeatAvailability)
  }, [initialSeatAvailability, isOpen])
  const [enrollment, setEnrollment] = useState<PendingEnrollment | null>(null)
  const enrollmentRef = useRef<PendingEnrollment | null>(null)
  const submitting = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rememberEnrollment = (value: PendingEnrollment | null) => {
    enrollmentRef.current = value
    setEnrollment(value)
  }
  const requestClose = () => {
    if (submitting.current) return
    if (closeTimer.current) clearTimeout(closeTimer.current)
    onClose()
  }
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current) }, [])
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [mode, setMode] = useState<'manual' | 'csv'>('csv')
  const [csvFile, setCsvFile] = useState<File | null>(null)
  const [validatedlearners, setValidatedlearners] = useState<ValidatedLearner[]>([])
  const [showEnhancedPreview, setShowEnhancedPreview] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null)
  const [finalizingImport, setFinalizingImport] = useState(false)
  const csvValidation = useRef(0)
  const isMounted = useRef(true)
  useEffect(() => {
    isMounted.current = true
    return () => { isMounted.current = false; csvValidation.current++ }
  }, [])
  const [documentUploadProgress, setDocumentUploadProgress] = useState<DocumentUploadProgress[]>([])
  const [isUploadingDocuments, setIsUploadingDocuments] = useState(false)
  const [formData, setFormData] = useState<LearnerFormData>({
    name: '',
    email: '',
    contactNumber: '',
    dateOfBirth: '',
    gender: '',
    enrollmentNumber: '',
    rollNumber: '',
    academicYear: '',
    grade: '',
    section: '',
    category: '',
    quota: '',
    guardianName: '',
    guardianPhone: '',
    guardianEmail: '',
    guardianRelation: '',
    address: '',
    city: '',
    state: '',
    country: 'India',
    pincode: '',
    bloodGroup: '',
    district: '',
    documents: []
  })

  useEffect(() => {
    if (!isOpen) {
      csvValidation.current++
      if (enrollmentRef.current && !enrollmentRef.current.complete) return
      rememberEnrollment(null)
      setFormData({
        name: '',
        email: '',
        contactNumber: '',
        dateOfBirth: '',
        gender: '',
        enrollmentNumber: '',
        rollNumber: '',
        academicYear: '',
        grade: '',
        section: '',
        category: '',
        quota: '',
        guardianName: '',
        guardianPhone: '',
        guardianEmail: '',
        guardianRelation: '',
        address: '',
        city: '',
        state: '',
        country: 'India',
        pincode: '',
        bloodGroup: '',
        district: '',
        documents: []
      })
      setError(null)
      setSuccess(null)
      setLoading(false)
      setMode('manual')
      setCsvFile(null)
      setValidatedlearners([])
      setShowEnhancedPreview(false)
      setDocumentUploadProgress([])
      setIsUploadingDocuments(false)
      setPhoto(null)
      setPhotoError(null)
      uploadedPhoto.current = null
    }
  }, [isOpen])

  const [photo, setPhoto] = useState<File | null>(null)
  const [photoPreview, setPhotoPreview] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  // Kept so that a retry after a failed submit does not upload the same picture again.
  const uploadedPhoto = useRef<{ file: File; url: string } | null>(null)
  useEffect(() => {
    if (!photo) return
    const url = URL.createObjectURL(photo)
    setPhotoPreview(url)
    return () => { URL.revokeObjectURL(url); setPhotoPreview(null) }
  }, [photo])

  const handlePhotoSelection = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // so the same file can be chosen again after removing it
    if (!file) return
    const size = validateFileSize(file, { context: 'profile_photo' })
    const problem = PHOTO_TYPES.includes(file.type) ? size.error : 'The profile picture must be a JPG, PNG or WebP image.'
    setPhotoError(problem ?? null)
    if (!problem) setPhoto(file)
  }

  const uploadPhoto = async (file: File): Promise<string> => {
    if (uploadedPhoto.current?.file === file) return uploadedPhoto.current.url
    try {
      const result = await uploadFile(file, { filename: file.name, context: 'profile_photo' })
      if (!result?.success || !result.url) throw new Error(result?.error || 'Upload failed')
      uploadedPhoto.current = { file, url: result.url }
      return result.url
    } catch (failure: unknown) {
      logger.error('Could not upload the profile picture', failure instanceof Error ? failure : new Error(String(failure)))
      throw new Error('The profile picture could not be uploaded, so the learner was not added. Try again, or remove the picture.')
    }
  }

  const [classLoad, setClassLoad] = useState<'loading' | 'ready' | 'error'>('loading')
  const [classReload, setClassReload] = useState(0)
  const [classChoices, setClassChoices] = useState<SchoolClassSeats[]>([])

  useEffect(() => {
    if (!isOpen || !showSchoolClass || mode !== 'manual') return
    let active = true
    setClassLoad('loading')
    apiPost<{ data: SchoolClassSeats[] }>('/college-admin/admissions', { action: 'get-admission-classes' }).then((result) => {
      if (!active) return
      // The sync cannot match a class without a section or with an unreadable year.
      const usable = (result?.data ?? []).filter(cls => cls.section?.trim() && normalizeAcademicYear(cls.academic_year))
      setClassChoices(usable)
      // Clear a chosen class that no longer exists, so the form never submits a hidden value.
      setFormData(prev => !prev.section || matchesClass(usable, prev) ? prev : { ...prev, academicYear: '', grade: '', section: '' })
      setClassLoad('ready')
    }).catch((failure: unknown) => {
      if (!active) return
      logger.error('Could not load school classes', failure instanceof Error ? failure : new Error(String(failure)))
      setClassLoad('error')
    })
    return () => { active = false }
  }, [isOpen, showSchoolClass, mode, classReload])

  const academicYears = [...new Set(classChoices.map(cls => normalizeAcademicYear(cls.academic_year)!))].sort().reverse()
  const yearClasses = classChoices.filter(cls => normalizeAcademicYear(cls.academic_year) === formData.academicYear)
  const grades = classOptions(yearClasses, 'grade')
  const sections = classOptions(yearClasses.filter(cls => sameText(cls.grade, formData.grade)), 'section')

  // A new year or grade has its own sections, so the later choices are cleared.
  const handleClassChange = (field: 'academicYear' | 'grade' | 'section', value: string) => {
    if (field === 'academicYear') handleInputChange('grade', '')
    if (field !== 'section') handleInputChange('section', '')
    handleInputChange(field, value)
  }

  // Download sample CSV template
  const downloadSampleCSV = () => {
    // Determine context (college vs school) from localStorage
    const userStr = (useAuthStore.getState().user ? JSON.stringify(useAuthStore.getState().user) : localStorage.getItem("user"))
    let isCollegeContext = false
    let userRole = null

    try {
      const userData = JSON.parse(userStr || '{}')
      const collegeId = userData.collegeId || null
      userRole = userData.role || null
      isCollegeContext = !!(collegeId || userRole === 'college_admin')
    } catch (e) {
      logger.error('Error parsing user data from localStorage', e instanceof Error ? e : new Error(String(e)))
    }

    let sampleData
    let filename

    if (isCollegeContext) {
      // University/College template
      filename = 'college_learner_import_template.csv'
      sampleData = [
        ['name', 'email', 'contactNumber', 'alternateNumber', 'dateOfBirth', 'gender', 'enrollmentNumber', 'registrationNumber', 'rollNumber', 'admissionNumber', 'category', 'quota', 'academicYear', 'bloodGroup', 'district', 'university', 'profilePicture', 'guardianName', 'guardianPhone', 'guardianEmail', 'guardianRelation', 'address', 'city', 'state', 'country', 'pincode'],
        ['Priya Sharma', 'priya.sharma@university.edu', '919876501234', '919876543299', '2002-04-15', 'Female', 'UNI2024101', 'REG2024101', 'CS2024001', 'ADM2024101', 'General', 'Merit', '2024-25', 'O+', 'Mumbai', 'Mumbai University', 'https://i.pravatar.cc/150?img=25', 'Rajesh Sharma', '919877654321', 'rajesh.sharma@parent.com', 'Father', 'Flat 301 Sunrise Apartments Andheri West', 'Mumbai', 'Maharashtra', 'India', '400053'],
        ['Arjun Patel', 'arjun.patel@university.edu', '919876502345', '', '2001-08-22', 'Male', 'UNI2024102', 'REG2024102', 'ME2024002', 'ADM2024102', 'OBC', 'Merit', '2024-25', 'A+', 'Pune', 'Pune University', 'https://i.pravatar.cc/150?img=33', 'Priya Patel', '919877654322', 'priya.patel@parent.com', 'Mother', 'Bungalow 12 Green Valley Society Borivali', 'Pune', 'Maharashtra', 'India', '411001'],
        ['Meera Reddy', 'meera.reddy@university.edu', '919876503456', '919876543298', '2003-12-10', 'Female', 'UNI2024103', 'REG2024103', 'EC2024003', 'ADM2024103', 'SC', 'Sports', '2024-25', 'B+', 'Bangalore', 'Bangalore University', 'https://i.pravatar.cc/150?img=47', 'Venkatesh Reddy', '919877654323', 'venkatesh.reddy@parent.com', 'Father', 'Tower B 1502 Oberoi Heights Electronic City', 'Bangalore', 'Karnataka', 'India', '560100']
      ]
    } else {
      // School template
      filename = 'learner_import_template.csv'
      sampleData = [
        ['name', 'email', 'contactNumber', 'alternateNumber', 'dateOfBirth', 'gender', 'enrollmentNumber', 'registrationNumber', 'rollNumber', 'admissionNumber', 'category', 'quota', 'grade', 'section', 'academicYear', 'bloodGroup', 'district', 'collegeSchoolName', 'profilePicture', 'guardianName', 'guardianPhone', 'guardianEmail', 'guardianRelation', 'address', 'city', 'state', 'country', 'pincode'],
        ['Aarav Sharma', 'aarav.sharma@school.com', '919876501234', '919876543299', '2010-04-15', 'Male', 'ENR2024101', 'REG2024101', '1', 'ADM2024101', 'General', 'Merit', '10', 'A', '2024-25', 'O+', 'Mumbai', 'Delhi Public School Mumbai', 'https://i.pravatar.cc/150?img=12', 'Rajesh Sharma', '919877654321', 'rajesh.sharma@parent.com', 'Father', 'Flat 301 Sunrise Apartments Andheri West', 'Mumbai', 'Maharashtra', 'India', '400053'],
        ['Diya Patel', 'diya.patel@school.com', '919876502345', '', '2011-08-22', 'Female', 'ENR2024102', 'REG2024102', '2', 'ADM2024102', 'OBC', 'Merit', '9', 'B', '2024-25', 'A+', 'Mumbai', 'Delhi Public School Mumbai', 'https://i.pravatar.cc/150?img=47', 'Priya Patel', '919877654322', 'priya.patel@parent.com', 'Mother', 'Bungalow 12 Green Valley Society Borivali', 'Mumbai', 'Maharashtra', 'India', '400092'],
        ['Arjun Reddy', 'arjun.reddy@school.com', '919876503456', '919876543298', '2012-12-10', 'Male', 'ENR2024103', 'REG2024103', '3', 'ADM2024103', 'SC', 'Sports', '8', 'C', '2024-25', 'B+', 'Mumbai', 'Delhi Public School Mumbai', 'https://i.pravatar.cc/150?img=33', 'Venkatesh Reddy', '919877654323', 'venkatesh.reddy@parent.com', 'Father', 'Tower B 1502 Oberoi Heights Goregaon East', 'Mumbai', 'Maharashtra', 'India', '400063']
      ]
    }

    const csv = sampleData.map(row => row.map(cell => `"${cell}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.URL.revokeObjectURL(url)
  }

  const handleInputChange = (field: keyof LearnerFormData, value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }))
    setError(null)
    setSuccess(null)
  }

  const validateEmail = (email: string): boolean => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    return emailRegex.test(email)
  }

  const validateForm = (): boolean => {
    // Basic Information - Required fields
    if (!formData.name.trim()) {
      setError('Full Name is required')
      return false
    }
    if (!formData.email.trim()) {
      setError('Email is required')
      return false
    }
    if (!validateEmail(formData.email)) {
      setError('Invalid email format')
      return false
    }
    if (!formData.contactNumber.trim()) {
      setError('Contact Number is required')
      return false
    }
    if (!validatePhoneFormat(formData.contactNumber)) {
      setError('Invalid contact number format')
      return false
    }

    // Enrollment Information - Required fields
    if (!formData.enrollmentNumber.trim()) {
      setError('Enrollment Number is required')
      return false
    }
    if (!formData.rollNumber.trim()) {
      setError('Roll Number is required')
      return false
    }
    if (!validateRollNumber(formData.rollNumber)) {
      setError('Roll number must be 3-20 characters long and contain only letters, numbers, and hyphens')
      return false
    }

    // Class - Required fields (School Admin)
    if (showSchoolClass) {
      if (!formData.academicYear) {
        setError('Academic Year is required')
        return false
      }
      if (!formData.grade) {
        setError('Grade is required')
        return false
      }
      if (!formData.section) {
        setError('Section is required')
        return false
      }
    }

    // Category & Quota Information - Required fields
    if (!formData.category.trim()) {
      setError('Category is required')
      return false
    }
    if (!formData.quota.trim()) {
      setError('Quota is required')
      return false
    }

    // Personal Information - Required fields
    if (!formData.dateOfBirth.trim()) {
      setError('Date of Birth is required')
      return false
    }
    if (!formData.gender.trim()) {
      setError('Gender is required')
      return false
    }
    if (!formData.bloodGroup.trim()) {
      setError('Blood Group is required')
      return false
    }

    // Guardian Information - Required fields
    if (!formData.guardianName.trim()) {
      setError('Guardian Name is required')
      return false
    }
    if (!formData.guardianPhone.trim()) {
      setError('Guardian Phone is required')
      return false
    }
    if (!validatePhoneFormat(formData.guardianPhone)) {
      setError('Invalid guardian phone number format')
      return false
    }
    if (!formData.guardianEmail.trim()) {
      setError('Guardian Email is required')
      return false
    }
    if (!validateEmail(formData.guardianEmail)) {
      setError('Invalid guardian email format')
      return false
    }
    if (!formData.guardianRelation.trim()) {
      setError('Guardian Relation is required')
      return false
    }

    // Address Information - Required fields
    if (!formData.address.trim()) {
      setError('Address is required')
      return false
    }
    if (!formData.city.trim()) {
      setError('City is required')
      return false
    }
    if (!formData.state.trim()) {
      setError('State is required')
      return false
    }
    if (!formData.country.trim()) {
      setError('Country is required')
      return false
    }
    if (!formData.pincode.trim()) {
      setError('Pincode is required')
      return false
    }
    if (!formData.district.trim()) {
      setError('District is required')
      return false
    }

    // Document Upload - Required (at least one document)
    if (formData.documents.length === 0) {
      setError('At least one document is required')
      return false
    }

    return true
  }

  const handleSubmit = async () => {
    if (submitting.current || enrollmentRef.current?.complete) return
    if (!enrollmentRef.current && !validateForm()) return

    submitting.current = true
    setLoading(true)
    setError(null)
    setSuccess(null)

    try {
      // Get current user from localStorage (custom auth - same as teacher onboarding)
      const userEmail = (useAuthStore.getState().user?.email || localStorage.getItem("userEmail"))

      if (!userEmail) {
        throw new Error('You are not logged in. Please login and try again.')
      }

      const context = await apiPost<{ data: { id: string; organization_type: string; seat_availability?: SeatAvailability | null } }>('/college-admin/admissions', {
        action: 'get-admission-context',
      })
      if (!context?.data?.id) throw new Error('Your enrollment organization could not be verified.')
      if (context.data.seat_availability) {
        setSeatAvailability(context.data.seat_availability)
        const seatErr = !enrollmentRef.current ? getSeatLimitError(context.data.seat_availability, 1) : null
        if (seatErr) throw new Error(seatErr)
      }
      const schoolId = context.data.organization_type === 'school' ? context.data.id : null
      const collegeId = context.data.organization_type === 'college' ? context.data.id : null

      let pending = enrollmentRef.current
      if (pending && (pending.actorEmail !== userEmail || pending.organizationId !== context.data.id)) {
        throw new Error('Enrollment incomplete: sign in to the original administrator and institution before retrying documents.')
      }
      if (!pending) {
        const profilePicture = showSchoolClass && photo ? await uploadPhoto(photo) : null

        // Call Cloudflare Worker via userApiService

        const data = await userApiService.createLearner({
          userEmail: userEmail,
          schoolId: schoolId,
          collegeId: collegeId,
          learner: {
            name: formData.name.trim(),
            email: formData.email.trim().toLowerCase(),
            contactNumber: formData.contactNumber.trim(),
            dateOfBirth: formData.dateOfBirth || null,
            gender: formData.gender || null,
            enrollmentNumber: formData.enrollmentNumber.trim() || null,
            rollNumber: formData.rollNumber.trim() || null,
            ...(showSchoolClass ? { grade: formData.grade, section: formData.section, academicYear: formData.academicYear } : {}),
            ...(profilePicture ? { profilePicture } : {}),
            category: formData.category || null,
            quota: formData.quota || null,
            guardianName: formData.guardianName.trim() || null,
            guardianPhone: formData.guardianPhone.trim() || null,
            guardianEmail: formData.guardianEmail.trim() || null,
            guardianRelation: formData.guardianRelation.trim() || null,
            address: formData.address.trim() || null,
            city: formData.city.trim() || null,
            state: formData.state.trim() || null,
            country: formData.country || 'India',
            pincode: formData.pincode.trim() || null,
            district: formData.district.trim() || null,
            bloodGroup: formData.bloodGroup || null,
            approval_status: 'approved',
            learner_type: 'educator_added'
            // Note: No documents sent initially
          }
        })

        pending = {
          userId: data.data?.data?.authUserId || null, name: formData.name,
          actorEmail: userEmail, organizationId: context.data.id, uploaded: new Map(), complete: false,
        }
        rememberEnrollment(pending)
      }
      if (!pending.userId) throw new Error('Enrollment incomplete: the account was created, but its identity was not confirmed. Contact support; do not create another account.')

      const remaining = formData.documents.filter(file => !pending.uploaded.has(file))
      if (remaining.length) {
        const uploaded = await uploadDocumentsAfterlearnerCreation(remaining)
        for (const { file, document } of uploaded) pending.uploaded.set(file, document)
        if (pending.uploaded.size !== formData.documents.length) {
          throw new Error('Enrollment incomplete: document upload failed. Retry documents to upload the remaining files; the account already exists.')
        }
      }
      // The learner record in SkillPassport is created by the sync queue a few seconds after the
      // account. Until then the API answers 409 LEARNER_PROJECTION_PENDING, so wait and retry.
      for (let attempt = 1; ; attempt++) {
        try {
          await updatelearnerDocuments(pending.userId, [...pending.uploaded.values()])
          break
        } catch (failure) {
          const pendingProjection = (failure as { code?: string })?.code === 'LEARNER_PROJECTION_PENDING'
          if (pendingProjection && attempt < 8 && isMounted.current) {
            await new Promise(resolve => setTimeout(resolve, 1500))
            continue
          }
          throw new Error(`Enrollment incomplete: document linking failed. ${failure instanceof Error ? failure.message : 'Please retry documents.'}`)
        }
      }
      rememberEnrollment({ ...pending, complete: true })
      setSuccess(`✅ Learner "${pending.name}" created successfully with ${pending.uploaded.size} document${pending.uploaded.size === 1 ? '' : 's'}!`)
      setError(null)
      onSuccess?.()
      closeTimer.current = setTimeout(() => { if (isMounted.current) onClose() }, 1500)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create learner. Please try again.')
      setSuccess(null)
      // No account was created: the class may have filled up, so refresh the "Full" labels.
      if (showSchoolClass && !enrollmentRef.current) setClassReload(n => n + 1)
    } finally {
      submitting.current = false
      setLoading(false)
    }
  }

  // Validation helper functions
  const validateEmailFormat = (email: string): boolean => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    return emailRegex.test(email)
  }

  const validatePhoneFormat = (phone: string): boolean => {
    const cleaned = phone.replace(/[\s-]/g, '')
    const phoneRegex = /^(\+?\d{1,3})?\d{10}$/
    return phoneRegex.test(cleaned)
  }

  const validateRollNumber = (rollNumber: string): boolean => {
    // Roll number validation rules:
    // - Must be alphanumeric
    // - Length between 3-20 characters
    // - Can contain letters, numbers, and hyphens
    if (!rollNumber.trim()) return true // Optional field
    const rollRegex = /^[A-Za-z0-9-]{3,20}$/
    return rollRegex.test(rollNumber.trim())
  }

  // Convert date from DD-MM-YYYY or DD/MM/YYYY to YYYY-MM-DD format
  const convertDateFormat = (dateStr: string): string | null => {
    if (!dateStr || dateStr.trim() === '') return null

    const trimmed = dateStr.trim()

    // If already in YYYY-MM-DD format, return as-is
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed
    }

    // Handle DD-MM-YYYY or DD/MM/YYYY format
    const ddmmyyyyRegex = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/
    const match = trimmed.match(ddmmyyyyRegex)

    if (match) {
      const [, day, month, year] = match
      // Pad day and month with leading zeros if needed
      const paddedDay = day.padStart(2, '0')
      const paddedMonth = month.padStart(2, '0')
      const convertedDate = `${year}-${paddedMonth}-${paddedDay}`

      // Validate the converted date
      const dateObj = new Date(convertedDate)
      if (dateObj.getFullYear() == parseInt(year) &&
        dateObj.getMonth() == parseInt(month) - 1 &&
        dateObj.getDate() == parseInt(day)) {
        return convertedDate
      }
    }

    // If no pattern matches, try to parse as-is and convert
    try {
      const dateObj = new Date(trimmed)
      if (!isNaN(dateObj.getTime())) {
        return dateObj.toISOString().split('T')[0]
      }
    } catch (e: unknown) {
      logger.error('Error parsing date', e instanceof Error ? e : new Error(String(e)))
    }

    return null
  }


  const removeDocument = (index: number) => {
    setFormData(prev => ({
      ...prev,
      documents: prev.documents.filter((_, i) => i !== index)
    }))
  }

  // Simple document selection (no immediate upload)
  const handleDocumentSelection = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    const validFiles = files.filter(file => {
      const validTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/jpg']
      // Validate file size using centralized validation
      const sizeValidation = validateFileSize(file, { context: 'document' })
      return validTypes.includes(file.type) && sizeValidation.valid
    })

    if (validFiles.length !== files.length) {
      setError(`Some files were rejected. Only PDF, JPG, PNG files under ${getFileSizeLimit('document').displaySize} are allowed.`)
    }

    if (validFiles.length === 0) return

    // Add files to local state (keep in browser memory)
    setFormData(prev => ({
      ...prev,
      documents: [...prev.documents, ...validFiles].slice(0, 5) // Max 5 files
    }))

    setError(null) // Clear any previous errors
  }

  // Upload documents after learner creation
  const uploadDocumentsAfterlearnerCreation = async (files: File[]): Promise<Array<{ file: File; document: EnrollmentDocument }>> => {
    if (files.length === 0) return []

    setIsUploadingDocuments(true)
    const uploadedDocs: Array<{ file: File; document: EnrollmentDocument }> = []

    // Initialize progress tracking
    const progressTracking: DocumentUploadProgress[] = files.map(file => ({
      file: file.name,
      progress: 0,
      status: 'uploading'
    }))
    setDocumentUploadProgress(progressTracking)

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]

        // Update progress
        setDocumentUploadProgress(prev =>
          prev.map((item, idx) =>
            idx === i ? { ...item, progress: 10, status: 'uploading' } : item
          )
        )

        try {
          // Upload to storage service with real learner ID
          const result = await uploadFile(file, { filename: file.name, context: 'document' })

          if (result.success && result.url) {
            uploadedDocs.push({ file, document: {
              name: file.name,
              url: result.url,
              size: file.size,
              type: file.type
            } })

            // Update progress to completed
            setDocumentUploadProgress(prev =>
              prev.map((item, idx) =>
                idx === i ? { ...item, progress: 100, status: 'completed' } : item
              )
            )
          } else {
            // Update progress to error
            setDocumentUploadProgress(prev =>
              prev.map((item, idx) =>
                idx === i ? {
                  ...item,
                  progress: 0,
                  status: 'error',
                  error: result.error || 'Upload failed'
                } : item
              )
            )
          }
        } catch (error: unknown) {
          logger.error(`Error uploading ${file.name}`, error instanceof Error ? error : new Error(String(error)))
          setDocumentUploadProgress(prev =>
            prev.map((item, idx) =>
              idx === i ? {
                ...item,
                progress: 0,
                status: 'error',
                error: error instanceof Error ? error.message : 'Upload failed'
              } : item
            )
          )
        }
      }
    } finally {
      setIsUploadingDocuments(false)
    }

    return uploadedDocs
  }

  // Update learner record with document URLs
  const updatelearnerDocuments = async (learnerId: string, documents: Array<{ name: string, url: string, size: number, type: string }>) => {
    try {
      // Use the API service to update documents
      await userApiService.updatelearnerDocuments({ userId: learnerId }, documents)
    } catch (error: unknown) {
      logger.error('Error updating learner documents', error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  }

  const handleCSVUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const ticket = ++csvValidation.current
    const current = () => isMounted.current && ticket === csvValidation.current
    setCsvFile(file)
    setUploadProgress(null)
    setError(null)
    setSuccess(null)
    setValidatedlearners([])
    setShowEnhancedPreview(false)
    setLoading(true)

    // Parse CSV using PapaParse
    Papa.parse<CsvLearnerRow>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (header) => header.trim().toLowerCase().replace(/[^a-z0-9]/g, ''),
      complete: async (results) => {
        if (!current()) return
        try {
          if (results.errors.length > 0) {
            const errorMsg = results.errors.map(e => `Row ${(e.row ?? 0) + 1}: ${e.message}`).join(', ')
            setError(`CSV parsing errors: ${errorMsg}`)
            setLoading(false)
            return
          }

          if (!results.data || results.data.length === 0) {
            setError('CSV file is empty or contains no valid data')
            setLoading(false)
            return
          }

          // Validate required columns
          const firstRow = results.data[0]
          const hasName = 'name' in firstRow
          const hasEmail = 'email' in firstRow
          const hasContact = 'contactnumber' in firstRow

          if (!hasName || !hasEmail || !hasContact) {
            setError('CSV must contain required columns: name, email, contactNumber')
            setLoading(false)
            return
          }

          const context = await apiPost<{ data: { id: string; organization_type: string; seat_availability?: SeatAvailability | null } }>('/college-admin/admissions', {
            action: 'get-admission-context',
          })
          if (!current()) return
          if (!context?.data?.id) throw new Error('Your enrollment organization could not be verified.')
          if (context.data.seat_availability) {
            setSeatAvailability(context.data.seat_availability)
          }
          const latestSeatAvailability = context.data.seat_availability ?? seatAvailability
          const schoolId = context.data.organization_type === 'school' ? context.data.id : null
          const collegeId = context.data.organization_type === 'college' ? context.data.id : null

          // Collect unique class combinations from CSV
          const classesToCheck = new Map<string, { grade: string; section: string }>()
            ; results.data.forEach((learner) => {
              const grade = learner.grade || learner.class
              const section = learner.section || learner.division
              if (grade && section) {
                const key = `${grade}-${section}`
                if (!classesToCheck.has(key)) {
                  classesToCheck.set(key, { grade, section })
                }
              }
            })

          // Check which classes exist in database and store their IDs
          const existingClasses = new Set<string>()
          const classIdMap = new Map<string, string>() // Map of "grade-section" to class_id
          let schoolClasses: SchoolClassSeats[] = []

          if ((schoolId || collegeId) && classesToCheck.size > 0) {
            // Use college or school endpoint based on which ID we have
            const classResult = await apiPost<{ data: SchoolClassSeats[] }>('/college-admin/admissions', {
              action: 'get-admission-classes',
              organization_id: context.data.id,
            })
            if (!current()) return
            const classes = classResult?.data || []
            schoolClasses = classes

            classes.forEach((cls) => {
              const key = `${cls.grade}-${cls.section}`
              existingClasses.add(key)
              classIdMap.set(key, cls.id)
            })
          }

          // Validate ALL rows and create enhanced preview
          const validated: ValidatedLearner[] = results.data.map((learner, index) => {
            const rowNum = index + 2 // +2 for header row and 0-index
            const errors: string[] = []

            // Validate required fields
            if (!learner.name || !learner.name.trim()) {
              errors.push('Name is required')
            }
            if (!learner.email || !learner.email.trim()) {
              errors.push('Email is required')
            } else if (!validateEmailFormat(learner.email)) {
              errors.push('Invalid email format')
            }
            if (!learner.contactnumber || !learner.contactnumber.trim()) {
              errors.push('Contact number is required')
            } else if (!validatePhoneFormat(learner.contactnumber)) {
              errors.push('Invalid phone format')
            }

            // Validate class exists if grade and section provided
            const grade = learner.grade || learner.class
            const section = learner.section || learner.division
            let schoolClassId: string | null = null

            if (schoolId) {
              // School classes are matched on grade, section and academic year; seats are checked below.
              const placement = matchSchoolClass({ grade, section, academicYear: learner.academicyear }, schoolClasses)
              if (placement.error) errors.push(placement.error)
            } else if (grade && section) {
              const classKey = `${grade}-${section}`
              const exists = existingClasses.has(classKey)
              if (!exists) {
                errors.push(`Class ${grade}-${section} does not exist. Please create the class first.`)
              } else {
                // Get the class ID
                schoolClassId = classIdMap.get(classKey) || null
              }
            } else if (grade && !section) {
              errors.push('Section is required when grade is provided')
            } else if (!grade && section) {
              errors.push('Grade is required when section is provided')
            }

            // Validate date format if provided
            if (learner.dateofbirth && learner.dateofbirth.trim()) {
              const convertedDate = convertDateFormat(learner.dateofbirth)
              if (!convertedDate) {
                errors.push('Invalid date format. Use DD-MM-YYYY, DD/MM/YYYY, or YYYY-MM-DD')
              }
            }

            // Store the schoolClassId in the learner data
            learner.schoolClassId = schoolClassId

            return {
              rowNumber: rowNum,
              data: { ...learner, grade, section },
              isValid: errors.length === 0,
              errors
            }
          })

          if (schoolId) {
            // Seats go to the rows that are otherwise valid, in CSV order; the rest are rejected as full.
            const valid = validated.filter(row => row.isValid)
            const placements = placeLearnersInSchoolClasses(valid.map(row => ({
              grade: row.data.grade, section: row.data.section, academicYear: row.data.academicyear,
            })), schoolClasses)
            valid.forEach((row, i) => {
              const placement = placements[i]
              row.data.schoolClassId = placement.classId
              if (placement.error) {
                row.errors.push(placement.error)
                row.isValid = false
              }
            })
          }

          setValidatedlearners(validated)
          setShowEnhancedPreview(true)
          const seatErr = getSeatLimitError(latestSeatAvailability, validated.filter(s => s.isValid).length)
          if (seatErr) setError(seatErr)
        } catch (err: unknown) {
          if (current()) setError(`Error validating CSV: ${err instanceof Error ? err.message : String(err)}`)
        } finally {
          if (current()) setLoading(false)
        }
      },
      error: (error) => {
        if (!current()) return
        setError(`Failed to parse CSV: ${error.message}`)
        setLoading(false)
      }
    })
  }

  const handleCSVSubmit = async () => {
    if (!csvFile) {
      setError('Please select a CSV file')
      return
    }

    const ticket = csvValidation.current
    const current = () => isMounted.current && ticket === csvValidation.current
    setLoading(true)
    setError(null)
    setSuccess(null)

    try {
      const context = await apiPost<{ data: { id: string; seat_availability?: SeatAvailability | null } }>('/college-admin/admissions', {
        action: 'get-admission-context',
      })
      if (!current()) return
      if (!context?.data?.id) throw new Error('Your enrollment organization could not be verified.')
      const organizationId = context.data.id

      // Submit exactly the rows shown as importable; the worker validates them again.
      const importable = validatedlearners.filter(row => row.isValid).map(row => row.data)
      if (!importable.length) throw new Error('There are no valid rows to import. Correct the CSV and validate it again.')
      if (context.data.seat_availability) {
        setSeatAvailability(context.data.seat_availability)
        const seatErr = getSeatLimitError(context.data.seat_availability, importable.length)
        if (seatErr) throw new Error(seatErr)
      }
      const csvText = Papa.unparse(importable)

      // Queue bulk upload
      const queueResult = await learnerAdmissionService.queueBulkUpload(csvText, organizationId)
      if (!current()) return
      if (!queueResult.success) {
        setError(queueResult.error?.message || 'Failed to queue bulk upload')
        setLoading(false)
        return
      }

      const batchId = queueResult.data.batch_id
      if (!batchId) {
        if (!current()) return
        setError('Failed to get batch ID from queue response')
        setLoading(false)
        return
      }

      const MAX_POLL_ATTEMPTS = 60
      let pollAttempts = 0

      const poll = async () => {
        if (!current()) return

        if (pollAttempts >= MAX_POLL_ATTEMPTS) {
          if (current()) {
            setError('Upload processing timeout. Please check status manually.')
            setLoading(false)
          }
          return
        }
        pollAttempts++

        try {
          const statusResult = await learnerAdmissionService.getBulkStatus(batchId)
          if (!current()) return
          if (!statusResult.success) {
            setError(statusResult.error?.message || 'Failed to check upload status')
            setLoading(false)
            return
          }

          const s = statusResult.data
          if (s.status === 'processing' && s.total_rows > 0) {
            setUploadProgress({ current: s.processed_rows, total: s.total_rows })
          }

          if (s.status === 'completed' || s.status === 'failed') {
            let errorList: string[] = []
            const failedRowsByEmail = new Map<string, number>()
            if (s.failed_count > 0) {
              const errResult = await learnerAdmissionService.getBulkErrors(batchId)
              if (!current()) return
              if (errResult.success) {
                errorList = errResult.data.errors.map((e: BulkUploadError) => `Row ${e.row}: ${e.error}`)
                for (const e of errResult.data.errors) {
                  const email = String(e.email || '').trim().toLowerCase()
                  if (email) failedRowsByEmail.set(email, (failedRowsByEmail.get(email) ?? 0) + 1)
                }
              }
            }
            // One learner per email: an email counts as imported while it has more rows than failed rows.
            // A repeated email in the file fails only its extra row, so the first row's learner is still waited for.
            const rowsByEmail = new Map<string, number>()
            for (const row of importable) {
              const email = String(row.email || '').trim().toLowerCase()
              if (email) rowsByEmail.set(email, (rowsByEmail.get(email) ?? 0) + 1)
            }
            const importedEmails = [...rowsByEmail]
              .filter(([email, rows]) => rows > (failedRowsByEmail.get(email) ?? 0))
              .map(([email]) => email)
            setUploadProgress(null)

            // Imported accounts reach the learner list through the sync queue, a few at a time.
            // Stay on the loading screen until the page reports they are visible.
            let allVisible = true
            if (s.success_count > 0) {
              setFinalizingImport(true)
              try {
                allVisible = (await onSuccess?.({
                  bulk: true,
                  // Only the learners that were imported: a failed row's email may already be on the list
                  // (e.g. "Already a member"), which would otherwise count as arrived.
                  emails: importedEmails,
                  // Count emails, not rows, so the target matches what the list can show; never above the worker's count.
                  expected: Math.min(importedEmails.length, s.success_count),
                  partial: s.failed_count > 0,
                })) !== false
              } finally {
                if (current()) setFinalizingImport(false)
              }
              if (!current()) return
            }
            setLoading(false)
            // This CSV has been processed; clear its preview so the same rows cannot be imported again.
            setCsvFile(null)
            setValidatedlearners([])
            setShowEnhancedPreview(false)

            const failedRows = `${s.failed_count} failed:\n${errorList.slice(0, 5).join('\n')}${errorList.length > 5 ? `\n...and ${errorList.length - 5} more` : ''}`
            if (s.success_count > 0 && !allVisible) {
              // Not every imported learner is on the list yet, so this is not reported as a success.
              setError(`${s.success_count} learner${s.success_count > 1 ? 's were' : ' was'} imported but ${s.success_count > 1 ? 'are' : 'is'} still being added to your list. Please check again in a minute.${s.failed_count > 0 ? `\n${failedRows}` : ''}`)
            } else if (s.success_count > 0 && s.failed_count === 0) {
              setSuccess(`Successfully imported ${s.success_count} learner${s.success_count > 1 ? 's' : ''}!`)
              setTimeout(() => { if (current()) onClose() }, 2000)
            } else if (s.success_count > 0 && s.failed_count > 0) {
              setSuccess(`Imported ${s.success_count} learner${s.success_count > 1 ? 's' : ''} successfully`)
              setError(failedRows)
            } else {
              setError(`All imports failed. Errors:\n${errorList.slice(0, 10).join('\n')}${errorList.length > 10 ? `\n...and ${errorList.length - 10} more` : ''}`)
            }
          } else if (current()) {
            setTimeout(poll, 2000)
          }
        } catch {
          if (current()) {
            setError('Failed to check upload status')
            setLoading(false)
          }
        }
      }

      void poll()
    } catch (err: unknown) {
      if (!current()) return
      setError(err instanceof Error ? err.message : 'Failed to upload CSV')
      setLoading(false)
    }
  }

  if (!isOpen) return null

  const validCsvCount = validatedlearners.filter(s => s.isValid).length

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex items-center justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" onClick={requestClose}></div>

        <div className="inline-block align-bottom bg-white rounded-lg px-4 pt-5 pb-4 text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-4xl sm:w-full sm:p-6">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h3 className="text-xl font-semibold text-gray-900">Add New Learner</h3>
              <p className="text-sm text-gray-500 mt-1">Add learners manually or bulk upload via CSV</p>
            </div>
            <button onClick={requestClose} className="text-gray-400 hover:text-gray-600">
              <XMarkIcon className="h-6 w-6" />
            </button>
          </div>

          {enrollment && !enrollment.complete && !loading && <p role="status" className="mb-4 text-sm text-amber-800">The account for {enrollment.name} was created, but enrollment is not finished. Retry documents here; do not enroll this learner again. Keep this page open until document linking completes.</p>}
          {seatAvailability?.limited && seatAvailability.limit !== null && (
            <div
              role="status"
              className={`mb-4 rounded-md border px-4 py-2.5 text-sm ${
                (seatAvailability.remaining ?? 0) <= 0
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : 'border-blue-200 bg-blue-50 text-blue-800'
              }`}
            >
              {(seatAvailability.remaining ?? 0) <= 0 ? (
                <span>
                  Seat limit reached: <strong>{seatAvailability.used} / {seatAvailability.limit}</strong> seats used (0 remaining). Please upgrade or purchase additional seats.
                </span>
              ) : (
                <span>
                  Seats used: <strong>{seatAvailability.used} / {seatAvailability.limit}</strong> ({seatAvailability.remaining} remaining)
                </span>
              )}
            </div>
          )}
          {/* Mode Selection */}
          <div className="flex space-x-2 mb-6">
            <button
              onClick={() => setMode('manual')}
              className={`flex-1 px-4 py-2 text-sm font-medium rounded-md ${mode === 'manual'
                ? 'bg-primary-600 text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
            >
              <UserPlusIcon className="h-5 w-5 inline mr-2" />
              Manual Entry
            </button>
            <button
              disabled={loading || Boolean(enrollment)}
              onClick={() => setMode('csv')}
              className={`flex-1 px-4 py-2 text-sm font-medium rounded-md ${mode === 'csv'
                ? 'bg-primary-600 text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
            >
              <DocumentArrowUpIcon className="h-5 w-5 inline mr-2" />
              CSV Upload
            </button>
          </div>

          {/* Success Message */}
          {success && (
            <div className="mb-4 p-4 bg-green-50 border-l-4 border-green-400 rounded-md transition-all duration-300 ease-in-out">
              <div className="flex items-start">
                <div className="flex-shrink-0">
                  <svg className="h-5 w-5 text-green-400" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="ml-3 flex-1">
                  <p className="text-sm font-medium text-green-800 whitespace-pre-line">{success}</p>


                </div>
              </div>
            </div>
          )}

          {/* Error Message */}
          {error && (
            <div className="mb-4 p-4 bg-red-50 border-l-4 border-red-400 rounded-md transition-all duration-300 ease-in-out">
              <div className="flex items-start">
                <div className="flex-shrink-0">
                  <svg className="h-5 w-5 text-red-400" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z" clipRule="evenodd" />
                  </svg>
                </div>
                <div className="ml-3">
                  <p className="text-sm font-medium text-red-800 whitespace-pre-line">{error}</p>
                </div>
              </div>
            </div>
          )}

          {mode === 'manual' ? (
            <fieldset disabled={loading || Boolean(enrollment)} className="min-w-0">
              {/* Scroll in a div, not the fieldset: Chrome mis-measures inputs inside a scrolling fieldset and jumps on typing. */}
              <div className="max-h-[60vh] px-2 overflow-y-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Basic Information */}
                <div className="md:col-span-2">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3 border-b pb-2">Basic Information</h4>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={(e) => handleInputChange('name', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="Enter learner's full name"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Email <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => handleInputChange('email', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="learner@example.com"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Contact Number <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="tel"
                    value={formData.contactNumber}
                    onChange={(e) => handleInputChange('contactNumber', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="+91 98765 43210"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Enrollment Number<span className="text-red-500">*</span></label>
                  <input
                    type="text"
                    value={formData.enrollmentNumber}
                    onChange={(e) => handleInputChange('enrollmentNumber', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="ENR2024001"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Roll Number
                    <span className="text-red-500">*</span>
                    <span className="text-xs text-gray-500 ml-1">(3-20 chars, letters/numbers/hyphens only)</span>
                  </label>
                  <input
                    type="text"
                    value={formData.rollNumber}
                    onChange={(e) => handleInputChange('rollNumber', e.target.value)}
                    className={`w-full border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 ${formData.rollNumber && !validateRollNumber(formData.rollNumber)
                      ? 'border-red-300 focus:ring-red-500'
                      : 'border-gray-300 focus:ring-primary-500'
                      }`}
                    placeholder="ROLL2024001"
                  />
                  {formData.rollNumber && !validateRollNumber(formData.rollNumber) && (
                    <p className="text-xs text-red-600 mt-1">
                      Roll number must be 3-20 characters long and contain only letters, numbers, and hyphens
                    </p>
                  )}
                </div>

                {showSchoolClass && (
                  <>
                    <div>
                      <label htmlFor="learner-academic-year" className="block text-sm font-medium text-gray-700 mb-1">
                        Academic Year <span className="text-red-500">*</span>
                      </label>
                      <select
                        id="learner-academic-year"
                        value={formData.academicYear}
                        onChange={(e) => handleClassChange('academicYear', e.target.value)}
                        disabled={classLoad !== 'ready'}
                        className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:bg-gray-100"
                      >
                        <option value="">{classLoad === 'loading' ? 'Loading classes...' : 'Select Academic Year'}</option>
                        {academicYears.map(year => <option key={year} value={year}>{year}</option>)}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="learner-grade" className="block text-sm font-medium text-gray-700 mb-1">
                        Grade <span className="text-red-500">*</span>
                      </label>
                      <select
                        id="learner-grade"
                        value={formData.grade}
                        onChange={(e) => handleClassChange('grade', e.target.value)}
                        disabled={classLoad !== 'ready' || !formData.academicYear}
                        className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:bg-gray-100"
                      >
                        <option value="">{classLoad === 'loading' ? 'Loading classes...' : 'Select Grade'}</option>
                        {grades.map(({ name }) => <option key={name} value={name}>{name}</option>)}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="learner-section" className="block text-sm font-medium text-gray-700 mb-1">
                        Section <span className="text-red-500">*</span>
                      </label>
                      <select
                        id="learner-section"
                        value={formData.section}
                        onChange={(e) => handleClassChange('section', e.target.value)}
                        disabled={classLoad !== 'ready' || !formData.grade}
                        className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:bg-gray-100"
                      >
                        <option value="">{classLoad === 'loading' ? 'Loading classes...' : 'Select Section'}</option>
                        {sections.map(({ name, full }) => (
                          <option key={name} value={name} disabled={full}>{full ? `${name} (Full)` : name}</option>
                        ))}
                      </select>
                    </div>

                    {classLoad === 'error' && (
                      <p role="alert" className="md:col-span-2 text-sm text-red-600">
                        Could not load the classes.{' '}
                        <button type="button" onClick={() => setClassReload(n => n + 1)} className="font-medium underline">Retry</button>
                      </p>
                    )}
                    {classLoad === 'ready' && academicYears.length === 0 && (
                      <p className="md:col-span-2 text-sm text-amber-700">
                        No classes found. Please create a class first, with an academic year like 2026-2027.
                      </p>
                    )}

                    <div className="md:col-span-2">
                      <label htmlFor="learner-photo" className="block text-sm font-medium text-gray-700 mb-1">
                        Profile Picture
                        <span className="text-xs text-gray-500 ml-1">(Optional. JPG, PNG or WebP, max {getFileSizeLimit('profile_photo').displaySize})</span>
                      </label>
                      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                        {photoPreview && <img src={photoPreview} alt="Selected profile picture" className="h-16 w-16 rounded-full border border-gray-200 object-cover" />}
                        <input
                          id="learner-photo"
                          type="file"
                          accept=".jpg,.jpeg,.png,.webp"
                          onChange={handlePhotoSelection}
                          className="w-full text-sm text-gray-700 file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-2 file:text-sm file:font-medium sm:w-auto"
                        />
                        {photo && (
                          <button type="button" onClick={() => { setPhoto(null); setPhotoError(null) }} className="text-sm font-medium text-red-600 underline">
                            Remove picture
                          </button>
                        )}
                      </div>
                      {photoError && <p role="alert" className="mt-1 text-xs text-red-600">{photoError}</p>}
                    </div>
                  </>
                )}

                {/* Category & Quota Information */}
                <div className="md:col-span-2 mt-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3 border-b pb-2">Category & Quota Information</h4>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Category<span className="text-red-500">*</span></label>
                  <select
                    value={formData.category}
                    onChange={(e) => handleInputChange('category', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                  >
                    <option value="">Select Category</option>
                    <option value="General">General</option>
                    <option value="OBC">OBC (Other Backward Classes)</option>
                    <option value="SC">SC (Scheduled Caste)</option>
                    <option value="ST">ST (Scheduled Tribe)</option>
                    <option value="EWS">EWS (Economically Weaker Section)</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Quota<span className="text-red-500">*</span></label>
                  <select
                    value={formData.quota}
                    onChange={(e) => handleInputChange('quota', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                  >
                    <option value="">Select Quota</option>
                    <option value="Merit">Merit</option>
                    <option value="Management">Management</option>
                    <option value="Sports">Sports</option>
                    <option value="NRI">NRI (Non-Resident Indian)</option>
                    <option value="Minority">Minority</option>
                    <option value="Physically Challenged">Physically Challenged</option>
                    <option value="Defense">Defense</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Date of Birth <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={formData.dateOfBirth}
                    onChange={(e) => handleInputChange('dateOfBirth', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Gender <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={formData.gender}
                    onChange={(e) => handleInputChange('gender', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                  >
                    <option value="">Select Gender</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Blood Group <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={formData.bloodGroup}
                    onChange={(e) => handleInputChange('bloodGroup', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                  >
                    <option value="">Select Blood Group</option>
                    <option value="A+">A+</option>
                    <option value="A-">A-</option>
                    <option value="B+">B+</option>
                    <option value="B-">B-</option>
                    <option value="AB+">AB+</option>
                    <option value="AB-">AB-</option>
                    <option value="O+">O+</option>
                    <option value="O-">O-</option>
                  </select>
                </div>

                {/* Guardian Information */}
                <div className="md:col-span-2 mt-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3 border-b pb-2">Guardian Information</h4>
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Guardian Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.guardianName}
                    onChange={(e) => handleInputChange('guardianName', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="Guardian's full name"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Guardian Phone <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="tel"
                    value={formData.guardianPhone}
                    onChange={(e) => handleInputChange('guardianPhone', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="+91 98765 43210"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Guardian Email <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="email"
                    value={formData.guardianEmail}
                    onChange={(e) => handleInputChange('guardianEmail', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="guardian@example.com"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Relation <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={formData.guardianRelation}
                    onChange={(e) => handleInputChange('guardianRelation', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                  >
                    <option value="">Select Relation</option>
                    <option value="Father">Father</option>
                    <option value="Mother">Mother</option>
                    <option value="Guardian">Guardian</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                {/* Address Information */}
                <div className="md:col-span-2 mt-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3 border-b pb-2">Address Information</h4>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Address <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    value={formData.address}
                    onChange={(e) => handleInputChange('address', e.target.value)}
                    rows={2}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="Street address, building, etc."
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    City <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.city}
                    onChange={(e) => handleInputChange('city', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="City name"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    State <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.state}
                    onChange={(e) => handleInputChange('state', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="State/Province"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Country <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.country}
                    onChange={(e) => handleInputChange('country', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="India"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Pincode <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.pincode}
                    onChange={(e) => handleInputChange('pincode', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="123456"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    District <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.district}
                    onChange={(e) => handleInputChange('district', e.target.value)}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder="District name"
                  />
                </div>

                {/* Document Upload Section */}
                <div className="md:col-span-2 mt-4">
                  <h4 className="text-sm font-semibold text-gray-900 mb-3 border-b pb-2">
                    Document Upload <span className="text-red-500">*</span>
                  </h4>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Upload Documents <span className="text-red-500">*</span>
                    <span className="text-xs text-gray-500 ml-1">(PDF, JPG, PNG - Max {getFileSizeLimit('document').displaySize} each, up to 5 files)</span>
                  </label>

                  <div className="border-2 border-dashed border-gray-300 rounded-lg p-4 hover:border-gray-400 transition-colors">
                    <div className="text-center">
                      <DocumentArrowUpIcon className="mx-auto h-8 w-8 text-gray-400" />
                      <div className="mt-2">
                        <label className="cursor-pointer">
                          <span className="text-sm font-medium text-primary-600 hover:text-primary-500">
                            Click to upload documents
                          </span>
                          <input
                            type="file"
                            multiple
                            accept=".pdf,.jpg,.jpeg,.png"
                            onChange={handleDocumentSelection}
                            className="hidden"
                          />
                        </label>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">
                        Supported: Marksheets, ID Proof, Address Proof, etc.
                      </p>
                    </div>
                  </div>

                  {/* Document Upload Progress (shown during upload after learner creation) */}
                  {isUploadingDocuments && documentUploadProgress.length > 0 && (
                    <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded-md">
                      <p className="text-sm font-medium text-blue-900 mb-2">Uploading Documents...</p>
                      <div className="space-y-2">
                        {documentUploadProgress.map((progress, index) => (
                          <div key={index} className="flex items-center space-x-2">
                            <div className="flex-1">
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-xs text-gray-700 truncate max-w-xs">{progress.file}</span>
                                <span className="text-xs text-gray-500">
                                  {progress.status === 'completed' ? '✓' :
                                    progress.status === 'error' ? '✗' :
                                      `${progress.progress}%`}
                                </span>
                              </div>
                              <div className="w-full bg-gray-200 rounded-full h-1.5">
                                <div
                                  className={`h-1.5 rounded-full transition-all duration-300 ${progress.status === 'completed' ? 'bg-green-500' :
                                      progress.status === 'error' ? 'bg-red-500' :
                                        'bg-blue-500'
                                    }`}
                                  style={{ width: `${progress.progress}%` }}
                                ></div>
                              </div>
                              {progress.error && (
                                <p className="text-xs text-red-600 mt-1">{progress.error}</p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Display selected documents (kept in browser memory) */}
                  {formData.documents.length > 0 && (
                    <div className="mt-3 space-y-2">
                      <p className="text-sm font-medium text-gray-700">Selected Documents:</p>
                      {formData.documents.map((file, index) => (
                        <div key={index} className="flex items-center justify-between p-2 bg-blue-50 border border-blue-200 rounded-md">
                          <div className="flex items-center space-x-2">
                            <DocumentArrowUpIcon className="h-4 w-4 text-blue-600" />
                            <span className="text-sm text-gray-700 truncate max-w-xs">
                              {file.name}
                            </span>
                            <span className="text-xs text-gray-500">
                              ({(file.size / 1024 / 1024).toFixed(2)} MB)
                            </span>
                            <span className="text-xs text-blue-600 font-medium">Ready to upload</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeDocument(index)}
                            className="text-red-500 hover:text-red-700 p-1"
                          >
                            <XMarkIcon className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                      <p className="text-xs text-gray-500 italic">
                        Documents will be uploaded after learner is created
                      </p>
                    </div>
                  )}
                </div>
              </div>
              </div>
            </fieldset>
          ) : (
            <div>
              {/* CSV Format Requirements */}
              <div className="mb-6 p-4 bg-blue-50 border border-blue-200 rounded-lg">
                <h4 className="text-sm font-semibold text-blue-900 mb-2">CSV Format Requirements</h4>
                <p className="text-sm text-blue-800 mb-3">Your CSV file should include these columns:</p>
                {(() => {
                  // Determine context (college vs school) from localStorage
                  const userStr = (useAuthStore.getState().user ? JSON.stringify(useAuthStore.getState().user) : localStorage.getItem("user"))
                  let isCollegeContext = false
                  let userRole = null

                  try {
                    const userData = JSON.parse(userStr || '{}')
                    const collegeId = userData.collegeId || null
                    userRole = userData.role || null
                    isCollegeContext = !!(collegeId || userRole === 'college_admin')
                  } catch (e) {
                    // Default to school context if can't determine
                  }

                  return (
                    <ul className="text-sm text-blue-800 space-y-2">
                      <li className="flex items-start">
                        <span className="font-semibold mr-2">• Required:</span>
                        <span>name, email, contactNumber</span>
                      </li>
                      {isCollegeContext ? (
                        <>
                          <li className="flex items-start">
                            <span className="font-semibold mr-2">• University Learners:</span>
                            <span>university, registrationNumber, rollNumber <span className="text-amber-600">(leave grade/section empty)</span></span>
                          </li>
                          <li className="flex items-start">
                            <span className="font-semibold mr-2">• Academic Info:</span>
                            <span>enrollmentNumber, admissionNumber, category, quota, academicYear</span>
                          </li>
                        </>
                      ) : (
                        <>
                          <li className="flex items-start">
                            <span className="font-semibold mr-2">• School Learners:</span>
                            <span>grade, section, rollNumber, collegeSchoolName <span className="text-amber-600">(class must exist)</span></span>
                          </li>
                          <li className="flex items-start">
                            <span className="font-semibold mr-2">• Academic Info:</span>
                            <span>enrollmentNumber, admissionNumber, category, quota, academicYear</span>
                          </li>
                        </>
                      )}
                      <li className="flex items-start">
                        <span className="font-semibold mr-2">• Optional:</span>
                        <span>alternateNumber, dateOfBirth, gender, bloodGroup, profilePicture</span>
                      </li>
                      <li className="flex items-start">
                        <span className="font-semibold mr-2">• Guardian:</span>
                        <span>guardianName, guardianPhone, guardianEmail, guardianRelation</span>
                      </li>
                      <li className="flex items-start">
                        <span className="font-semibold mr-2">• Address:</span>
                        <span>address, city, state, country, pincode, district</span>
                      </li>
                    </ul>
                  )
                })()}

                {/* Download Sample CSV Button */}
                <button
                  onClick={downloadSampleCSV}
                  className="mt-4 inline-flex items-center px-3 py-2 text-xs font-medium text-blue-700 bg-blue-100 border border-blue-300 rounded-md hover:bg-blue-200 transition-colors"
                >
                  <ArrowDownTrayIcon className="h-4 w-4 mr-1" />
                  {(() => {
                    const userStr = (useAuthStore.getState().user ? JSON.stringify(useAuthStore.getState().user) : localStorage.getItem("user"))
                    let isCollegeContext = false
                    try {
                      const userData = JSON.parse(userStr || '{}')
                      const collegeId = userData.collegeId || null
                      const userRole = userData.role || null
                      isCollegeContext = !!(collegeId || userRole === 'college_admin')
                    } catch (e) { }
                    return isCollegeContext ? 'Download University CSV Template' : 'Download School CSV Template'
                  })()}
                </button>
              </div>

              {/* Upload CSV File */}
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-900 mb-2">
                  Upload CSV File
                </label>
                <div className="flex items-center space-x-3">
                  <label className="inline-flex items-center px-4 py-2 border border-gray-300 rounded-md shadow-sm text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 cursor-pointer">
                    <DocumentArrowUpIcon className="h-5 w-5 mr-2 text-gray-500" />
                    Choose File
                    <input
                      type="file"
                      accept=".csv"
                      // Lets the admin pick the same (corrected) file again after an import cleared the preview.
                      onClick={(e) => { e.currentTarget.value = '' }}
                      onChange={handleCSVUpload}
                      className="hidden"
                    />
                  </label>
                  <span className="text-sm text-gray-600">
                    {csvFile ? csvFile.name : 'No file chosen'}
                  </span>
                </div>
              </div>

              {/* Validation Loading */}
              {loading && !uploadProgress && csvFile && (
                <div className="mb-4 p-4 bg-blue-50 border border-blue-200 rounded-md">
                  <div className="flex items-center">
                    <LoadingSpinner />
                    <span className="text-sm font-medium text-blue-900">{finalizingImport ? 'Adding imported learners to your list... this can take a little while.' : 'Validating CSV and checking classes...'}</span>
                  </div>
                </div>
              )}

              {/* Processing */}
              {loading && uploadProgress && <UploadProgressBar progress={uploadProgress} />}

              {/* Enhanced Preview with Valid/Invalid Separation */}
              {showEnhancedPreview && validatedlearners.length > 0 && (
                <div className="space-y-4">
                  {/* Summary Stats */}
                  <div className="grid grid-cols-3 gap-3">
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-center">
                      <div className="text-lg font-semibold text-gray-900">{validatedlearners.length}</div>
                      <div className="text-xs text-gray-500">Total Rows</div>
                    </div>
                    <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-center">
                      <div className="text-lg font-semibold text-green-700">{validatedlearners.filter(s => s.isValid).length}</div>
                      <div className="text-xs text-green-600">Valid</div>
                    </div>
                    <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-center">
                      <div className="text-lg font-semibold text-red-700">{validatedlearners.filter(s => !s.isValid).length}</div>
                      <div className="text-xs text-red-600">Invalid</div>
                    </div>
                  </div>

                  {/* Valid Learners */}
                  {validatedlearners.filter(s => s.isValid).length > 0 && (
                    <div>
                      <h4 className="text-sm font-medium text-gray-900 mb-2 flex items-center">
                        <CheckCircleIcon className="h-4 w-4 text-green-500 mr-1" />
                        Valid Learners ({validatedlearners.filter(s => s.isValid).length})
                      </h4>
                      <div className="overflow-x-auto border border-green-200 rounded-md max-h-96">
                        <table className="min-w-full divide-y divide-gray-200 text-xs">
                          <thead className="bg-green-50 sticky top-0">
                            <tr>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Row</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Photo</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Name</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Email</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Phone</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Alt. Phone</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Type</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Class</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">School Name</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">University</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Reg No.</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Roll</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Gender</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Blood</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Guardian</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500 text-nowrap">Status</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white divide-y divide-gray-200">
                            {validatedlearners.filter(s => s.isValid).slice(0, 15).map((learner) => {
                              const isSchoolLearner = learner.data.grade && learner.data.section;
                              const isUniversityLearner = learner.data.university;
                              const hasProfilePicture = learner.data.profilepicture && learner.data.profilepicture.trim();
                              return (
                                <tr key={learner.rowNumber} className="hover:bg-gray-50">
                                  <td className="px-2 py-2 text-gray-500 font-medium">{learner.rowNumber}</td>
                                  <td className="px-2 py-2">
                                    {hasProfilePicture ? (
                                      <img
                                        src={learner.data.profilepicture}
                                        alt={learner.data.name}
                                        className="w-8 h-8 rounded-full object-cover border border-gray-200"
                                        onError={(e) => {
                                          e.currentTarget.style.display = 'none';
                                          e.currentTarget.nextElementSibling?.classList.remove('hidden');
                                        }}
                                      />
                                    ) : null}
                                    <div className={`w-8 h-8 rounded-full bg-gray-200 flex items-center justify-center text-xs font-medium text-gray-600 ${hasProfilePicture ? 'hidden' : ''}`}>
                                      {learner.data.name?.charAt(0)?.toUpperCase() || '?'}
                                    </div>
                                  </td>
                                  <td className="px-2 py-2 font-medium text-gray-900 whitespace-nowrap">{learner.data.name}</td>
                                  <td className="px-2 py-2 text-gray-600 text-xs">{learner.data.email}</td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">{learner.data.contactnumber || '-'}</td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">
                                    {learner.data.alternatenumber ? (
                                      <span className="text-blue-600">{learner.data.alternatenumber}</span>
                                    ) : (
                                      <span className="text-gray-400">-</span>
                                    )}
                                  </td>
                                  <td className="px-2 py-2">
                                    {isSchoolLearner ? (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-800">
                                        School
                                      </span>
                                    ) : isUniversityLearner ? (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-800">
                                        University
                                      </span>
                                    ) : (
                                      <span className="text-gray-400">-</span>
                                    )}
                                  </td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">
                                    {learner.data.grade && learner.data.section
                                      ? `${learner.data.grade}-${learner.data.section}`
                                      : <span className="text-gray-400">-</span>}
                                  </td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">{learner.data.collegeschoolname || '-'}</td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">{learner.data.university || '-'}</td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">{learner.data.registrationnumber || '-'}</td>
                                  <td className="px-2 py-2 text-gray-600">{learner.data.rollnumber || '-'}</td>
                                  <td className="px-2 py-2 text-gray-600">{learner.data.gender || '-'}</td>
                                  <td className="px-2 py-2 text-gray-600">{learner.data.bloodgroup || '-'}</td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">{learner.data.guardianname || learner.data.parentname || '-'}</td>
                                  <td className="px-2 py-2">
                                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-green-100 text-green-800">
                                      ✓
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        {validatedlearners.filter(s => s.isValid).length > 15 && (
                          <div className="px-3 py-2 text-xs text-gray-500 bg-gray-50">
                            ...and {validatedlearners.filter(s => s.isValid).length - 15} more valid learners
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Invalid Learners */}
                  {validatedlearners.filter(s => !s.isValid).length > 0 && (
                    <div>
                      <h4 className="text-sm font-medium text-gray-900 mb-2 flex items-center">
                        <ExclamationTriangleIcon className="h-4 w-4 text-red-500 mr-1" />
                        Invalid Learners ({validatedlearners.filter(s => !s.isValid).length}) - Will Not Be Imported
                      </h4>
                      <div className="overflow-x-auto border border-red-200 rounded-md max-h-96">
                        <table className="min-w-full divide-y divide-gray-200 text-xs">
                          <thead className="bg-red-50 sticky top-0">
                            <tr>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Row</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Name</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Email</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Phone</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Alt. Phone</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Type</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Class</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">School/Univ</th>
                              <th className="px-2 py-2 text-left text-xs font-medium text-gray-500">Errors</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white divide-y divide-gray-200">
                            {validatedlearners.filter(s => !s.isValid).slice(0, 10).map((learner) => {
                              const isSchoolLearner = learner.data.grade && learner.data.section;
                              const isUniversityLearner = learner.data.university;
                              return (
                                <tr key={learner.rowNumber} className="hover:bg-red-50">
                                  <td className="px-2 py-2 text-gray-500 font-medium">{learner.rowNumber}</td>
                                  <td className="px-2 py-2 font-medium text-gray-900">{learner.data.name || <span className="text-gray-400 italic">Missing</span>}</td>
                                  <td className="px-2 py-2 text-gray-600 text-xs">{learner.data.email || <span className="text-gray-400 italic">Missing</span>}</td>
                                  <td className="px-2 py-2 text-gray-600">{learner.data.contactnumber || <span className="text-gray-400 italic">Missing</span>}</td>
                                  <td className="px-2 py-2 text-gray-600">
                                    {learner.data.alternatenumber ? (
                                      <span className="text-blue-600">{learner.data.alternatenumber}</span>
                                    ) : (
                                      <span className="text-gray-400">-</span>
                                    )}
                                  </td>
                                  <td className="px-2 py-2">
                                    {isSchoolLearner ? (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-800">
                                        School
                                      </span>
                                    ) : isUniversityLearner ? (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-800">
                                        University
                                      </span>
                                    ) : (
                                      <span className="text-gray-400">-</span>
                                    )}
                                  </td>
                                  <td className="px-2 py-2 text-gray-600">
                                    {learner.data.grade && learner.data.section
                                      ? `${learner.data.grade}-${learner.data.section}`
                                      : <span className="text-gray-400">-</span>}
                                  </td>
                                  <td className="px-2 py-2 text-gray-600 whitespace-nowrap">
                                    {learner.data.collegeschoolname || learner.data.university || '-'}
                                  </td>
                                  <td className="px-2 py-2">
                                    <div className="space-y-1">
                                      {learner.errors.map((err, i) => (
                                        <div key={i} className="text-xs text-red-600">• {err}</div>
                                      ))}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        {validatedlearners.filter(s => !s.isValid).length > 10 && (
                          <div className="px-3 py-2 text-xs text-red-600 bg-red-50">
                            ...and {validatedlearners.filter(s => !s.isValid).length - 10} more invalid learners
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* No valid learners warning */}
                  {validatedlearners.filter(s => s.isValid).length === 0 && (
                    <div className="p-4 bg-amber-50 border border-amber-200 rounded-md">
                      <p className="text-sm text-amber-800 font-medium">⚠️ No valid learners to import</p>
                      <p className="text-xs text-amber-700 mt-1">Please fix the errors above and re-upload the CSV file.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="mt-6 flex items-center justify-end space-x-3">
            <button
              onClick={requestClose}
              className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50"
              disabled={loading}
            >
              Cancel
            </button>
            <button
              onClick={mode === 'manual' ? handleSubmit : handleCSVSubmit}
              disabled={
                loading ||
                Boolean(enrollment?.complete) ||
                Boolean(enrollment && !enrollment.userId) ||
                (mode === 'manual' && !enrollment && Boolean(getSeatLimitError(seatAvailability, 1))) ||
                (mode === 'csv' && (!csvFile || (showEnhancedPreview && (validCsvCount === 0 || Boolean(getSeatLimitError(seatAvailability, validCsvCount))))))
              }
              className="px-4 py-2 text-sm font-medium text-white bg-primary-600 border border-transparent rounded-md hover:bg-primary-700 disabled:bg-gray-300 disabled:cursor-not-allowed inline-flex items-center"
            >
              {loading ? (
                <>
                  <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  {mode === 'manual' ? 'Adding Learner...' : 'Uploading...'}
                </>
              ) : (
                <>
                  <UserPlusIcon className="h-4 w-4 mr-1" />
                  {mode === 'manual' ? (enrollment ? (enrollment.complete ? 'Enrollment complete' : 'Retry documents') : 'Add Learner') : (
                    showEnhancedPreview && validatedlearners.length > 0
                      ? `Import ${validCsvCount} Valid Learner${validCsvCount !== 1 ? 's' : ''}`
                      : 'Upload CSV'
                  )}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function LoadingSpinner() {
  return (
    <svg className="animate-spin h-5 w-5 text-blue-600 mr-3" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" role="status" aria-label="Loading">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
    </svg>
  )
}

interface UploadProgressBarProps {
  progress: { current: number; total: number }
}

function UploadProgressBar({ progress }: UploadProgressBarProps) {
  const pct = progress.total > 0
    ? Math.min(Math.round((progress.current / progress.total) * 100), 100)
    : 0
  return (
    <div className="mb-4 p-4 bg-blue-50 border border-blue-200 rounded-md">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center">
          <LoadingSpinner />
          <span className="text-sm font-medium text-blue-900">
            Importing {progress.current}/{progress.total} learners...
          </span>
        </div>
        <span className="text-sm text-blue-700 font-medium">{pct}%</span>
      </div>
      <div
        className="w-full bg-blue-200 rounded-full h-2"
        role="progressbar"
        aria-valuenow={progress.current}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-label={`Upload progress: ${pct}%`}
      >
        <div
          className="bg-blue-600 h-2 rounded-full transition-all duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

export default AddLearnerModal